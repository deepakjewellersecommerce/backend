const mongoose = require("mongoose");
const schema = new mongoose.Schema({
  kycDocument: { type: mongoose.Schema.Types.ObjectId, ref: "KycDocument", index: true },
  customer: { type: mongoose.Schema.Types.ObjectId, ref: "User", index: true },
  actor: { type: mongoose.Schema.Types.ObjectId, ref: "Admin", default: null, index: true },
  action: { type: String, enum: ["VIEW", "REVEAL", "DOWNLOAD", "UPLOAD", "VERIFY", "REJECT", "LEGAL_HOLD", "PURGE"], required: true },
  purpose: String, ip: String, userAgent: String
}, { timestamps: { createdAt: true, updatedAt: false } });
const KycAccessLog = mongoose.models.KycAccessLog || mongoose.model("KycAccessLog", schema);
module.exports = { KycAccessLog };
