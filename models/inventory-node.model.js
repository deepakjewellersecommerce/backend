const mongoose = require("mongoose");

/**
 * Phase 1 — the minimal `InventoryNode` tree needed for zone grants and
 * zone-based access enforcement. The full warehouse fields land in Phase 2;
 * this schema intentionally keeps the same field names so those extensions
 * are additive.
 */
const inventoryNodeSchema = new mongoose.Schema(
  {
    role: {
      type: String,
      enum: ["SOURCE", "STORAGE", "CHANNEL"],
      default: "STORAGE",
    },
    type: {
      type: String,
      enum: [
        "PRODUCTION",
        "PRODUCTION_STAGE",
        "VENDOR",
        "WAREHOUSE",
        "ZONE",
        "BOX",
        "WEBSITE",
        "SHOP",
        "MALL",
        "COUNTER",
        "MARKETPLACE",
      ],
      required: true,
    },
    name: {
      type: String,
      required: true,
      trim: true,
      maxlength: 100,
    },
    code: {
      type: String,
      required: true,
      trim: true,
      uppercase: true,
      maxlength: 30,
    },
    boxNumber: {
      type: Number,
      min: 1,
      // Must stay absent (not null) so the unique index can remain sparse:
      // many zones/warehouses have no box number.
      default: undefined,
    },
    legacyCodes: [{ type: String, uppercase: true }],

    parent: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "InventoryNode",
      default: null,
    },
    ancestors: [
      {
        type: mongoose.Schema.Types.ObjectId,
        ref: "InventoryNode",
      },
    ],
    pathLabel: {
      type: String,
      default: null,
    },

    holdsStock: {
      type: Boolean,
      default: false,
    },
    sellableOnline: {
      type: Boolean,
      default: false,
    },
    metalScope: {
      type: String,
      enum: ["GOLD", "SILVER", "MIXED"],
      default: null,
    },
    isActive: {
      type: Boolean,
      default: true,
    },
    createdBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Admin",
      default: null,
    },
  },
  { timestamps: true }
);

inventoryNodeSchema.index({ code: 1 }, { unique: true });
inventoryNodeSchema.index(
  { boxNumber: 1 },
  {
    unique: true,
    partialFilterExpression: { boxNumber: { $type: "number" } },
  }
);
inventoryNodeSchema.index({ parent: 1, isActive: 1 });
inventoryNodeSchema.index({ ancestors: 1 });
inventoryNodeSchema.index({ type: 1, metalScope: 1 });

module.exports = mongoose.model("InventoryNode", inventoryNodeSchema);
