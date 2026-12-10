const mongoose = require("mongoose");
const schema = new mongoose.Schema({
  device: { type: mongoose.Schema.Types.ObjectId, ref: "HardwareDevice", default: null },
  valueGrams: { type: Number, required: true, min: 0 }, unit: { type: String, enum: ["g", "mg"], required: true },
  stable: { type: Boolean, required: true }, raw: String, capturedAt: { type: Date, required: true },
  operator: { type: mongoose.Schema.Types.ObjectId, ref: "Admin", required: true }, nonce: { type: String, required: true },
  signature: String, manualOverride: { type: Boolean, default: false }, overrideReason: String,
  usedFor: { entityType: String, entityId: mongoose.Schema.Types.ObjectId }, consumedAt: Date,
}, { timestamps: true });
schema.index({ device: 1, nonce: 1 }, { unique: true });
module.exports = mongoose.models.WeightCapture || mongoose.model("WeightCapture", schema);
