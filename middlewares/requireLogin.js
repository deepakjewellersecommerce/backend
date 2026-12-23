const mongoose = require("mongoose");
const Admin = mongoose.model("Admin");
const User = mongoose.model("User");
const jwt = require("jsonwebtoken");
const { errorRes } = require("../utility");
const JWT_SECRET_ADMIN = process.env.JWT_SECRET_ADMIN;
const JWT_SECRET_USER = process.env.JWT_SECRET_USER;

module.exports.requireAdminLogin = (req, res, next) => {
  let token = req.cookies.admin_token;

  // Also check Authorization header if cookie not present
  if (!token && req.headers.authorization) {
    const authHeader = req.headers.authorization;
    if (authHeader.startsWith('Bearer ')) {
      token = authHeader.substring(7);
    }
  }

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
  console.log(token);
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
