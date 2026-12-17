const mongoose = require("mongoose");
const schema = new mongoose.Schema({
 dateKey: { type: String, required: true, unique: true, index: true }, status: { type: String, enum: ["RUNNING","COMPLETE"], default: "RUNNING" },
 previousChainHash: { type: String, default: null }, chainHash: { type: String, default: null }, boxHashes: [{ type: String }], plannedBoxes: [{ type: mongoose.Schema.Types.ObjectId, ref: "InventoryNode" }],
 stats: { total: { type: Number, default: 0 }, fullScan: { type: Number, default: 0 }, sealedFastPass: { type: Number, default: 0 }, locked: { type: Number, default: 0 } },
 startedBy: { type: mongoose.Schema.Types.ObjectId, ref: "Admin" }, completedAt: Date
}, { timestamps: true });
module.exports = mongoose.models.AuditCycle || mongoose.model("AuditCycle", schema);
