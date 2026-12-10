const mongoose = require("mongoose");

/**
 * Phase 4 — HotSwapEvent
 * Immutable audit record of every sibling hot-swap attempt.
 */
const SWAP_STATUSES = ["AUTO", "PENDING_APPROVAL", "APPROVED", "REJECTED", "COMPLETED"];

const hotSwapEventSchema = new mongoose.Schema(
  {
    orderId: { type: mongoose.Schema.Types.ObjectId, ref: "Order", default: null },
    originalTag: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "RfidTag",
      required: [true, "originalTag is required"]
    },
    siblingTag: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "RfidTag",
      required: [true, "siblingTag is required"]
    },
    originalWeightGrams: {
      type: Number,
      required: [true, "originalWeightGrams is required"],
      min: [0, "originalWeightGrams cannot be negative"]
    },
    siblingWeightGrams: {
      type: Number,
      required: [true, "siblingWeightGrams is required"],
      min: [0, "siblingWeightGrams cannot be negative"]
    },
    deltaGrams: { type: Number, required: true },
    action: { type: String, required: true },
    refundAmount: { type: Number, default: 0, min: [0, "refundAmount cannot be negative"] },
    policyId: { type: mongoose.Schema.Types.ObjectId, ref: "HotSwapPolicy", default: null },
    status: {
      type: String,
      enum: SWAP_STATUSES,
      default: "AUTO"
    },
    approvedBy: { type: mongoose.Schema.Types.ObjectId, ref: "Admin", default: null },
    performedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Admin",
      required: [true, "performedBy is required"]
    },
    notes: { type: String, trim: true }
  },
  { timestamps: true }
);

hotSwapEventSchema.index({ orderId: 1 });
hotSwapEventSchema.index({ originalTag: 1 });
hotSwapEventSchema.index({ siblingTag: 1 });
hotSwapEventSchema.index({ policyId: 1 });
hotSwapEventSchema.index({ status: 1 });
hotSwapEventSchema.index({ action: 1 });
hotSwapEventSchema.index({ createdAt: -1 });

const HotSwapEvent = mongoose.model("HotSwapEvent", hotSwapEventSchema);

module.exports = { HotSwapEvent, SWAP_STATUSES };
