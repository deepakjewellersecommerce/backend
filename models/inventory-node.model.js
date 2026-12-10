const mongoose = require("mongoose");

/**
 * InventoryNode — every place stock can come from, sit in, or go to
 * (FEATURE_PLAN.md §3.2.4).
 *
 * Q13: for a BOX the `code` is derived and immutable: `BOX${boxNumber}`, the
 * same token embedded in the SKU by ProductSequence. `boxNumber` is the single
 * shared key and is unique across boxes.
 */

const NODE_ROLES = {
  SOURCE: "SOURCE",
  STORAGE: "STORAGE",
  CHANNEL: "CHANNEL",
};

const NODE_TYPES = {
  PRODUCTION: "PRODUCTION",
  VENDOR: "VENDOR",
  WAREHOUSE: "WAREHOUSE",
  ZONE: "ZONE",
  BOX: "BOX",
  WEBSITE: "WEBSITE",
  SHOP: "SHOP",
  MALL: "MALL",
  COUNTER: "COUNTER",
  MARKETPLACE: "MARKETPLACE",
};

const METAL_SCOPES = {
  GOLD: "GOLD",
  SILVER: "SILVER",
  MIXED: "MIXED",
};

const AUDIT_STATES = {
  OPEN: "OPEN",
  SEALED: "SEALED",
  LOCKED: "LOCKED",
};

const BOX_KINDS = {
  PIECE: "PIECE",
  BULK: "BULK",
};

const STOCK_HOLDING_TYPES = new Set([
  NODE_TYPES.BOX,
  NODE_TYPES.SHOP,
  NODE_TYPES.COUNTER,
  NODE_TYPES.WEBSITE,
  NODE_TYPES.MALL,
  NODE_TYPES.MARKETPLACE,
]);

const inventoryNodeSchema = new mongoose.Schema(
  {
    role: {
      type: String,
      enum: Object.values(NODE_ROLES),
      required: true,
    },
    type: {
      type: String,
      enum: Object.values(NODE_TYPES),
      required: true,
    },

    name: { type: String, required: true, trim: true, maxlength: 100 },
    code: {
      type: String,
      required: true,
      trim: true,
      uppercase: true,
      maxlength: 30,
    },
    // Deliberately no default: non-box nodes must not store `null`, otherwise
    // a sparse unique index would treat them as duplicates.
    boxNumber: { type: Number, min: 1 },
    legacyCodes: [{ type: String, uppercase: true, trim: true }],

    parent: { type: mongoose.Schema.Types.ObjectId, ref: "InventoryNode", default: null },
    ancestors: [{ type: mongoose.Schema.Types.ObjectId, ref: "InventoryNode" }],
    pathLabel: { type: String, default: "" },

    holdsStock: { type: Boolean, default: false },
    sellableOnline: { type: Boolean, default: false },

    metalScope: {
      type: String,
      enum: [...Object.values(METAL_SCOPES), null],
      default: null,
    },
    categoryId: { type: mongoose.Schema.Types.ObjectId, ref: "Category", default: null },
    subCategoryIds: [{ type: mongoose.Schema.Types.ObjectId, ref: "Subcategory" }],

    capacity: {
      maxSlots: { type: Number, min: 0, default: 50 },
      maxWeightGrams: { type: Number, min: 0, default: null },
      slottingPolicy: {
        type: String,
        enum: ["MANUAL", "WEIGHT_ASC", "WEIGHT_BAND", "CATEGORY"],
        default: "MANUAL",
      },
      weightBands: [{ minGrams: Number, maxGrams: Number, label: String }],
    },
    position: {
      aisle: String,
      rack: String,
      shelf: String,
      bin: String,
      gridRow: Number,
      gridColumn: Number,
    },
    boxKind: {
      type: String,
      enum: Object.values(BOX_KINDS),
      default: BOX_KINDS.PIECE,
    },

    auditState: {
      type: String,
      enum: Object.values(AUDIT_STATES),
      default: AUDIT_STATES.OPEN,
    },
    seal: {
      sealId: String,
      epcHash: String,
      sealedAt: Date,
      sealedBy: { type: mongoose.Schema.Types.ObjectId, ref: "Admin" },
      lastVerifiedAt: Date,
      movementWatermark: Date,
    },
    lock: {
      isLocked: { type: Boolean, default: false },
      reason: String,
      lockedAt: Date,
      lockedBy: { type: mongoose.Schema.Types.ObjectId, ref: "Admin" },
      releasedAt: Date,
    },

    contact: { name: String, phone: String, email: String, gstin: String },
    address: { type: String, maxlength: 300 },
    notes: { type: String, maxlength: 500 },
    isActive: { type: Boolean, default: true },
    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: "Admin", default: null },
  },
  { timestamps: true }
);

inventoryNodeSchema.index({ code: 1 }, { unique: true });
inventoryNodeSchema.index({ boxNumber: 1 }, { unique: true, sparse: true });
inventoryNodeSchema.index({ parent: 1, isActive: 1 });
inventoryNodeSchema.index({ ancestors: 1 });
inventoryNodeSchema.index({ role: 1, type: 1, isActive: 1 });
inventoryNodeSchema.index({ auditState: 1 });
inventoryNodeSchema.index({ legacyCodes: 1 });

inventoryNodeSchema.pre("validate", function (next) {
  if (this.type === NODE_TYPES.BOX) {
    if (!this.boxNumber) {
      return next(new Error("boxNumber is required for BOX nodes"));
    }
    // Derived and immutable: the box code is always the SKU box token.
    this.code = `BOX${this.boxNumber}`;
    if (this.holdsStock === undefined || this.holdsStock === false) {
      this.holdsStock = true;
    }
  } else {
    // Keep the sparse unique index meaningful for non-box nodes.
    this.boxNumber = undefined;
  }

  if (STOCK_HOLDING_TYPES.has(this.type)) {
    if (this.holdsStock === undefined) this.holdsStock = true;
  }

  next();
});

const InventoryNode = mongoose.model("InventoryNode", inventoryNodeSchema);

module.exports = {
  InventoryNode,
  NODE_ROLES,
  NODE_TYPES,
  METAL_SCOPES,
  AUDIT_STATES,
  BOX_KINDS,
};
