const mongoose = require("mongoose");
const jwt = require("jsonwebtoken");
const { errorRes } = require("../utility");
const { buildAccess, assertZone } = require("../services/access.service");
const {
  AdminSession,
  evaluateSession,
  touchSession,
  revokeSession,
} = require("../services/admin-session.service");
const { getSetting } = require("../models/system-setting.model");
const { adminUserLimiter } = require("./rateLimiter");

const Admin = mongoose.model("Admin");
const User = mongoose.model("User");
const JWT_SECRET_ADMIN = process.env.JWT_SECRET_ADMIN;
const JWT_SECRET_USER = process.env.JWT_SECRET_USER;

const getAdminToken = (req) => {
  const authHeader = req.headers.authorization;
  if (authHeader && authHeader.startsWith("Bearer ")) {
    const bearer = authHeader.substring(7);
    if (bearer) return bearer;
  }

  // CSRF: the cookie is SameSite=None, so another site can send it. Reads only.
  if (["GET", "HEAD"].includes(req.method) && req.cookies && req.cookies.admin_token) {
    return req.cookies.admin_token;
  }

  return null;
};

async function resolveSession(payload, admin) {
  if (!payload.sid) {
    // Legacy (phase 0) tokens carry no server-side session. Keep them working
    // so existing clients are not forced to re-authenticate during rollout.
    return { ok: true, session: null };
  }

  const session = await AdminSession.findOne({ sid: payload.sid });
  const idleMinutes = Number(await getSetting("session.idleMinutes", 15));

  const evaluation = evaluateSession(session, admin, {
    idleMinutes: Number.isFinite(idleMinutes) ? idleMinutes : 15,
  });

  if (!evaluation.ok) {
    if (session && (evaluation.reason === "idle" || evaluation.reason === "absolute")) {
      await revokeSession(payload.sid).catch(() => {});
    }
    return { ok: false, reason: evaluation.reason, session };
  }

  await touchSession(session);
  return { ok: true, session };
}

module.exports.requireAdminLogin = async (req, res, next) => {
  const token = getAdminToken(req);

  if (!token) return errorRes(res, 401, "Unauthorized access.");

  let payload;
  try {
    payload = jwt.verify(token, JWT_SECRET_ADMIN);
  } catch (err) {
    return errorRes(res, 401, "Unauthorized access.");
  }

  // Purpose-scoped MFA tokens must never authenticate a normal request.
  if (payload.purpose && payload.purpose !== "admin") {
    return errorRes(res, 401, "Unauthorized access.");
  }

  try {
    const admin = await Admin.findById(payload._id)
      .select("-password -__v")
      .populate({
        path: "role",
        select:
          "name permissions requireTotp zoneAccessMode zoneGrants isActive",
      });

    // A deleted admin, a disabled account, or a stale token must never pass.
    if (!admin) return errorRes(res, 401, "Unauthorized access.");
    if (Admin.isDisabled(admin)) {
      return errorRes(res, 401, "Account is disabled.");
    }
    if (payload.tokenVersion !== admin.tokenVersion) {
      return errorRes(res, 401, "Session expired. Please sign in again.");
    }

    const sessionResult = await resolveSession(payload, admin);
    if (!sessionResult.ok) {
      return errorRes(res, 401, "Session expired. Please sign in again.");
    }

    req.admin = admin;
    req.adminSession = sessionResult.session || null;
    req.role = admin.role || null;
    req.permissions = new Set(
      admin.isSuperAdmin === true
        ? ["*"]
        : Array.isArray(admin.role && admin.role.permissions) &&
          admin.role.isActive !== false
        ? admin.role.permissions.map((permission) => permission.key)
        : []
    );

    req.access = await buildAccess(admin, admin.role || null);
    req.assertZone = (nodeId, level) => assertZone(req, nodeId, level);

    // Per-admin budget (keyed by admin id with an IP fallback).
    return adminUserLimiter(req, res, next);
  } catch (err) {
    console.error("[requireAdminLogin]", err.message);
    return errorRes(res, 500, "Authorization error.");
  }
};

module.exports.requireSuperAdmin = (req, res, next) => {
  if (req.admin && req.admin.isSuperAdmin === true) return next();
  return errorRes(res, 403, "Super admin access required.");
};
// Make the intentional super-admin-only policy visible to the boot auditor.
module.exports.requireSuperAdmin.permissionKey = "SUPER_ADMIN_ONLY";

const requirePermission = (permissionKey) => (req, res, next) => {
  // Fail closed: a route that names no permission is not a permission grant.
  if (!permissionKey) return errorRes(res, 403, "Forbidden.");

  const admin = req.admin;
  if (!admin) return errorRes(res, 401, "Unauthorized access.");

  if (admin.isSuperAdmin === true) return next();

  const role = admin.role;
  if (!role || role.isActive === false) {
    return errorRes(res, 403, "No active role is assigned to this account.");
  }

  const granted =
    Array.isArray(role.permissions) &&
    role.permissions.some((permission) => permission.key === permissionKey);

  if (!granted) return errorRes(res, 403, "Forbidden.");

  return next();
};

// Usage: router.get("/x", requireAdmin("orders.view"), controller)
// Express flattens the returned middleware array.
//
// `permissionKey` is exposed on the function returned to the router so that
// validateRoutePermissions(app) can see the declared key and fail boot on a
// typo. Express flattens the array, so the key is also set on the inner
// permission middleware that ends up in the route's handler stack.
module.exports.requireAdmin = (permissionKey) => {
  const permission = requirePermission(permissionKey);
  permission.permissionKey = permissionKey;

  const middleware = [module.exports.requireAdminLogin, permission];
  middleware.permissionKey = permissionKey;
  return middleware;
};

module.exports.addUser = (req, res, next) => {
  const token = req.cookies.admin_token;
  const usertoken = req.cookies.user_token;

  jwt.verify(token, JWT_SECRET_ADMIN, (err, payload) => {
    if (!err && payload && !req.user) req.user = payload;
  });

  jwt.verify(usertoken, JWT_SECRET_USER, (err, payload) => {
    if (!err && payload && !req.user) req.user = payload;
    next();
  });
};

module.exports.requireUserLogin = (req, res, next) => {
  const token = req.cookies.user_token;
  jwt.verify(token, JWT_SECRET_USER, (err, payload) => {
    if (err) return errorRes(res, 401, "Unauthorized access.");
    const { _id } = payload;
    User.findById(_id)
      .select("-password -__v")
      .then((userData) => {
        if (!userData) return errorRes(res, 401, "Unauthorized access.");
        req.user = userData;
        next();
      })
      .catch((err) => errorRes(res, 500, "Authorization error."));
  });
};
