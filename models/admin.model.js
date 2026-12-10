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
    phone: {
      type: String,
      trim: true,
      default: null,
    },
    employeeCode: {
      type: String,
      uppercase: true,
      trim: true,
      default: undefined,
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
    // `status` is the Phase 1 contract; `isActive` is retained for backwards
    // compatibility with the existing codebase. Both are kept in sync.
    status: {
      type: String,
      enum: ["ACTIVE", "DISABLED"],
      default: "ACTIVE",
    },
    isActive: {
      type: Boolean,
      default: true,
    },
    tokenVersion: {
      type: Number,
      default: 0,
    },
    mustChangePassword: {
      type: Boolean,
      default: false,
    },
    // Phase 1 canonical field.
    locations: [
      {
        type: mongoose.Schema.Types.ObjectId,
        ref: "InventoryNode",
      },
    ],
    // Phase 0 legacy field kept for existing data.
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
      // AES-256-GCM ciphertext envelope, serialized as JSON:
      // { keyId, iv, tag, ciphertext }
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
      confirmedAt: {
        type: Date,
        default: null,
      },
      // Highest TOTP step already accepted (replay protection).
      lastUsedStep: {
        type: Number,
        default: 0,
      },
      // MFA challenge failure tracking / lockout.
      failedAttempts: {
        type: Number,
        default: 0,
      },
      lockedUntil: {
        type: Date,
        default: null,
      },
    },
    lastLoginAt: {
      type: Date,
      default: null,
    },
    createdBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Admin",
      default: null,
    },
  },
  { timestamps: true }
);

adminSchema.index({ role: 1 });
adminSchema.index({ status: 1 });
adminSchema.index(
  { employeeCode: 1 },
  {
    unique: true,
    partialFilterExpression: { employeeCode: { $type: "string" } },
  }
);

const Admin = mongoose.model("Admin", adminSchema);

/**
 * An account is usable only when it is not disabled via either flag.
 * @param {object} admin
 * @returns {boolean}
 */
Admin.isDisabled = function isDisabled(admin) {
  if (!admin) return true;
  return admin.isActive === false || admin.status === "DISABLED";
};

module.exports = Admin;
module.exports.Admin = Admin;
