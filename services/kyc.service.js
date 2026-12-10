const crypto = require("crypto");
const { KycDocument } = require("../models/kyc-document.model");
const { RetentionPolicy } = require("../models/retention-policy.model");
const { KycAccessLog } = require("../models/kyc-access-log.model");

const keyId = () => process.env.KYC_KEY_ID || "development-v1";
function encryptionKey(value = process.env.KYC_ENCRYPTION_KEY) {
  if (!value) return crypto.createHash("sha256").update("local-development-kyc-key-do-not-use-in-production").digest();
  const key = /^[0-9a-f]{64}$/i.test(value) ? Buffer.from(value, "hex") : Buffer.from(value, "base64");
  if (key.length !== 32) throw new Error("KYC_ENCRYPTION_KEY must encode exactly 32 bytes.");
  return key;
}
function encrypt(value, suppliedKey) {
  const iv = crypto.randomBytes(12); const cipher = crypto.createCipheriv("aes-256-gcm", encryptionKey(suppliedKey), iv);
  const ciphertext = Buffer.concat([cipher.update(Buffer.isBuffer(value) ? value : String(value), Buffer.isBuffer(value) ? undefined : "utf8"), cipher.final()]);
  return { keyId: keyId(), iv: iv.toString("base64"), tag: cipher.getAuthTag().toString("base64"), ciphertext: ciphertext.toString("base64") };
}
function decrypt(payload, suppliedKey) {
  const decipher = crypto.createDecipheriv("aes-256-gcm", encryptionKey(suppliedKey), Buffer.from(payload.iv, "base64"));
  decipher.setAuthTag(Buffer.from(payload.tag, "base64"));
  return Buffer.concat([decipher.update(Buffer.from(payload.ciphertext, "base64")), decipher.final()]);
}
function hash(value) { return crypto.createHash("sha256").update(String(value).trim().toUpperCase()).digest("hex"); }
function mask(value = "") { const digits = String(value).replace(/\D/g, ""); return `XXXX XXXX ${digits.slice(-4)}`; }
function safeView(doc) { const obj = doc.toObject ? doc.toObject() : doc; delete obj.documentNumberEnc; obj.files = (obj.files || []).map(({ storageKey, sha256, mime, size, encrypted }) => ({ storageKey, sha256, mime, size, encrypted })); return obj; }
async function logAccess({ document, actor, action, purpose, ip, userAgent }) {
  return KycAccessLog.create({ kycDocument: document?._id, customer: document?.customer, actor: actor?._id || actor || null, action, purpose, ip, userAgent });
}
async function getPolicy() { return RetentionPolicy.findOneAndUpdate({ scope: "CUSTOMER_KYC" }, { $setOnInsert: { scope: "CUSTOMER_KYC" } }, { upsert: true, new: true, setDefaultsOnInsert: true }); }
async function createDocument(input, ctx = {}) {
  const documentHash = hash(input.documentNumber);
  const duplicate = await KycDocument.findOne({ customer: input.customer, documentHash, status: { $ne: "PURGED" } });
  if (duplicate) { const err = new Error("Duplicate KYC document."); err.statusCode = 409; throw err; }
  const policy = await getPolicy();
  const files = (input.files || []).map((file) => {
    const raw = Buffer.from(file.contentBase64 || "", "base64");
    const encrypted = encrypt(raw);
    return { storageKey: file.storageKey || crypto.randomUUID(), sha256: crypto.createHash("sha256").update(raw).digest("hex"), mime: file.mime || "application/octet-stream", size: raw.length, encrypted: true, keyId: encrypted.keyId, contentEnc: JSON.stringify(encrypted) };
  });
  const retainUntil = policy.isConfigured && policy.retentionMonths != null ? new Date(Date.now() + policy.retentionMonths * 30.4375 * 86400000 + policy.graceDays * 86400000) : null;
  const doc = await KycDocument.create({ customer: input.customer, purpose: input.purpose, documentType: input.documentType, documentNumberEnc: encrypt(input.documentNumber.trim()), documentHash, maskedNumber: mask(input.documentNumber), files, consent: { givenAt: input.consent?.givenAt || new Date(), version: input.consent?.version, ip: ctx.ip, capturedBy: ctx.actor?._id }, retention: { policyId: policy._id, retainUntil, legalHold: false } });
  await logAccess({ document: doc, ...ctx, action: "UPLOAD", purpose: input.purpose });
  return safeView(doc);
}
function purgeFilter(now = new Date()) { return { status: { $in: ["PENDING", "VERIFIED", "REJECTED", "EXPIRED"] }, "retention.legalHold": { $ne: true }, "retention.retainUntil": { $lte: now } }; }
async function purge({ dryRun = true, actor = null, ip, userAgent, now = new Date(), documentId = null } = {}) {
  const policy = await getPolicy();
  if (!policy.isConfigured || policy.retentionMonths == null) return { dryRun, reportOnly: true, count: 0, purged: 0 };
  const filter = { ...purgeFilter(now), ...(documentId ? { _id: documentId } : {}) }; const docs = await KycDocument.find(filter).select("_id customer").lean();
  if (dryRun) return { dryRun: true, reportOnly: false, count: docs.length, purged: 0 };
  // Re-evaluate the exact eligibility predicate immediately before mutation.
  const eligible = await KycDocument.find(filter).select("_id customer");
  const ids = eligible.map((doc) => doc._id);
  if (!ids.length) return { dryRun: false, reportOnly: false, count: docs.length, purged: 0 };
  const receiptHash = crypto.createHash("sha256").update(ids.map(String).sort().join(":")).digest("hex");
  const result = await KycDocument.updateMany({ _id: { $in: ids }, ...purgeFilter(now) }, { $set: { status: "PURGED", purgedAt: now, purgeReceipt: { hash: receiptHash, count: ids.length, purgedAt: now } }, $unset: { documentNumberEnc: "", files: "" } });
  await Promise.all(eligible.map((doc) => logAccess({ document: doc, actor, action: "PURGE", purpose: "RETENTION_POLICY", ip, userAgent })));
  return { dryRun: false, reportOnly: false, count: docs.length, purged: result.modifiedCount, receipt: { hash: receiptHash, count: result.modifiedCount, purgedAt: now } };
}
module.exports = { encrypt, decrypt, hash, mask, safeView, logAccess, getPolicy, createDocument, purge, purgeFilter, KycDocument, RetentionPolicy, KycAccessLog };
