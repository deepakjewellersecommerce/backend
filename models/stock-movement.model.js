const mongoose = require("mongoose");

/**
 * StockMovement — append-only ledger (FEATURE_PLAN.md §3.2.6 / §2.2 B3).
 *
 * A movement is never edited or deleted. A correction is a new movement with
 * `reverses: originalId`. The `hash`/`hashPrev` pair forms a simple hash chain.
 */

const MOVEMENT_TYPES = {
  RECEIPT: "RECEIPT",
  INITIAL_PLACEMENT: "INITIAL_PLACEMENT",
  TRANSFER: "TRANSFER",
  SALE: "SALE",
  RETURN: "RETURN",
  ADJUSTMENT: "ADJUSTMENT",
  GATE_PASS_OUT: "GATE_PASS_OUT",
  GATE_PASS_IN: "GATE_PASS_IN",
  AUDIT_CORRECTION: "AUDIT_CORRECTION",
};

const stockMovementSchema = new mongoose.Schema(
  {
    type: {
      type: String,
      enum: Object.values(MOVEMENT_TYPES),
      required: true,
      index: true,
    },
    direction: {
      type: String,
      enum: ["IN", "OUT"],
      default: "IN",
    },
    from: { type: mongoose.Schema.Types.ObjectId, ref: "InventoryNode", default: null, index: true },
    to: { type: mongoose.Schema.Types.ObjectId, ref: "InventoryNode", default: null, index: true },
    product: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Product",
      required: true,
      index: true,
    },
    variant: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "ProductVarient",
      default: null,
      index: true,
    },
    quantity: { type: Number, required: true, min: 0 },
    rfidCodes: [{ type: String, uppercase: true, trim: true }],
    pouches: [{ type: mongoose.Schema.Types.ObjectId, ref: "RfidTag" }],
    reference: { type: mongoose.Schema.Types.Mixed, default: null },
    unitCost: { type: Number, default: null },
    reason: { type: String, default: "" },
    performedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Admin",
      default: null,
      index: true,
    },
    approvalId: { type: mongoose.Schema.Types.ObjectId, default: null },
    reverses: { type: mongoose.Schema.Types.ObjectId, ref: "StockMovement", default: null, index: true },
    weightCaptureId: { type: mongoose.Schema.Types.ObjectId, default: null },
    // Phase 3 — "SCALE" | "MANUAL_OVERRIDE" when a capture was consumed.
    weightSource: { type: String, default: null },
    hashPrev: { type: String, default: null },
    hash: { type: String, default: null, index: true },
  },
  { timestamps: true }
);

stockMovementSchema.index({ product: 1, variant: 1, createdAt: -1 });
stockMovementSchema.index({ from: 1, createdAt: -1 });
stockMovementSchema.index({ to: 1, createdAt: -1 });
stockMovementSchema.index({ type: 1, createdAt: -1 });

// Append-only guards. New movements are allowed; updates/deletes are not.
stockMovementSchema.pre("save", function (next) {
  if (!this.isNew) {
    return next(new Error("StockMovement is append-only and cannot be modified"));
  }
  next();
});

const blockMutation = function (next) {
  next(new Error("StockMovement is append-only and cannot be modified"));
};

stockMovementSchema.pre("updateOne", blockMutation);
stockMovementSchema.pre("updateMany", blockMutation);
stockMovementSchema.pre("findOneAndUpdate", blockMutation);
stockMovementSchema.pre("deleteOne", blockMutation);
stockMovementSchema.pre("deleteMany", blockMutation);
stockMovementSchema.pre("findOneAndDelete", blockMutation);

const StockMovement = mongoose.model("StockMovement", stockMovementSchema);

module.exports = { StockMovement, MOVEMENT_TYPES };
