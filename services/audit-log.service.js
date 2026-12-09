const { AuditLog } = require("../models/audit-log.model");

/**
 * Record a Phase 0 audit entry (auth, RBAC, settings, movements, KYC, ...).
 *
 * Never throws on logging failure — the audit trail must never take down the
 * request that triggered it. Errors are logged to the console and `null` is
 * returned. Pass `strict: true` to surface write failures instead (tests,
 * migrations, one-off scripts).
 *
 * @param {object} payload
 * @param {string} payload.action one of AUDIT_ACTIONS (required by the schema)
 * @param {string} [payload.actor] Admin id of the actor
 * @param {string} [payload.actorEmail]
 * @param {string} [payload.targetType] e.g. "Role", "Admin", "SystemSetting"
 * @param {string} [payload.targetId]
 * @param {*} [payload.before] state before the change
 * @param {*} [payload.after] state after the change
 * @param {string} [payload.reason]
 * @param {string} [payload.ip]
 * @param {string} [payload.userAgent]
 * @param {boolean} [payload.strict] rethrow on failure instead of swallowing
 * @returns {Promise<object|null>} the created audit document, or null on failure
 */
async function recordAudit(payload = {}) {
  const { strict = false, ...entry } = payload;

  try {
    return await AuditLog.create(entry);
  } catch (err) {
    console.error("[audit] recordAudit failed:", err.message);
    if (strict) throw err;
    return null;
  }
}

module.exports = { recordAudit };
