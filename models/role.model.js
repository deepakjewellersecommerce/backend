const mongoose = require("mongoose");

const roleSchema = new mongoose.Schema(
  {
    name: {
      type: String,
      required: true,
      trim: true,
      maxlength: 50,
    },
    description: {
      type: String,
      trim: true,
      maxlength: 300,
    },
    permissions: [
      {
        _id: false,
        key: { type: String, required: true },
        scope: {
          type: String,
          enum: ["ASSIGNED", "ALL"],
          default: undefined,
        },
      },
    ],
    requireTotp: {
      type: Boolean,
      default: false,
    },
    zoneAccessMode: {
      type: String,
      enum: ["ALL", "GRANTED"],
      default: "GRANTED",
    },
    zoneGrants: [
      {
        _id: false,
        zone: {
          type: mongoose.Schema.Types.ObjectId,
          ref: "InventoryNode",
          required: true,
        },
        level: {
          type: String,
          enum: ["READ", "WRITE"],
          default: "READ",
        },
      },
    ],
    isSystem: {
      type: Boolean,
      default: false,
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
    updatedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Admin",
      default: null,
    },
  },
  { timestamps: true }
);

// Role names are case-insensitively unique.
roleSchema.index(
  { name: 1 },
  { unique: true, collation: { locale: "en", strength: 2 } }
);

module.exports = mongoose.model("Role", roleSchema);
