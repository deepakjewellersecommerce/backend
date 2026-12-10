/**
 * Phase 4 — Pricing Configurator Routes (FEATURE_PLAN.md §4.3.4)
 *
 *   GET/PUT    /api/admin/pricing/config           pricing.view / pricing.edit_components
 *   GET/PUT    /api/admin/pricing/weight-bands     pricing.view / pricing.edit_weight_bands
 *   GET/PUT    /api/admin/pricing/rate-policy      pricing.view / pricing.edit_rates
 *   POST       /api/admin/pricing/preview          pricing.view
 *   POST       /api/admin/pricing/impact           pricing.view
 *   POST       /api/admin/pricing/confirm-defaults pricing.edit_components
 *   GET        /api/admin/pricing/freeze-history   pricing.view
 *   POST       /api/admin/pricing/freeze           pricing.freeze
 *   POST       /api/admin/pricing/unfreeze         pricing.freeze
 */

const express = require("express");
const router = express.Router();
const ctrl = require("../controllers/pricing-configurator.controller");
const { requireAdmin } = require("../middlewares/requireLogin");

// --- Pricing config (resolve + save) ---
router.get(
  "/api/admin/pricing/config",
  requireAdmin("pricing.view"),
  ctrl.getPricingConfig
);
router.put(
  "/api/admin/pricing/config",
  requireAdmin("pricing.edit_components"),
  ctrl.updatePricingConfig
);

// --- Weight bands ---
router.get(
  "/api/admin/pricing/weight-bands",
  requireAdmin("pricing.view"),
  ctrl.getWeightBands
);
router.put(
  "/api/admin/pricing/weight-bands",
  requireAdmin("pricing.edit_weight_bands"),
  ctrl.updateWeightBands
);

// --- Rate policy ---
router.get(
  "/api/admin/pricing/rate-policy",
  requireAdmin("pricing.view"),
  ctrl.getRatePolicy
);
router.put(
  "/api/admin/pricing/rate-policy",
  requireAdmin("pricing.edit_rates"),
  ctrl.updateRatePolicy
);

// --- Preview / impact / confirm ---
router.post(
  "/api/admin/pricing/preview",
  requireAdmin("pricing.view"),
  ctrl.previewPrice
);
router.post(
  "/api/admin/pricing/impact",
  requireAdmin("pricing.view"),
  ctrl.previewImpact
);
router.post(
  "/api/admin/pricing/confirm-defaults",
  requireAdmin("pricing.edit_components"),
  ctrl.confirmDefaults
);

// --- Freeze history / freeze / unfreeze ---
router.get(
  "/api/admin/pricing/freeze-history",
  requireAdmin("pricing.view"),
  ctrl.getFreezeHistory
);
router.post(
  "/api/admin/pricing/freeze",
  requireAdmin("pricing.freeze"),
  ctrl.freezeComponent
);
router.post(
  "/api/admin/pricing/unfreeze",
  requireAdmin("pricing.freeze"),
  ctrl.unfreezeComponent
);

module.exports = router;
