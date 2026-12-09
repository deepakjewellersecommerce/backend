const mongoose = require("mongoose");

/**
 * Phase 1 — server-side admin session used for sliding idle expiry and a hard
 * 12-hour absolute expiry (FEATURE_PLAN.md §3.2.3).
 */
const adminSessionSchema = new mongoose.Schema(
  {
    admin: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Admin",
      required: true,
      index: true,
    },
    sid: {
      type: String,
      required: true,
      unique: true,
    },
    tokenVersion: {
      type: Number,
      default: 0,
    },
    ip: {
      type: String,
      default: null,
    },
    userAgentHash: {
      type: String,
      default: null,
    },
    deviceId: {
      type: String,
      default: null,
    },
    mfaAt: {
      type: Date,
      default: null,
    },
    lastSeenAt: {
      type: Date,
      default: Date.now,
    },
    expiresAt: {
      type: Date,
      required: true,
    },
    revokedAt: {
      type: Date,
      default: null,
    },
  },
  { timestamps: true }
);

adminSessionSchema.index({ admin: 1, lastSeenAt: -1 });
// TTL cleanup: MongoDB removes documents once expiresAt passes.
adminSessionSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

module.exports = mongoose.model("AdminSession", adminSessionSchema);
