const express = require("express");
const router = express.Router();
const settings_controller = require("../controllers/settings.controller");
const { requireAdmin } = require("../middlewares/requireLogin");

// Security (session, rate limit, TOTP policy)
router.get(
  "/api/admin/settings/security",
  requireAdmin("settings.view"),
  settings_controller.getSecuritySettings
);
router.patch(
  "/api/admin/settings/security",
  requireAdmin("settings.edit_security"),
  settings_controller.updateSecuritySettings
);

// Access (locations + zone grants)
router.get(
  "/api/admin/settings/access",
  requireAdmin("settings.view"),
  settings_controller.getAccessSettings
);
router.patch(
  "/api/admin/settings/access",
  requireAdmin("settings.edit_security"),
  settings_controller.updateAccessSettings
);

// Company profile
router.get(
  "/api/admin/settings/company",
  requireAdmin("settings.view"),
  settings_controller.getCompanySettings
);
router.patch(
  "/api/admin/settings/company",
  requireAdmin("settings.edit_company"),
  settings_controller.updateCompanySettings
);

module.exports = router;
