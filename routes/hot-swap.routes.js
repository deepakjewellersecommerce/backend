/**
 * Phase 4 — Hot Swap Routes (FEATURE_PLAN.md §4.3.4)
 *
 *   GET/POST   /api/admin/hot-swap-policies          pricing.view / pricing.edit_components
 *   PATCH/DELETE /api/admin/hot-swap-policies/:id    pricing.edit_components
 *   POST       /api/admin/hot-swap/simulate          pricing.view
 *   GET        /api/admin/hot-swap/events            pricing.view
 */

const express = require("express");
const router = express.Router();
const ctrl = require("../controllers/hot-swap.controller");
const { requireAdmin } = require("../middlewares/requireLogin");
const { validateObjectId } = require("../middlewares/validation");

// --- Policies ---
router.get(
  "/api/admin/hot-swap-policies",
  requireAdmin("pricing.view"),
  ctrl.getHotSwapPolicies
);
router.post(
  "/api/admin/hot-swap-policies",
  requireAdmin("pricing.edit_components"),
  ctrl.createHotSwapPolicy
);
router.patch(
  "/api/admin/hot-swap-policies/:id",
  requireAdmin("pricing.edit_components"),
  validateObjectId("id"),
  ctrl.updateHotSwapPolicy
);
router.delete(
  "/api/admin/hot-swap-policies/:id",
  requireAdmin("pricing.edit_components"),
  validateObjectId("id"),
  ctrl.deleteHotSwapPolicy
);

// --- Simulate + events ---
router.post(
  "/api/admin/hot-swap/simulate",
  requireAdmin("pricing.view"),
  ctrl.simulateHotSwap
);
router.get(
  "/api/admin/hot-swap/events",
  requireAdmin("pricing.view"),
  ctrl.getHotSwapEvents
);
router.post(
  "/api/admin/hot-swap/events",
  requireAdmin("pricing.edit_components"),
  ctrl.recordHotSwapEvent
);

module.exports = router;
