const mongoose = require("mongoose");

/**
 * StockBalance — current quantity/weight at a node (FEATURE_PLAN.md §3.2.5).
 *
 * Only `stock-movement.service.postMovement()` writes this collection; every
 * change is paired with an immutable StockMovement so that
 * `Σ movements === balance.quantity` holds (see reconciliation).
 */
const stockBalanceSchema = new mongoose.Schema(
  {
    node: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "InventoryNode",
      required: true,
      index: true,
    },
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
    quantity: { type: Number, default: 0, min: 0 },
    reserved: { type: Number, default: 0, min: 0 },
    totalNetWeight: { type: Number, default: 0, min: 0 },
    totalGrossWeight: { type: Number, default: 0, min: 0 },
    version: { type: Number, default: 0 },
  },
  { timestamps: true }
);

stockBalanceSchema.index({ node: 1, product: 1, variant: 1 }, { unique: true });
stockBalanceSchema.index({ product: 1, variant: 1 });
stockBalanceSchema.index({ quantity: 1 });

const StockBalance = mongoose.model("StockBalance", stockBalanceSchema);

module.exports = { StockBalance };
