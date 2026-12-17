const express = require("express");
const router = express.Router();
const inventoryController = require("../controllers/inventory.controller");
const { requireAdmin, requireSuperAdmin } = require("../middlewares/requireLogin");
const approvalController = require("../controllers/approval.controller");

// Stock balances & movement ledger (FEATURE_PLAN.md §4.3.2)
router.get(
  "/api/admin/inventory/balances",
  requireAdmin("inventory.view"),
  inventoryController.getBalances
);

router.get(
  "/api/admin/inventory/movements",
  requireAdmin("inventory.view"),
  inventoryController.getMovements
);

router.get(
  "/api/admin/inventory/movements/:id",
  requireAdmin("inventory.view"),
  inventoryController.getMovement
);

router.post(
  "/api/admin/inventory/receipts",
  requireAdmin("inventory.receive"),
  inventoryController.postReceipt
);

router.post(
  "/api/admin/inventory/transfers",
  requireAdmin("inventory.transfer"),
  inventoryController.postTransfer
);

router.post(
  "/api/admin/inventory/adjustments",
  requireAdmin("inventory.adjust"),
  inventoryController.postAdjustment
);

router.get("/api/admin/inventory/transfers", requireAdmin("inventory.view"), approvalController.list);

router.post("/api/admin/inventory/transfers/:id/authorize", requireAdmin("inventory.authorize"), approvalController.authorize);
router.post("/api/admin/inventory/transfers/:id/receive", requireAdmin("inventory.receive_transfer"), approvalController.receive);
router.post("/api/admin/inventory/transfers/:id/cancel", requireAdmin("inventory.transfer"), approvalController.cancel);
router.post("/api/admin/inventory/adjustments/:id/authorize", requireAdmin("inventory.authorize"), approvalController.authorize);
router.post("/api/admin/inventory/adjustments/:id/confirm", requireAdmin("inventory.receive_transfer"), approvalController.receive);

router.post(
  "/api/admin/inventory/sales",
  requireAdmin("inventory.sell"),
  inventoryController.postSale
);

router.post(
  "/api/admin/inventory/sales/:id/reverse",
  requireAdmin("inventory.adjust"),
  inventoryController.reverseSale
);

router.get(
  "/api/admin/inventory/find",
  requireAdmin("inventory.view"),
  inventoryController.find
);

router.get(
  "/api/admin/inventory/low-stock",
  requireAdmin("inventory.view"),
  inventoryController.getLowStock
);

router.get(
  "/api/admin/inventory/report",
  requireAdmin("inventory.report"),
  inventoryController.getReport
);

// Reconciliation is a super-admin operation ("super admin" per §4.3.2).
router.post(
  "/api/admin/inventory/reconcile",
  requireAdmin("inventory.report"),
  requireSuperAdmin,
  inventoryController.reconcile
);

module.exports = router;
