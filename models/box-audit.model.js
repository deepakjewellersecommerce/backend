const mongoose = require("mongoose");
const schema = new mongoose.Schema({
 box: { type: mongoose.Schema.Types.ObjectId, ref: "InventoryNode", required: true, index: true },
 cycle: { type: mongoose.Schema.Types.ObjectId, ref: "AuditCycle", required: true, index: true },
 expectedTags: [String], verifiedTags: [String], expectedWeight: Number, verifiedWeight: Number,
 missing: [String], ghost: [String], wrongBox: [String], result: { type: String, enum: ["PASS","SEALED_FAST_PASS","MISMATCH_LOCKED"], required: true },
 sealId: String, epcHash: String, performedBy: { type: mongoose.Schema.Types.ObjectId, ref: "Admin" }
}, { timestamps: true });
schema.index({ box: 1, cycle: 1 }, { unique: true });
module.exports = mongoose.models.BoxAudit || mongoose.model("BoxAudit", schema);
