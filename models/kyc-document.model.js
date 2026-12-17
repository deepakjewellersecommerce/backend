const mongoose = require("mongoose");

const encryptedSchema = new mongoose.Schema({
  keyId: { type: String, required: true }, iv: { type: String, required: true },
  tag: { type: String, required: true }, ciphertext: { type: String, required: true }
}, { _id: false });
const fileSchema = new mongoose.Schema({
  storageKey: { type: String, required: true }, sha256: { type: String, required: true },
  mime: { type: String, required: true }, size: { type: Number, required: true },
  encrypted: { type: Boolean, default: true }, keyId: String, contentEnc: String
}, { _id: false });
const schema = new mongoose.Schema({
  customer: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true, index: true },
  purpose: { type: String, enum: ["JANGAD", "HIGH_VALUE_SALE", "REGULATORY", "OTHER"], required: true },
  documentType: { type: String, enum: ["AADHAAR", "PAN", "PASSPORT", "DRIVING_LICENSE", "VOTER_ID", "OTHER"], required: true },
  documentNumberEnc: { type: encryptedSchema, required: true }, documentHash: { type: String, required: true, index: true },
  maskedNumber: { type: String, required: true }, files: { type: [fileSchema], default: [] },
  status: { type: String, enum: ["PENDING", "VERIFIED", "REJECTED", "EXPIRED", "PURGED"], default: "PENDING", index: true },
  consent: { givenAt: Date, version: String, ip: String, capturedBy: { type: mongoose.Schema.Types.ObjectId, ref: "Admin" } },
  retention: { policyId: { type: mongoose.Schema.Types.ObjectId, ref: "RetentionPolicy" }, retainUntil: Date, legalHold: { type: Boolean, default: false }, legalHoldReason: String, legalHoldBy: { type: mongoose.Schema.Types.ObjectId, ref: "Admin" }, legalHoldAt: Date },
  verifiedBy: { type: mongoose.Schema.Types.ObjectId, ref: "Admin" }, verifiedAt: Date, rejectionReason: String,
  purgedAt: Date, purgeReceipt: mongoose.Schema.Types.Mixed
}, { timestamps: true });
schema.index({ customer: 1, documentHash: 1, status: 1 });
const KycDocument = mongoose.models.KycDocument || mongoose.model("KycDocument", schema);
module.exports = { KycDocument };
