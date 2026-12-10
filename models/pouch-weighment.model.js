const mongoose = require("mongoose");
const pouchWeighmentSchema = new mongoose.Schema({
  pouch: { type: mongoose.Schema.Types.ObjectId, ref: "RfidTag", required: true, index: true },
  oldQty: { type: Number, required: true }, newQty: { type: Number, required: true },
  oldWeightGrams: { type: Number, required: true }, newWeightGrams: { type: Number, required: true },
  reason: { type: String, required: true, trim: true },
  operator: { type: mongoose.Schema.Types.ObjectId, ref: "Admin", required: true },
  weightCaptureId: { type: mongoose.Schema.Types.ObjectId, ref: "WeightCapture", required: true },
}, { timestamps: { createdAt: true, updatedAt: false } });
pouchWeighmentSchema.index({ pouch:  1, createdAt: -1 });
module.exports = mongoose.models.PouchWeighment || mongoose.model("PouchWeighment", pouchWeighmentSchema);
