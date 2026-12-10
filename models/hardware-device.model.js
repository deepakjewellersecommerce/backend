const mongoose = require("mongoose");
const schema = new mongoose.Schema({
  type: { type: String, enum: ["SCALE", "RFID_READER", "COUNTER_PAD", "ENCODER", "PRINTER"], required: true },
  vendor: String, model: String, serial: { type: String, required: true, unique: true, trim: true },
  connection: { type: String, enum: ["USB", "RS232", "TCP", "WEBSERIAL", "BRIDGE"], required: true },
  location: { type: mongoose.Schema.Types.ObjectId, ref: "InventoryNode", required: true },
  status: { type: String, enum: ["ONLINE", "OFFLINE", "DEGRADED", "UNPAIRED"], default: "UNPAIRED" },
  pairing: { codeHash: String, expiresAt: Date, pairedAt: Date, pairedBy: { type: mongoose.Schema.Types.ObjectId, ref: "Admin" } },
  hmacKeyEnc: String,
  calibration: { lastCalibratedAt: Date, certificateNo: String, toleranceMg: Number, nextDueAt: Date },
  lastHeartbeatAt: Date, firmware: String, settings: { type: mongoose.Schema.Types.Mixed, default: {} },
  isActive: { type: Boolean, default: true },
}, { timestamps: true });
schema.index({ location: 1, type: 1, isActive: 1 });
module.exports = mongoose.models.HardwareDevice || mongoose.model("HardwareDevice", schema);
