const mongoose = require("mongoose");

/**
 * Phase 4 — HotSwapPolicy
 * Per-category / per-item / per-product sibling hot-swap tolerance policy.
 * Resolution precedence: PRODUCT -> ITEM -> CATEGORY -> GLOBAL.
 */
const SCOPES = ["GLOBAL", "ITEM", "CATEGORY", "PRODUCT"];
const HEAVIER_ACTIONS = ["DISPATCH_NO_CHARGE", "REQUIRE_APPROVAL"];
const LIGHTER_ACTIONS = ["REFUND_DELTA", "FULL_REFUND", "REQUIRE_APPROVAL"];
const REFUND_MODES = ["GATEWAY", "STORE_CREDIT", "MANUAL"];

const hotSwapPolicySchema = new mongoose.Schema(
  {
    scope: {
      type: String,
      enum: SCOPES,
      required: [true, "scope is required"]
    },
    scopeId: {
      type: mongoose.Schema.Types.ObjectId,
      default: null,
      index: true
    },
    tolerancePercent: {
      type: Number,
      default: 2,
      min: [0, "tolerancePercent cannot be negative"]
    },
    toleranceMg: {
      type: Number,
      default: 100,
      min: [0, "toleranceMg cannot be negative"]
    },
    maxWeightDeltaG: {
      type: Number,
      default: null,
      min: [0, "maxWeightDeltaG cannot be negative"]
    },
    heavierAction: {
      type: String,
      enum: HEAVIER_ACTIONS,
      default: "DISPATCH_NO_CHARGE"
    },
    lighterAction: {
      type: String,
      enum: LIGHTER_ACTIONS,
      default: "REFUND_DELTA"
    },
    refundMode: {
      type: String,
      enum: REFUND_MODES,
      default: "GATEWAY"
    },
    maxRefundAmount: {
      type: Number,
      default: null,
      min: [0, "maxRefundAmount cannot be negative"]
    },
    requiresApproval: { type: Boolean, default: false },
    isActive: { type: Boolean, default: true },
    effectiveFrom: { type: Date, default: Date.now },
    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: "Admin", default: null },
    updatedBy: { type: mongoose.Schema.Types.ObjectId, ref: "Admin", default: null }
  },
  { timestamps: true }
);

// One active policy per (scope, scopeId).
hotSwapPolicySchema.index(
  { scope: 1, scopeId: 1, isActive: 1 },
  { unique: true, partialFilterExpression: { isActive: true } }
);
hotSwapPolicySchema.index({ scope: 1, isActive: 1 });
hotSwapPolicySchema.index({ effectiveFrom: 1 });

/**
 * Resolve the most specific active policy for a given scope chain.
 * Precedence: PRODUCT -> ITEM -> CATEGORY -> GLOBAL.
 * @param {Object} params { productId, itemId, categoryId }
 * @returns {Promise<{ policy: HotSwapPolicy|null, scope: string|null }>}
 */
hotSwapPolicySchema.statics.resolve = async function ({
  productId,
  itemId,
  categoryId
} = {}) {
  if (productId) {
    const policy = await this.findOne({
      scope: "PRODUCT",
      scopeId: productId,
      isActive: true
    });
    if (policy) return { policy, scope: "PRODUCT" };
  }
  if (itemId) {
    const policy = await this.findOne({
      scope: "ITEM",
      scopeId: itemId,
      isActive: true
    });
    if (policy) return { policy, scope: "ITEM" };
  }
  if (categoryId) {
    const policy = await this.findOne({
      scope: "CATEGORY",
      scopeId: categoryId,
      isActive: true
    });
    if (policy) return { policy, scope: "CATEGORY" };
  }
  const policy = await this.findOne({
    scope: "GLOBAL",
    scopeId: null,
    isActive: true
  });
  if (policy) return { policy, scope: "GLOBAL" };
  return { policy: null, scope: null };
};

const HotSwapPolicy = mongoose.model("HotSwapPolicy", hotSwapPolicySchema);

module.exports = { HotSwapPolicy, SCOPES, HEAVIER_ACTIONS, LIGHTER_ACTIONS, REFUND_MODES };
