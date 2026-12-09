//  owner
const mongoose = require("mongoose");

// Register the Role model so `Admin.role` can be populated even when a caller
// loads this model outside of index.js (for example, the seed script).
require("./role.model");

const adminSchema = new mongoose.Schema(
  {
    name: {
      type: String,
      required: true,
    },
    email: {
      type: String,
      required: true,
    },
    password: {
      type: String,
      required: true,
    },
    accountType: {
      type: String,
      default: "admin",
    },
    isSuperAdmin: {
      type: Boolean,
      default: false,
    },
    role: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Role",
      default: null,
    },
    isActive: {
      type: Boolean,
      default: true,
    },
    tokenVersion: {
      type: Number,
      default: 0,
    },
    workLocations: [
      {
        type: mongoose.Schema.Types.ObjectId,
        ref: "InventoryNode",
      },
    ],
    totp: {
      enabled: {
        type: Boolean,
        default: false,
      },
      secretEnc: {
        type: String,
        default: null,
      },
      recoveryCodesHash: {
        type: [String],
        default: [],
      },
      enforcedByAdmin: {
        type: Boolean,
        default: false,
      },
    },
    lastLoginAt: {
      type: Date,
      default: null,
    },
  },
  { timestamps: true }
);

mongoose.model("Admin", adminSchema);
