const mongoose = require("mongoose");
const Admin = mongoose.model("Admin");
const User = mongoose.model("User");
const jwt = require("jsonwebtoken");
const { errorRes } = require("../utility");
const JWT_SECRET_ADMIN = process.env.JWT_SECRET_ADMIN;
const JWT_SECRET_USER = process.env.JWT_SECRET_USER;

const getAdminToken = (req) => {
  if (req.cookies && req.cookies.admin_token) return req.cookies.admin_token;

  const authHeader = req.headers.authorization;
  if (authHeader && authHeader.startsWith("Bearer ")) {
    return authHeader.substring(7);
  }

  return null;
};

module.exports.requireAdminLogin = (req, res, next) => {
  const token = getAdminToken(req);

  if (!token) return errorRes(res, 401, "Unauthorized access.");

  jwt.verify(token, JWT_SECRET_ADMIN, (err, payload) => {
    if (err) return errorRes(res, 401, "Unauthorized access.");

    Admin.findById(payload._id)
      .select("-password -__v")
      .populate({
        path: "role",
        select: "name permissions requireTotp zoneAccessMode zoneGrants isActive",
      })
      .then((admin) => {
        // A deleted admin, a disabled account, or a stale token must never pass.
        if (!admin) return errorRes(res, 401, "Unauthorized access.");
        if (!admin.isActive) return errorRes(res, 401, "Account is disabled.");
        if (payload.tokenVersion !== admin.tokenVersion) {
          return errorRes(res, 401, "Session expired. Please sign in again.");
        }

        req.admin = admin;
        next();
      })
      .catch((err) => errorRes(res, 500, "Authorization error."));
  });
};

module.exports.requireSuperAdmin = (req, res, next) => {
  if (req.admin && req.admin.isSuperAdmin === true) return next();
  return errorRes(res, 403, "Super admin access required.");
};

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
    if (!req.user) req.user = payload;
  });

  jwt.verify(usertoken, JWT_SECRET_USER, (err, payload) => {
    if (!req.user) req.user = payload;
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
        req.user = userData;
        next();
      })
      .catch((err) => errorRes(res, 500, "Authorization error."));
  });
};
