const HardwareDevice = require("../models/hardware-device.model");
const WeightCapture = require("../models/weight-capture.model");
const DeviceTestRun = require("../models/device-test-run.model");
const { InventoryNode } = require("../models/inventory-node.model");
const service = require("../services/hardware.service");
const catchAsync = require("../utility/catch-async");

exports.listDevices = catchAsync(async (req, res) => res.json({ data: await HardwareDevice.find().select("-hmacKeyEnc -pairing.codeHash").populate("location") }));
exports.createDevice = catchAsync(async (req, res) => res.status(201).json({ data: await HardwareDevice.create({ ...req.body, createdBy: req.admin?._id, status: "UNPAIRED" }) }));
exports.getDevice = catchAsync(async (req, res) => { const d = await HardwareDevice.findById(req.params.id).select("-hmacKeyEnc -pairing.codeHash").populate("location"); if (!d) return res.status(404).json({ message: "DEVICE_NOT_FOUND" }); res.json({ data: d }); });
exports.updateDevice = catchAsync(async (req, res) => { const d = await HardwareDevice.findByIdAndUpdate(req.params.id, req.body, { new: true, runValidators: true }); if (!d) return res.status(404).json({ message: "DEVICE_NOT_FOUND" }); res.json({ data: d }); });
exports.pair = catchAsync(async (req, res) => { if (req.body.code) { const result = await service.pairDevice(req.params.id, req.admin._id, req.body.code); return res.json({ data: { device: result.device, deviceKey: result.deviceKey } }); } const result = await service.createPairingCode(req.params.id); return res.json({ data: { code: result.code, device: result.device } }); });
exports.test = catchAsync(async (req, res) => res.json({ data: await service.runTest({ ...req.body, device: req.params.id, operator: req.admin }) }));
exports.calibrate = catchAsync(async (req, res) => { const d = await HardwareDevice.findByIdAndUpdate(req.params.id, { $set: { "calibration.lastCalibratedAt": new Date(), "calibration.certificateNo": req.body.certificateNo, "calibration.toleranceMg": req.body.toleranceMg, "calibration.nextDueAt": req.body.nextDueAt } }, { new: true, runValidators: true }); if (!d) return res.status(404).json({ message: "DEVICE_NOT_FOUND" }); await require("../models/audit-log.model").AuditLog.create({ action: "UPDATE", actor: req.admin._id, targetType: "HARDWARE_DEVICE", targetId: d._id, summary: "Hardware calibration recorded", metadata: { certificateNo: req.body.certificateNo, toleranceMg: req.body.toleranceMg, nextDueAt: req.body.nextDueAt } }); res.json({ data: d }); });
exports.testRuns = catchAsync(async (req, res) => res.json({ data: await DeviceTestRun.find({ device: req.params.id }).sort({ createdAt: -1 }) }));
exports.health = catchAsync(async (req, res) => { const devices = await HardwareDevice.find({ isActive: true }).populate("location"); const now = new Date(); res.json({ data: { totals: devices.reduce((a, d) => (a[d.status] = (a[d.status] || 0) + 1, a), {}), devices, calibrationDue: devices.filter((d) => d.calibration?.nextDueAt && d.calibration.nextDueAt <= now) } }); });
exports.ingestCapture = catchAsync(async (req, res) => res.status(201).json({ data: await service.ingestCapture(req.body, req.get("x-device-signature")) }));
exports.override = catchAsync(async (req, res) => res.status(201).json({ data: await service.manualOverride({ operator: req.admin, ...req.body }) }));
exports.getCapture = catchAsync(async (req, res) => { const capture = await WeightCapture.findById(req.params.id).populate("device operator"); if (!capture) return res.status(404).json({ message: "CAPTURE_NOT_FOUND" }); res.json({ data: capture }); });
