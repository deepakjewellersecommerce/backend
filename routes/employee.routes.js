const express = require("express");
const router = express.Router();
const employee_controller = require("../controllers/employee.controller");
const {
  requireAdminLogin,
  requireSuperAdmin,
} = require("../middlewares/requireLogin");

const superAdminOnly = [requireAdminLogin, requireSuperAdmin];

router.get(
  "/api/admin/employees",
  superAdminOnly,
  employee_controller.listEmployees
);
router.post(
  "/api/admin/employees",
  superAdminOnly,
  employee_controller.createEmployee
);
router.get(
  "/api/admin/employees/:id",
  superAdminOnly,
  employee_controller.getEmployee
);
router.patch(
  "/api/admin/employees/:id",
  superAdminOnly,
  employee_controller.updateEmployee
);

router.post(
  "/api/admin/employees/:id/reset-password",
  superAdminOnly,
  employee_controller.resetEmployeePassword
);
router.post(
  "/api/admin/employees/:id/reset-totp",
  superAdminOnly,
  employee_controller.resetEmployeeTotp
);
router.post(
  "/api/admin/employees/:id/disable",
  superAdminOnly,
  employee_controller.disableEmployee
);
router.post(
  "/api/admin/employees/:id/enable",
  superAdminOnly,
  employee_controller.enableEmployee
);

module.exports = router;
