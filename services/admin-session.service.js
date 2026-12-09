const crypto = require("crypto");
const mongoose = require("mongoose");

const AdminSession = require("../models/admin-session.model");

function hashUserAgent(userAgent) {
  if (!userAgent) return null;
  return crypto.createHash("sha256").update(String(userAgent)).digest("hex");
}

/**
 * Create a server-side AdminSession and return its sid.
 * @param {object} params
 * @param {object} params.admin Admin document
 * @param {object} params.req Express request (for ip/user-agent)
 * @param {number} [params.absoluteHours=12]
 * @param {Date} [params.mfaAt]
 * @returns {Promise<object>} AdminSession document
 */
async function createAdminSession({ admin, req, absoluteHours = 12, mfaAt = null }) {
  const now = new Date();
  const expiresAt = new Date(now.getTime() + absoluteHours * 60 * 60 * 1000);
  return AdminSession.create({
    admin: admin._id,
    sid: crypto.randomUUID(),
    tokenVersion: admin.tokenVersion || 0,
    ip: req ? req.ip : null,
    userAgentHash: hashUserAgent(req && req.headers && req.headers["user-agent"]),
    mfaAt: mfaAt || now,
    lastSeenAt: now,
    expiresAt,
  });
}

/**
 * Validate a session against its admin and the idle/absolute policy.
 *
 * @returns {{ok: true, session: object}|{ok: false, reason: string}}
 */
function evaluateSession(session, admin, { idleMinutes = 15, now = new Date() } = {}) {
  if (!session) return { ok: false, reason: "missing" };
  if (session.revokedAt) return { ok: false, reason: "revoked" };
  if (String(session.admin) !== String(admin._id)) {
    return { ok: false, reason: "mismatch" };
  }
  if (session.tokenVersion !== (admin.tokenVersion || 0)) {
    return { ok: false, reason: "tokenVersion" };
  }
  if (session.expiresAt && now.getTime() > new Date(session.expiresAt).getTime()) {
    return { ok: false, reason: "absolute" };
  }
  const idleMs = Math.max(0, idleMinutes) * 60 * 1000;
  const lastSeen = session.lastSeenAt ? new Date(session.lastSeenAt).getTime() : 0;
  if (now.getTime() - lastSeen > idleMs) {
    return { ok: false, reason: "idle" };
  }
  return { ok: true, session };
}

/**
 * Refresh lastSeenAt at most once per minute.
 */
async function touchSession(session, now = new Date()) {
  const lastSeen = session.lastSeenAt ? new Date(session.lastSeenAt).getTime() : 0;
  if (now.getTime() - lastSeen < 60 * 1000) return session;
  session.lastSeenAt = now;
  await AdminSession.updateOne(
    { _id: session._id },
    { $set: { lastSeenAt: now } }
  );
  return session;
}

async function revokeAllSessions(adminId, now = new Date()) {
  if (!adminId) return;
  await AdminSession.updateMany(
    { admin: adminId, revokedAt: null },
    { $set: { revokedAt: now } }
  );
}

async function revokeSession(sid, now = new Date()) {
  if (!sid) return;
  await AdminSession.updateOne(
    { sid, revokedAt: null },
    { $set: { revokedAt: now } }
  );
}

module.exports = {
  hashUserAgent,
  createAdminSession,
  evaluateSession,
  touchSession,
  revokeAllSessions,
  revokeSession,
  AdminSession: mongoose.model("AdminSession"),
};
