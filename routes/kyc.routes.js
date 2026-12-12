const express = require("express");
const { requireAdmin, requireSuperAdmin } = require("../middlewares/requireLogin");
const c = require("../controllers/kyc.controller");
const router = express.Router();
router.get("/api/admin/customers/:id/kyc", requireAdmin("customers.kyc_view"), c.listCustomer);
router.post("/api/admin/customers/:id/kyc", requireAdmin("customers.kyc_manage"), c.create);
// Literal GET routes must precede GET /api/admin/kyc/:id, or "expiring" and "access-logs" match as ids.
router.get("/api/admin/kyc/expiring", requireAdmin("customers.kyc_view"), c.expiring);
router.get("/api/admin/kyc/access-logs", requireAdmin("audit.view"), c.accessLogs);
router.get("/api/admin/kyc/:id", requireAdmin("customers.kyc_view"), c.detail);
router.post("/api/admin/kyc/:id/reveal", requireAdmin("customers.kyc_manage"), c.reveal);
router.post("/api/admin/kyc/:id/verify", requireAdmin("customers.kyc_manage"), c.verify);
router.post("/api/admin/kyc/:id/reject", requireAdmin("customers.kyc_manage"), c.reject);
router.post("/api/admin/kyc/:id/legal-hold", requireAdmin("customers.kyc_manage"), c.legalHold);
router.delete("/api/admin/kyc/:id", requireAdmin("customers.kyc_purge"), requireSuperAdmin, c.purgeOne);
router.get("/api/admin/settings/kyc-retention", requireAdmin("settings.view"), c.getRetention);
router.put("/api/admin/settings/kyc-retention", requireAdmin("settings.edit_security"), requireSuperAdmin, c.updateRetention);
router.post("/api/internal/cron/kyc-purge", c.cronPurge);
module.exports = router;
