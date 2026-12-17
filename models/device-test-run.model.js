const mongoose = require("mongoose");
const schema = new mongoose.Schema({
  device: { type: mongoose.Schema.Types.ObjectId, ref: "HardwareDevice", required: true },
  testType: { type: String, enum: ["SCALE_ACCURACY", "RFID_READER", "COUNTER_PAD"], required: true },
  expected: mongoose.Schema.Types.Mixed, observed: mongoose.Schema.Types.Mixed, deltaMg: Number, toleranceMg: Number,
  samples: { type: [mongoose.Schema.Types.Mixed], default: [] }, passed: { type: Boolean, required: true }, error: String,
  operator: { type: mongoose.Schema.Types.ObjectId, ref: "Admin" },
}, { timestamps: true });
module.exports = mongoose.models.DeviceTestRun || mongoose.model("DeviceTestRun", schema);
