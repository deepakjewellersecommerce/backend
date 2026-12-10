const express = require("express");
const router = express.Router();
const c = require("../controllers/hardware.controller");
const { requireAdmin, requireSuperAdmin } = require("../middlewares/requireLogin");
const deviceWindows = new Map();
function deviceRateLimit(req, res, next) {
  const key = String(req.body?.serial || req.ip || "unknown");
  const now = Date.now();
  let entry = deviceWindows.get(key);
  if (!entry || now - entry.startedAt >= 60_000) entry = { startedAt: now, count: 0 };
  entry.count += 1; deviceWindows.set(key, entry);
  if (entry.count > 120) return res.status(429).json({ message: "DEVICE_RATE_LIMITED" });
  if (deviceWindows.size > 5000) for (const [id, window] of deviceWindows) if (now - window.startedAt >= 60_000) deviceWindows.delete(id);
  next();
}
router.get("/api/admin/hardware/devices", requireAdmin("hardware.view"), c.listDevices);
router.post("/api/admin/hardware/devices", requireAdmin("hardware.manage"), c.createDevice);
router.get("/api/admin/hardware/devices/:id", requireAdmin("hardware.view"), c.getDevice);
router.patch("/api/admin/hardware/devices/:id", requireAdmin("hardware.manage"), c.updateDevice);
router.post("/api/admin/hardware/devices/:id/pair", requireAdmin("hardware.manage"), c.pair);
router.post("/api/admin/hardware/devices/:id/test", requireAdmin("hardware.test"), c.test);
router.post("/api/admin/hardware/devices/:id/calibrate", requireAdmin("hardware.calibrate"), c.calibrate);
router.get("/api/admin/hardware/devices/:id/test-runs", requireAdmin("hardware.view"), c.testRuns);
router.get("/api/admin/hardware/health", requireAdmin("hardware.view"), c.health);
// Bridge calls are authenticated by the device HMAC in the service.
router.post("/api/admin/hardware/weight-captures", deviceRateLimit, c.ingestCapture);
router.post("/api/admin/hardware/weight-captures/override", requireSuperAdmin, c.override);
router.get("/api/admin/hardware/weight-captures/:id", requireAdmin("hardware.view"), c.getCapture);
module.exports = router;
