/**
 * Phase 4 — Hot Swap Controller
 *
 * Endpoints (FEATURE_PLAN.md §4.3.4):
 *   GET/POST   /api/admin/hot-swap-policies          pricing.view / pricing.edit_components
 *   PATCH/DELETE /api/admin/hot-swap-policies/:id    pricing.edit_components
 *   POST       /api/admin/hot-swap/simulate          pricing.view
 *   GET        /api/admin/hot-swap/events            pricing.view
 */

const mongoose = require("mongoose");
const catchAsync = require("../utility/catch-async");
const { successRes, internalServerError } = require("../utility");
const {
  resolveHotSwapPolicy,
  simulateHotSwap,
  recordHotSwapEvent,
  appError,
  HotSwapEvent
} = require("../services/hot-swap.service");
const { HotSwapPolicy } = require("../models/hot-swap-policy.model");
const Product = require("../models/product.model");
const ProductVariant = require("../models/product_varient");

function respondError(res, error) {
  if (error.statusCode) {
    return res.status(error.statusCode).json({
      status: "error",
      error: { code: error.code || "VALIDATION_ERROR", message: error.message }
    });
  }
  return internalServerError(res, error);
}

/**
 * GET /api/admin/hot-swap-policies — list policies (optionally scoped)
 */
module.exports.getHotSwapPolicies = catchAsync(async (req, res) => {
  const { scope, scopeId, isActive, productId, itemId, categoryId } = req.query;
  const filter = {};
  if (scope) filter.scope = scope;
  if (scopeId) filter.scopeId = scopeId;
  if (isActive !== undefined) filter.isActive = isActive === "true";

  // If a product/item/category is supplied, resolve the effective policy.
  if (productId || itemId || categoryId) {
    const { policy, scope: resolvedScope } = await resolveHotSwapPolicy({
      productId,
      itemId,
      categoryId
    });
    return successRes(res, {
      policies: policy ? [policy] : [],
      resolved: { policy, scope: resolvedScope },
      message: "Hot-swap policies retrieved"
    });
  }

  const policies = await HotSwapPolicy.find(filter)
    .sort({ scope: 1, scopeId: 1, createdAt: -1 })
    .lean();
  successRes(res, { policies, message: "Hot-swap policies retrieved" });
});

/**
 * POST /api/admin/hot-swap-policies — create a policy
 */
module.exports.createHotSwapPolicy = catchAsync(async (req, res) => {
  const {
    scope,
    scopeId,
    tolerancePercent,
    toleranceMg,
    maxWeightDeltaG,
    heavierAction,
    lighterAction,
    refundMode,
    maxRefundAmount,
    requiresApproval,
    isActive,
    effectiveFrom,
    createdBy
  } = req.body;

  if (!scope || !["GLOBAL", "ITEM", "CATEGORY", "PRODUCT"].includes(scope)) {
    throw appError(400, "VALIDATION_ERROR", "Invalid scope");
  }
  if (scope === "GLOBAL") {
    // GLOBAL policies carry no scopeId.
  } else if (!scopeId) {
    throw appError(400, "VALIDATION_ERROR", `scopeId is required for scope "${scope}"`);
  }

  const policy = await HotSwapPolicy.create({
    scope,
    scopeId: scope === "GLOBAL" ? null : scopeId,
    tolerancePercent,
    toleranceMg,
    maxWeightDeltaG,
    heavierAction,
    lighterAction,
    refundMode,
    maxRefundAmount,
    requiresApproval,
    isActive: isActive !== false,
    effectiveFrom: effectiveFrom || new Date(),
    createdBy
  });
  successRes(res, { policy, message: "Hot-swap policy created" });
});

/**
 * PATCH /api/admin/hot-swap-policies/:id — update a policy
 */
module.exports.updateHotSwapPolicy = catchAsync(async (req, res) => {
  const { id } = req.params;
  if (!mongoose.isValidObjectId(id)) {
    throw appError(400, "VALIDATION_ERROR", "Invalid policy id");
  }
  const updates = { ...req.body, updatedBy: req.admin?._id };
  if (updates.scope === "GLOBAL") updates.scopeId = null;
  const policy = await HotSwapPolicy.findByIdAndUpdate(id, updates, {
    new: true,
    runValidators: true
  });
  if (!policy) {
    throw appError(404, "NOT_FOUND", "Hot-swap policy not found");
  }
  successRes(res, { policy, message: "Hot-swap policy updated" });
});

/**
 * DELETE /api/admin/hot-swap-policies/:id — deactivate a policy
 */
module.exports.deleteHotSwapPolicy = catchAsync(async (req, res) => {
  const { id } = req.params;
  if (!mongoose.isValidObjectId(id)) {
    throw appError(400, "VALIDATION_ERROR", "Invalid policy id");
  }
  const policy = await HotSwapPolicy.findByIdAndUpdate(
    id,
    { isActive: false, updatedBy: req.admin?._id },
    { new: true }
  );
  if (!policy) {
    throw appError(404, "NOT_FOUND", "Hot-swap policy not found");
  }
  successRes(res, { policy, message: "Hot-swap policy deactivated" });
});

/**
 * POST /api/admin/hot-swap/simulate — simulate a sibling hot swap
 */
module.exports.simulateHotSwap = catchAsync(async (req, res) => {
  const {
    originalTagId,
    siblingTagId,
    originalWeightGrams,
    siblingWeightGrams,
    metalRatePerGram,
    productId,
    itemId,
    categoryId
  } = req.body;

  if (!siblingTagId || !originalWeightGrams || !siblingWeightGrams) {
    throw appError(
      400,
      "VALIDATION_ERROR",
      "siblingTagId, originalWeightGrams and siblingWeightGrams are required"
    );
  }

  // Resolve the applicable policy (product > item > category > global).
  let policy = null;
  let scope = null;
  if (productId || itemId || categoryId) {
    const resolved = await resolveHotSwapPolicy({ productId, itemId, categoryId });
    policy = resolved.policy;
    scope = resolved.scope;
  } else {
    // Fall back to a product-scoped policy carried on the original tag's product.
    const resolved = await resolveHotSwapPolicy({});
    policy = resolved.policy;
    scope = resolved.scope;
  }

  const result = await simulateHotSwap({
    originalWeightGrams,
    siblingWeightGrams,
    metalRatePerGram,
    policy,
    originalTagId,
    siblingTagId
  });

  successRes(res, {
    ...result,
    resolvedPolicy: { policy, scope },
    message: "Hot-swap simulation complete"
  });
});

/**
 * GET /api/admin/hot-swap/events — hot-swap audit log
 */
module.exports.getHotSwapEvents = catchAsync(async (req, res) => {
  const { orderId, policyId, status, originalTag, siblingTag } = req.query;
  const filter = {};
  if (orderId) filter.orderId = orderId;
  if (policyId) filter.policyId = policyId;
  if (status) filter.status = status;
  if (originalTag) filter.originalTag = originalTag;
  if (siblingTag) filter.siblingTag = siblingTag;

  const events = await HotSwapEvent.find(filter)
    .sort({ createdAt: -1 })
    .populate("originalTag", "rfidCode status")
    .populate("siblingTag", "rfidCode status")
    .populate("policyId", "scope scopeId")
    .populate("performedBy", "name email")
    .populate("approvedBy", "name email")
    .lean();
  successRes(res, { events, message: "Hot-swap events retrieved" });
});

/**
 * POST /api/admin/hot-swap/events — record an executed swap event
 */
module.exports.recordHotSwapEvent = catchAsync(async (req, res) => {
  const event = await recordHotSwapEvent(req.body);
  successRes(res, { event, message: "Hot-swap event recorded" });
});
