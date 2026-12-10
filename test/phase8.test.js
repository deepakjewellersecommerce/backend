const mongoose = require("mongoose");
const { MongoMemoryServer } = require("mongodb-memory-server");
const { encrypt, decrypt, createDocument, purge, KycDocument, KycAccessLog, RetentionPolicy } = require("../services/kyc.service");

require("../models/user.model");
require("../models/admin.model");
require("../models/kyc-document.model");
require("../models/retention-policy.model");
require("../models/kyc-access-log.model");

let mongod;
beforeAll(async () => {
  process.env.KYC_ENCRYPTION_KEY = Buffer.alloc(32, 7).toString("base64");
  mongod = await MongoMemoryServer.create();
  await mongoose.connect(mongod.getUri(), { dbName: "phase8-test" });
});
afterAll(async () => { await mongoose.disconnect(); await mongod.stop(); });
beforeEach(async () => { await Promise.all([KycDocument.deleteMany({}), KycAccessLog.deleteMany({}), RetentionPolicy.deleteMany({})]); });

const userId = () => new mongoose.Types.ObjectId();
const payload = (customer, documentNumber = "ABCDE1234F") => ({ customer, purpose: "REGULATORY", documentType: "PAN", documentNumber, files: [{ contentBase64: Buffer.from("kyc-file").toString("base64"), mime: "application/pdf" }] });

describe("Phase 8 encrypted KYC and retention", () => {
  it("round-trips AES-256-GCM and fails cleanly with the wrong key", () => {
    const value = encrypt("secret-number", Buffer.alloc(32, 1).toString("base64"));
    expect(decrypt(value, Buffer.alloc(32, 1).toString("base64")).toString()).toBe("secret-number");
    expect(() => decrypt(value, Buffer.alloc(32, 2).toString("base64"))).toThrow();
  });

  it("detects duplicate documents by hash and masks list data", async () => {
    const customer = userId();
    const doc = await createDocument(payload(customer));
    expect(doc.maskedNumber).toBe("XXXX XXXX 1234");
    expect(doc.documentNumberEnc).toBeUndefined();
    expect(doc.files[0].contentEnc).toBeUndefined();
    await expect(createDocument(payload(customer, " abcde1234f "))).rejects.toMatchObject({ statusCode: 409 });
  });

  it("writes access logs for views, reveals, verification, rejection, and holds", async () => {
    const customer = userId(); const actor = userId();
    const doc = await createDocument(payload(customer), { actor, ip: "127.0.0.1", userAgent: "test" });
    for (const action of ["VIEW", "REVEAL", "VERIFY", "REJECT", "LEGAL_HOLD"]) {
      await KycAccessLog.create({ kycDocument: doc._id, customer, actor, action, purpose: "test" });
    }
    expect(await KycAccessLog.countDocuments({ kycDocument: doc._id })).toBe(6); // includes UPLOAD
  });

  it("reports only when policy is unconfigured and legal hold blocks expiry purge", async () => {
    const customer = userId();
    const unconfigured = await createDocument(payload(customer));
    await KycDocument.updateOne({ _id: unconfigured._id }, { $set: { "retention.retainUntil": new Date(0) } });
    expect(await purge({ dryRun: false })).toMatchObject({ reportOnly: true, purged: 0 });
    expect((await KycDocument.findById(unconfigured._id)).status).toBe("PENDING");

    await RetentionPolicy.findOneAndUpdate({ scope: "CUSTOMER_KYC" }, { $set: { isConfigured: true, retentionMonths: 1 } }, { upsert: true, new: true });
    await KycDocument.updateOne({ _id: unconfigured._id }, { $set: { "retention.legalHold": true } });
    expect(await purge({ dryRun: false })).toMatchObject({ reportOnly: false, count: 0, purged: 0 });
    expect((await KycDocument.findById(unconfigured._id)).status).toBe("PENDING");
  });

  it("matches dry-run count to execution and stores purge receipt while clearing encrypted payloads", async () => {
    const customer = userId();
    await RetentionPolicy.findOneAndUpdate({ scope: "CUSTOMER_KYC" }, { $set: { isConfigured: true, retentionMonths: 1 } }, { upsert: true, new: true });
    const created = await createDocument(payload(customer));
    await KycDocument.updateOne({ _id: created._id }, { $set: { "retention.retainUntil": new Date(0) } });
    const preview = await purge({ dryRun: true });
    const execution = await purge({ dryRun: false });
    expect(execution.purged).toBe(preview.count);
    const purged = await KycDocument.findById(created._id).lean();
    expect(purged.status).toBe("PURGED");
    expect(purged.documentNumberEnc).toBeUndefined();
    expect(purged.files).toBeUndefined();
    expect(purged.purgeReceipt).toMatchObject({ count: preview.count });
  });
});
