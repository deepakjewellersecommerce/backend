const crypto = require("crypto");
const HardwareDevice = require("../models/hardware-device.model");
const WeightCapture = require("../models/weight-capture.model");
const DeviceTestRun = require("../models/device-test-run.model");
const Admin = require("../models/admin.model");
const { AuditLog } = require("../models/audit-log.model");
const { getSetting } = require("../models/system-setting.model");
const ApiError = require("../utility/ApiError");

function secretKey() {
  const secret = process.env.HARDWARE_KEY_SECRET || process.env.TOTP_ENCRYPTION_KEY;
  if (!secret) throw new Error("HARDWARE_KEY_SECRET or TOTP_ENCRYPTION_KEY is required");
  return crypto.createHash("sha256").update(secret).digest();
}
function encrypt(value) {
  const iv = crypto.randomBytes(12), cipher = crypto.createCipheriv("aes-256-gcm", secretKey(), iv);
  const encrypted = Buffer.concat([cipher.update(value, "utf8"), cipher.final()]);
  return [iv.toString("base64"), cipher.getAuthTag().toString("base64"), encrypted.toString("base64")].join(".");
}
function decrypt(value) {
  const [iv, tag, body] = value.split(".");
  const decipher = crypto.createDecipheriv("aes-256-gcm", secretKey(), Buffer.from(iv, "base64"));
  decipher.setAuthTag(Buffer.from(tag, "base64"));
  return Buffer.concat([decipher.update(Buffer.from(body, "base64")), decipher.final()]).toString("utf8");
}
const audit = (data) => AuditLog.create(data);
const denied = (status, code) => new ApiError(status, code);

async function pairDevice(deviceId, operatorId, code) {
  const device = await HardwareDevice.findById(deviceId);
  if (!device) throw denied(404, "DEVICE_NOT_FOUND");
  const codeHash = crypto.createHash("sha256").update(String(code || "")).digest("hex");
  if (!device.pairing || !device.pairing.codeHash || !device.pairing.expiresAt || device.pairing.expiresAt <= new Date() || !crypto.timingSafeEqual(Buffer.from(device.pairing.codeHash), Buffer.from(codeHash))) throw denied(400, "INVALID_PAIRING_CODE");
  const key = crypto.randomBytes(32).toString("hex");
  device.hmacKeyEnc = encrypt(key);
  device.pairing = { pairedAt: new Date(), pairedBy: operatorId };
  device.status = "ONLINE"; device.lastHeartbeatAt = new Date(); await device.save();
  return { device, deviceKey: key };
}
async function createPairingCode(deviceId) {
  const device = await HardwareDevice.findById(deviceId); if (!device) throw denied(404, "DEVICE_NOT_FOUND");
  const code = crypto.randomBytes(4).toString("hex").toUpperCase();
  device.pairing = { codeHash: crypto.createHash("sha256").update(code).digest("hex"), expiresAt: new Date(Date.now() + 5 * 60 * 1000) }; device.status = "UNPAIRED"; await device.save();
  return { code, device };
}
async function ingestCapture(payload, signature) {
  const device = await HardwareDevice.findOne({ serial: payload.serial });
  if (!device) throw denied(401, "UNKNOWN_DEVICE");
  if (!device.isActive || device.status !== "ONLINE") throw denied(409, "DEVICE_OFFLINE");
  if (!device.hmacKeyEnc) throw denied(401, "DEVICE_UNPAIRED");
  const key = decrypt(device.hmacKeyEnc);
  const canonical = `${device._id}|${payload.value}|${payload.unit}|${payload.capturedAt}|${payload.nonce}`;
  const expected = crypto.createHmac("sha256", key).update(canonical).digest("hex");
  const got = String(signature || payload.signature || "");
  if (!got || got.length !== expected.length || !crypto.timingSafeEqual(Buffer.from(got), Buffer.from(expected))) throw denied(401, "INVALID_SIGNATURE");
  const capturedAt = new Date(payload.capturedAt);
  if (!Number.isFinite(capturedAt.getTime()) || Math.abs(Date.now() - capturedAt.getTime()) > 120000) throw denied(400, "CAPTURE_CLOCK_SKEW");
  if (payload.stable !== true) throw denied(400, "UNSTABLE_READING");
  if (!["g", "mg"].includes(payload.unit)) throw denied(400, "INVALID_WEIGHT_UNIT");
  const operator = await Admin.findById(payload.operatorId);
  if (!operator || ![...(operator.locations || []), ...(operator.workLocations || [])].some((id) => String(id) === String(device.location))) throw denied(403, "DEVICE_WRONG_LOCATION");
  const value = Number(payload.value);
  if (!Number.isFinite(value) || value < 0) throw denied(400, "INVALID_WEIGHT");
  const valueGrams = payload.unit === "mg" ? value / 1000 : value;
  try {
    const capture = await WeightCapture.create({ device: device._id, valueGrams, unit: payload.unit, stable: true, raw: payload.raw, capturedAt, operator: operator._id, nonce: payload.nonce, signature: got });
    device.lastHeartbeatAt = new Date(); await device.save(); return capture;
  } catch (err) { if (err.code === 11000) throw denied(409, "WEIGHT_CAPTURE_USED"); throw err; }
}
async function consumeWeightCapture({ weightCaptureId, operatorId, entityType, entityId, session }) {
  if (!weightCaptureId) {
    if (await getSetting("hardware.scaleMandatory", true)) throw denied(400, "SCALE_REQUIRED");
    return null;
  }
  const candidate = await WeightCapture.findById(weightCaptureId).session(session || null);
  if (!candidate) throw denied(400, "SCALE_REQUIRED");
  if (candidate.operator && String(candidate.operator) !== String(operatorId)) throw denied(403, "CAPTURE_OPERATOR_MISMATCH");
  if (!candidate.manualOverride) {
    if (Math.abs(Date.now() - new Date(candidate.capturedAt).getTime()) > 120000) throw denied(400, "CAPTURE_CLOCK_SKEW");
    const [device, operator] = await Promise.all([
      HardwareDevice.findById(candidate.device).session(session || null),
      Admin.findById(operatorId).session(session || null),
    ]);
    if (!device || !device.isActive || device.status !== "ONLINE") throw denied(409, "DEVICE_OFFLINE");
    if (!operator || ![...(operator.locations || []), ...(operator.workLocations || [])].some((id) => String(id) === String(device.location))) throw denied(403, "DEVICE_WRONG_LOCATION");
  }
  const capture = await WeightCapture.findOneAndUpdate({ _id: weightCaptureId, operator: operatorId, consumedAt: null }, { $set: { consumedAt: new Date(), usedFor: { entityType, entityId } } }, { new: true, session });
  if (!capture) {
    const existing = await WeightCapture.findById(weightCaptureId).session(session || null);
    if (existing && existing.consumedAt) throw denied(409, "WEIGHT_CAPTURE_USED");
    throw denied(400, "SCALE_REQUIRED");
  }
  return capture;
}
async function manualOverride({ operator, valueGrams, reason }) {
  if (!operator || !operator.isSuperAdmin) throw denied(403, "SUPER_ADMIN_REQUIRED");
  if (!reason || !String(reason).trim()) throw denied(400, "OVERRIDE_REASON_REQUIRED");
  if (!Number.isFinite(Number(valueGrams)) || Number(valueGrams) < 0) throw denied(400, "INVALID_WEIGHT");
  const capture = await WeightCapture.create({ device: null, valueGrams: Number(valueGrams), unit: "g", stable: true, capturedAt: new Date(), operator: operator._id, nonce: `override-${crypto.randomUUID()}`, manualOverride: true, overrideReason: String(reason).trim() });
  await audit({ action: "HARDWARE_OVERRIDE", actor: operator._id, targetType: "WEIGHT_CAPTURE", targetId: capture._id, reason: String(reason).trim(), summary: "Manual weight break-glass override" });
  return capture;
}
async function runTest({ device, testType, expected, observed, samples, operator }) {
  const deviceDoc = typeof device === "string" ? await HardwareDevice.findById(device) : device;
  if (!deviceDoc) throw denied(404, "DEVICE_NOT_FOUND");
  let passed = deviceDoc.isActive && deviceDoc.status === "ONLINE", deltaMg = null, error;
  if (testType === "SCALE_ACCURACY") {
    deltaMg = Math.round((Number(observed) - Number(expected)) * 1000);
    passed = passed && Number.isFinite(deltaMg) && Math.abs(deltaMg) <= Number(deviceDoc.calibration?.toleranceMg || 0);
    if (!passed) { error = "Scale accuracy outside tolerance or device unavailable"; deviceDoc.status = "DEGRADED"; await deviceDoc.save(); }
  } else if (!["RFID_READER", "COUNTER_PAD"].includes(testType)) throw denied(400, "INVALID_TEST_TYPE");
  const run = await DeviceTestRun.create({ device: deviceDoc._id, testType, expected, observed, deltaMg, toleranceMg: deviceDoc.calibration?.toleranceMg, samples: samples || [], passed, error, operator: operator?._id || operator });
  await audit({ action: "UPDATE", actor: operator?._id || operator, targetType: "HARDWARE_DEVICE", targetId: deviceDoc._id, summary: `${testType} diagnostic ${passed ? "passed" : "failed"}`, metadata: { testRunId: run._id, passed } });
  return run;
}
module.exports = { encrypt, decrypt, pairDevice, createPairingCode, ingestCapture, consumeWeightCapture, manualOverride, runTest };
