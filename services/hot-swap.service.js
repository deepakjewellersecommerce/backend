const mongoose = require("mongoose");
const { HotSwapPolicy } = require("../models/hot-swap-policy.model");
const { HotSwapEvent } = require("../models/hot-swap-event.model");
const { RfidTag } = require("../models/rfid-tag.model");
const { InventoryNode } = require("../models/inventory-node.model");

/**
 * Phase 4 — Hot Swap Service
 *
 * Resolves the most specific active HotSwapPolicy (PRODUCT -> ITEM -> CATEGORY ->
 * GLOBAL) and simulates a sibling hot-swap: heavier within tolerance ->
 * DISPATCH_NO_CHARGE, lighter within tolerance -> REFUND_DELTA (delta * rate),
 * outside tolerance -> REQUIRE_APPROVAL. A locked / missing / reserved sibling
 * is rejected.
 */

function appError(statusCode, code, message) {
  const err = new Error(message);
  err.statusCode = statusCode;
  err.code = code;
  return err;
}

// Statuses that make a sibling tag unavailable for a hot swap.
const UNAVAILABLE_TAG_STATUSES = ["SOLD", "RETURNED", "DEACTIVATED"];

/**
 * Resolve the most specific active policy for a product / item / category.
 * Precedence: PRODUCT -> ITEM -> CATEGORY -> GLOBAL.
 *
 * @param {Object} params { productId, itemId, categoryId }
 * @returns {Promise<{ policy: HotSwapPolicy|null, scope: string|null }>}
 */
async function resolveHotSwapPolicy({ productId, itemId, categoryId } = {}) {
  return HotSwapPolicy.resolve({ productId, itemId, categoryId });
}

/**
 * Validate that a sibling tag is eligible for a hot swap:
 * exists, is ACTIVE (not sold/returned/deactivated), and is not in a LOCKED box.
 *
 * @param {ObjectId|string} siblingTagId
 * @returns {Promise<{ tag, box }>}
 */
async function assertSiblingAvailable(siblingTagId) {
  if (!mongoose.isValidObjectId(siblingTagId)) {
    throw appError(400, "VALIDATION_ERROR", "Invalid siblingTagId");
  }

  const sibling = await RfidTag.findById(siblingTagId).lean();
  if (!sibling) {
    throw appError(404, "SIBLING_NOT_FOUND", "Sibling tag not found");
  }

  if (!UNAVAILABLE_TAG_STATUSES.includes(sibling.status) && sibling.status !== "ACTIVE") {
    throw appError(
      400,
      "SIBLING_UNAVAILABLE",
      `Sibling tag is ${sibling.status} and cannot be used for a hot swap`
    );
  }
  if (sibling.status !== "ACTIVE") {
    throw appError(
      400,
      "SIBLING_UNAVAILABLE",
      `Sibling tag is ${sibling.status} and cannot be used for a hot swap`
    );
  }

  let box = null;
  if (sibling.currentNode) {
    if (!mongoose.isValidObjectId(sibling.currentNode)) {
      throw appError(400, "VALIDATION_ERROR", "Invalid sibling currentNode");
    }
    box = await InventoryNode.findById(sibling.currentNode).lean();
    if (!box) {
      throw appError(404, "BOX_NOT_FOUND", "Sibling box not found");
    }
    if (box.auditState === "LOCKED") {
      throw appError(
        400,
        "SIBLING_BOX_LOCKED",
        "Sibling tag is in a locked box and cannot be used for a hot swap"
      );
    }
  }

  return { tag: sibling, box };
}

/**
 * Simulate a sibling hot swap and return the action + refund amount.
 * Does not persist a HotSwapEvent (preview only).
 *
 * @param {Object} params
 * @returns {Promise<{ deltaGrams, deltaMg, deltaPercent, withinTolerance, action, refundAmount, policy, scope }>}
 */
async function simulateHotSwap({
  originalWeightGrams,
  siblingWeightGrams,
  metalRatePerGram,
  policy,
  originalTagId,
  siblingTagId
} = {}) {
  if (!policy || !policy.isActive) {
    throw appError(400, "NO_ACTIVE_POLICY", "No active hot-swap policy applies");
  }

  const originalWeight = Number(originalWeightGrams);
  const siblingWeight = Number(siblingWeightGrams);
  const rate = Number(metalRatePerGram);

  if (!originalWeight || originalWeight <= 0) {
    throw appError(400, "VALIDATION_ERROR", "originalWeightGrams must be positive");
  }
  if (!siblingWeight || siblingWeight <= 0) {
    throw appError(400, "VALIDATION_ERROR", "siblingWeightGrams must be positive");
  }

  // Validate sibling availability (locked / missing / reserved rejected).
  await assertSiblingAvailable(siblingTagId);

  if (originalTagId) {
    if (!mongoose.isValidObjectId(originalTagId)) {
      throw appError(400, "VALIDATION_ERROR", "Invalid originalTagId");
    }
    const original = await RfidTag.findById(originalTagId).lean();
    if (!original) {
      throw appError(404, "ORIGINAL_TAG_NOT_FOUND", "Original tag not found");
    }
  }

  const delta = siblingWeight - originalWeight;
  const absDelta = Math.abs(delta);
  const deltaMg = absDelta * 1000; // grams -> milligrams
  const deltaPercent = (absDelta / originalWeight) * 100;

  const tolerancePercent = Number(policy.tolerancePercent || 2);
  const toleranceMg = Number(policy.toleranceMg || 100);
  const maxWeightDeltaG = policy.maxWeightDeltaG == null ? null : Number(policy.maxWeightDeltaG);

  const withinTolerance =
    deltaMg <= toleranceMg &&
    deltaPercent <= tolerancePercent &&
    (maxWeightDeltaG === null || absDelta <= maxWeightDeltaG);

  let action;
  let refundAmount = 0;

  if (withinTolerance) {
    if (delta > 0) {
      // Heavier sibling: dispatch at no extra charge (or require approval if policy says so).
      action = policy.heavierAction || "DISPATCH_NO_CHARGE";
      refundAmount = 0;
    } else if (delta < 0) {
      // Lighter sibling: refund the delta (or full refund / require approval).
      action = policy.lighterAction || "REFUND_DELTA";
      if (action === "REFUND_DELTA") {
        refundAmount = absDelta * rate;
      } else if (action === "FULL_REFUND") {
        refundAmount = originalWeight * rate;
      } else {
        action = "REQUIRE_APPROVAL";
        refundAmount = 0;
      }
    } else {
      action = "DISPATCH_NO_CHARGE";
      refundAmount = 0;
    }

    // Cap the refund at the policy maximum.
    if (
      policy.maxRefundAmount != null &&
      refundAmount > policy.maxRefundAmount
    ) {
      refundAmount = policy.maxRefundAmount;
    }
  } else {
    action = "REQUIRE_APPROVAL";
    refundAmount = 0;
  }

  return {
    deltaGrams: delta,
    deltaMg,
    deltaPercent: parseFloat(deltaPercent.toFixed(4)),
    withinTolerance,
    action,
    refundAmount: parseFloat(refundAmount.toFixed(2)),
    policy: {
      id: policy._id,
      scope: policy.scope,
      scopeId: policy.scopeId,
      tolerancePercent,
      toleranceMg,
      maxWeightDeltaG,
      heavierAction: policy.heavierAction,
      lighterAction: policy.lighterAction,
      refundMode: policy.refundMode,
      maxRefundAmount: policy.maxRefundAmount,
      requiresApproval: policy.requiresApproval
    },
    scope: policy.scope
  };
}

/**
 * Record a HotSwapEvent after a swap is executed/confirmed.
 *
 * @returns {Promise<HotSwapEvent>}
 */
async function recordHotSwapEvent(eventData) {
  const event = await HotSwapEvent.create(eventData);
  return event;
}

module.exports = {
  appError,
  resolveHotSwapPolicy,
  assertSiblingAvailable,
  simulateHotSwap,
  recordHotSwapEvent,
  HotSwapEvent,
  UNAVAILABLE_TAG_STATUSES
};
