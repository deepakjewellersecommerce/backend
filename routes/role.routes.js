const express = require("express");
const router = express.Router();
const role_controller = require("../controllers/role.controller");
const {
  requireAdminLogin,
  requireSuperAdmin,
} = require("../middlewares/requireLogin");

const superAdminOnly = [requireAdminLogin, requireSuperAdmin];

// Permissions catalog (role editor data source)
router.get(
  "/api/admin/permissions/catalog",
  superAdminOnly,
  role_controller.getPermissionCatalog
);

// Role CRUD
router.get("/api/admin/roles", superAdminOnly, role_controller.listRoles);
router.post("/api/admin/roles", superAdminOnly, role_controller.createRole);
router.get("/api/admin/roles/:id", superAdminOnly, role_controller.getRole);
router.patch("/api/admin/roles/:id", superAdminOnly, role_controller.updateRole);
router.delete(
  "/api/admin/roles/:id",
  superAdminOnly,
  role_controller.deleteRole
);

module.exports = router;
