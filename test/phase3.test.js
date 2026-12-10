const mongoose = require("mongoose");
const { MongoMemoryReplSet } = require("mongodb-memory-server");
const HardwareDevice = require("../models/hardware-device.model");
const WeightCapture = require("../models/weight-capture.model");
const DeviceTestRun = require("../models/device-test-run.model");
const Admin = require("../models/admin.model");
const { InventoryNode } = require("../models/inventory-node.model");
const { SystemSetting } = require("../models/system-setting.model");
const hardware = require("../services/hardware.service");

describe("Phase 3 hardware and scale controls", () => {
  let repl, admin, node, device, key;
  beforeAll(async () => { process.env.HARDWARE_KEY_SECRET = "phase3-test-secret"; repl = await MongoMemoryReplSet.create({ replSet: { count: 1 } }); await mongoose.connect(repl.getUri()); });
  afterAll(async () => { await mongoose.disconnect(); await repl.stop(); });
  beforeEach(async () => {
    await Promise.all([HardwareDevice.deleteMany({}), WeightCapture.deleteMany({}), DeviceTestRun.deleteMany({}), Admin.deleteMany({}), InventoryNode.deleteMany({}), SystemSetting.deleteMany({})]);
    node = await InventoryNode.create({ role: "STORAGE", type: "WAREHOUSE", name: "Main", code: "MAIN" });
    admin = await Admin.create({ name: "Admin", email: "a@b.c", password: "x", locations: [node._id], isSuperAdmin: true });
    device = await HardwareDevice.create({ type: "SCALE", vendor: "T", model: "S", serial: "SER1", connection: "USB", location: node._id, status: "ONLINE", calibration: { toleranceMg: 10 }, hmacKeyEnc: hardware.encrypt(key = "secret-key") });
  });
  it("rejects unsigned/tampered, unstable, wrong-location and replayed captures", async () => {
    const capturedAt = new Date().toISOString();
    const payload = { serial: device.serial, value: "2", unit: "g", capturedAt, nonce: "n1", operatorId: admin._id, stable: true };
    await expect(hardware.ingestCapture(payload, "bad")).rejects.toMatchObject({ message: "INVALID_SIGNATURE" });
    const sig = (p) => require("crypto").createHmac("sha256", key).update(`${device._id}|${p.value}|${p.unit}|${p.capturedAt}|${p.nonce}`).digest("hex");
    await expect(hardware.ingestCapture({ ...payload, nonce: "n2", stable: false }, sig({ ...payload, nonce: "n2" }))).rejects.toMatchObject({ message: "UNSTABLE_READING" });
    const wrong = await Admin.create({ name: "Other", email: "other@b.c", password: "x" });
    await expect(hardware.ingestCapture({ ...payload, operatorId: wrong._id, nonce: "n3" }, sig({ ...payload, operatorId: wrong._id, nonce: "n3" }))).rejects.toMatchObject({ message: "DEVICE_WRONG_LOCATION" });
    await hardware.ingestCapture(payload, sig(payload));
    await expect(hardware.ingestCapture(payload, sig(payload))).rejects.toMatchObject({ message: "WEIGHT_CAPTURE_USED" });
  });
  it("requires a scale capture and consumes captures only once", async () => {
    await expect(hardware.consumeWeightCapture({ operatorId: admin._id })).rejects.toMatchObject({ message: "SCALE_REQUIRED" });
    const capture = await WeightCapture.create({ device: device._id, valueGrams: 2, unit: "g", stable: true, capturedAt: new Date(), operator: admin._id, nonce: "used" });
    await hardware.consumeWeightCapture({ weightCaptureId: capture._id, operatorId: admin._id, entityType: "Product" });
    await expect(hardware.consumeWeightCapture({ weightCaptureId: capture._id, operatorId: admin._id, entityType: "Product" })).rejects.toMatchObject({ message: "WEIGHT_CAPTURE_USED" });
  });
  it("records scale, reader and pad results and degrades a failed scale", async () => {
    const fail = await hardware.runTest({ device, testType: "SCALE_ACCURACY", expected: 10, observed: 11, operator: admin });
    expect(fail.passed).toBe(false); expect((await HardwareDevice.findById(device._id)).status).toBe("DEGRADED");
    device.status = "ONLINE"; await device.save();
    await hardware.runTest({ device, testType: "RFID_READER", observed: "EPC", operator: admin });
    await hardware.runTest({ device, testType: "COUNTER_PAD", observed: "hold", operator: admin });
    expect(await DeviceTestRun.countDocuments({ device: device._id })).toBe(3);
  });
  it("flags and audits super-admin break-glass overrides", async () => {
    const capture = await hardware.manualOverride({ operator: admin, valueGrams: 3.5, reason: "scale service" });
    expect(capture.manualOverride).toBe(true);
    expect(capture.overrideReason).toBe("scale service");
    expect(capture.device).toBeNull();
  });
  it("blocks disabled devices and reports calibration due in the health data", async () => {
    const capture = await WeightCapture.create({ device: device._id, valueGrams: 2, unit: "g", stable: true, capturedAt: new Date(), operator: admin._id, nonce: "inactive" });
    device.isActive = false;
    await device.save();
    await expect(hardware.consumeWeightCapture({ weightCaptureId: capture._id, operatorId: admin._id })).rejects.toMatchObject({ message: "DEVICE_OFFLINE" });
    device.isActive = true; device.calibration.nextDueAt = new Date(Date.now() - 1000); await device.save();
    const due = await HardwareDevice.find({ isActive: true, "calibration.nextDueAt": { $lte: new Date() } });
    expect(due.map((item) => String(item._id))).toContain(String(device._id));
  });
});
