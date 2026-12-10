const mongoose = require("mongoose");
const schema = new mongoose.Schema({
  scope: { type: String, enum: ["CUSTOMER_KYC"], default: "CUSTOMER_KYC", unique: true },
  retentionMonths: { type: Number, default: null, min: 1 },
  purgeMode: { type: String, enum: ["HARD_DELETE", "ANONYMIZE"], default: "ANONYMIZE" },
  graceDays: { type: Number, default: 30, min: 0 }, requiresApproval: { type: Boolean, default: true },
  legalHoldSupported: { type: Boolean, default: true }, isConfigured: { type: Boolean, default: false },
  confirmedBy: { type: mongoose.Schema.Types.ObjectId, ref: "Admin", default: null }, confirmedAt: Date,
  version: { type: Number, default: 1 }, effectiveFrom: Date
}, { timestamps: true });
const RetentionPolicy = mongoose.models.RetentionPolicy || mongoose.model("RetentionPolicy", schema);
module.exports = { RetentionPolicy };
