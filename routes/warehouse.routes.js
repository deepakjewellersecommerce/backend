const express = require("express");
const router = express.Router();
const warehouseController = require("../controllers/warehouse.controller");
const { requireAdmin } = require("../middlewares/requireLogin");

// Warehouse tree & boxes (FEATURE_PLAN.md §4.3.2)
router.get(
  "/api/admin/inventory/nodes/tree",
  requireAdmin("inventory.view"),
  warehouseController.getTree
);

router.get(
  "/api/admin/inventory/nodes",
  requireAdmin("inventory.view"),
  warehouseController.listNodes
);

router.post(
  "/api/admin/inventory/nodes",
  requireAdmin("inventory.manage_locations"),
  warehouseController.createNode
);

router.get(
  "/api/admin/inventory/nodes/:id",
  requireAdmin("inventory.view"),
  warehouseController.getNode
);

router.patch(
  "/api/admin/inventory/nodes/:id",
  requireAdmin("inventory.manage_locations"),
  warehouseController.updateNode
);

router.post(
  "/api/admin/inventory/nodes/:id/move",
  requireAdmin("inventory.manage_locations"),
  warehouseController.moveNode
);

router.delete(
  "/api/admin/inventory/nodes/:id",
  requireAdmin("inventory.manage_locations"),
  warehouseController.deleteNode
);

router.get(
  "/api/admin/inventory/boxes/:id/contents",
  requireAdmin("inventory.view"),
  warehouseController.boxContents
);

router.post(
  "/api/admin/inventory/boxes/:id/open",
  requireAdmin("inventory.open_box"),
  warehouseController.openBox
);

router.post(
  "/api/admin/inventory/boxes/:id/reseal",
  requireAdmin("inventory.audit_run"),
  warehouseController.resealBox
);

module.exports = router;
