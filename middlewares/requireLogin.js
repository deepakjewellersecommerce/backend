const mongoose = require("mongoose");
const Admin = mongoose.model("Admin");
const User = mongoose.model("User");
const jwt = require("jsonwebtoken");
const { errorRes } = require("../utility");
const JWT_SECRET_ADMIN = process.env.JWT_SECRET_ADMIN;
const JWT_SECRET_USER = process.env.JWT_SECRET_USER;

module.exports.requireAdminLogin = (req, res, next) => {
  const authHeader = req.headers.authorization;
  let token = authHeader?.startsWith("Bearer ") ? authHeader.substring(7) : undefined;

  // CSRF: the cookie is SameSite=None, so another site can send it. Reads only.
  if (!token && ["GET", "HEAD"].includes(req.method)) token = req.cookies.admin_token;

  if (!token) return errorRes(res, 401, "Unauthorized access.");

  jwt.verify(token, JWT_SECRET_ADMIN, (err, payload) => {
    if (err) return errorRes(res, 401, "Unauthorized access.");
    const { _id } = payload;
    Admin.findById(_id)
      .select("-password -__v")
      .then((admindata) => {
        if (!admindata) return errorRes(res, 401, "Unauthorized access.");
        req.admin = admindata;
        next();
      })
      .catch((err) => errorRes(res, 500, "Authorization error."));
  });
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
        if (!userData) return errorRes(res, 401, "Unauthorized access.");
        req.user = userData;
        next();
      })
      .catch((err) => errorRes(res, 500, "Authorization error."));
  });
};
