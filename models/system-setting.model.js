const mongoose = require("mongoose");

/**
 * Phase 0 — SystemSetting: stored configuration (feature flags, security and
 * session policy, hardware policy). `value` is Mixed so each key keeps its
 * natural JSON type (number, boolean, string, object).
 */
const systemSettingSchema = new mongoose.Schema(
  {
    key: {
      type: String,
      unique: true,
      required: true,
      trim: true,
    },
    value: {
      type: mongoose.Schema.Types.Mixed,
    },
    category: {
      type: String,
      default: "general",
      index: true,
    },
    isConfirmed: {
      type: Boolean,
      default: false,
    },
    confirmedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Admin",
      default: null,
    },
    confirmedAt: {
      type: Date,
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

/**
 * Built-in defaults. A stored SystemSetting document always wins over these.
 * Category is derived from the key prefix (e.g. "rateLimit.perIpPerMin" ->
 * "rateLimit") when a setting is first written.
 */
const DEFAULT_SETTINGS = {
  "audit.sealedSamplePercent": 0,
  "hardware.scaleMandatory": true,
  "lifecycle.enabled": false,
  // Phase 0 legacy keys (kept for compatibility).
  "rateLimit.perIpPerMin": 30,
  "rateLimit.perAdminPerMin": 120,
  // Phase 1 contract keys (FEATURE_PLAN.md §2.1 A4 / Q15).
  "security.rateLimit.enabled": true,
  "security.rateLimit.perIpPerMinute": 30,
  "security.rateLimit.perUserPerMinute": 120,
  "security.rateLimit.authPer15Minutes": 5,
  "session.idleMinutes": 15,
  "session.absoluteHours": 12,
  // Company profile (Phase 1 settings endpoints).
  "company.legalName": "",
  "company.gstin": "",
  "company.address": "",
};

const SystemSetting = mongoose.model("SystemSetting", systemSettingSchema);

/**
 * Read a setting: stored value -> DEFAULT_SETTINGS -> defaultValue.
 * Never throws: a failed DB read is logged and falls back to the defaults so
 * callers (boot code, rate limiter) can always proceed.
 *
 * @param {string} key e.g. "rateLimit.perIpPerMin"
 * @param {*} [defaultValue] returned only when neither the DB nor
 *   DEFAULT_SETTINGS has the key
 * @returns {Promise<*>}
 */
async function getSetting(key, defaultValue = undefined) {
  try {
    const setting = await SystemSetting.findOne({ key }).lean();
    // An explicitly stored `null` is a valid value; only "absent" falls through.
    if (setting && typeof setting.value !== "undefined") {
      return setting.value;
    }
  } catch (err) {
    console.error(`[system-setting] Failed to read "${key}":`, err.message);
  }

  if (Object.prototype.hasOwnProperty.call(DEFAULT_SETTINGS, key)) {
    return DEFAULT_SETTINGS[key];
  }
  return defaultValue;
}

// Also expose the helper as a model static so callers can use either
// SystemSetting.getSetting(...) or the named export.
SystemSetting.getSetting = getSetting;

module.exports = { SystemSetting, DEFAULT_SETTINGS, getSetting };
