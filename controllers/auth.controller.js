const mongoose = require("mongoose");
const Admin = mongoose.model("Admin");
const User = mongoose.model("User");
const User_Cart = mongoose.model("User_Cart");
const jwt = require("jsonwebtoken");
const bcrypt = require("bcrypt");
const {
  errorRes,
  internalServerError,
  successRes,
} = require("../utility/index");
const catchAsync = require("../utility/catch-async");
const { User_Order } = require("../models/order.model");
const { Product } = require("../models/product.model");
const ProductCategory = require("../models/product_category.model");
const Category = require("../models/category.model");
const Subcategory = require("../models/subcategory.model");
const Constant = require("../models/constant.model");
const JWT_SECRET_ADMIN = process.env.JWT_SECRET_ADMIN;
const JWT_SECRET_USER = process.env.JWT_SECRET_USER;
const { ensureFirebaseAdmin } = require("../services/firebase-admin");
const { getSetting } = require("../models/system-setting.model");
const { recordAudit } = require("../services/audit-log.service");
const {
  encryptSecret,
  decryptSecret,
  generateSecret,
  keyUri,
  qrDataUrl,
  verifyTotp,
  generateRecoveryCodes,
  matchRecoveryCode,
} = require("../services/totp.service");
const {
  createAdminSession,
  revokeAllSessions,
} = require("../services/admin-session.service");

const MFA_TOKEN_TTL = "5m";
const TOTP_MAX_ATTEMPTS = 5;
const TOTP_LOCK_MS = 15 * 60 * 1000;

function setAdminCookie(res, token, absoluteHours) {
  res.cookie("admin_token", token, {
    sameSite: "none",
    httpOnly: true,
    secure: true,
    maxAge: absoluteHours * 60 * 60 * 1000,
  });
}

async function issueAdminSession(admin, req, res, mfaAt = null) {
  const absoluteHours =
    Number(await getSetting("session.absoluteHours", 12)) || 12;

  const session = await createAdminSession({
    admin,
    req,
    absoluteHours,
    mfaAt,
  });

  const token = jwt.sign(
    {
      _id: admin._id,
      sid: session.sid,
      tokenVersion: admin.tokenVersion,
      purpose: "admin",
    },
    JWT_SECRET_ADMIN,
    { expiresIn: `${absoluteHours}h` }
  );

  setAdminCookie(res, token, absoluteHours);
  return token;
}

async function consumeTotpOrRecovery(admin, code) {
  const state = admin.totp || {};

  if (!state.enabled || !state.secretEnc) {
    return { ok: false, reason: "not_enabled" };
  }

  let secret;
  try {
    secret = decryptSecret(state.secretEnc);
  } catch (err) {
    return { ok: false, reason: "secret_error" };
  }

  const result = verifyTotp(secret, code);
  if (result.valid) {
    if (result.step <= (state.lastUsedStep || 0)) {
      return { ok: false, reason: "replay" };
    }
    await Admin.updateOne(
      { _id: admin._id },
      {
        $set: {
          "totp.lastUsedStep": result.step,
          "totp.failedAttempts": 0,
          "totp.lockedUntil": null,
        },
      }
    );
    return { ok: true, method: "totp", step: result.step };
  }

  const hashes = Array.isArray(state.recoveryCodesHash)
    ? state.recoveryCodesHash
    : [];
  const index = await matchRecoveryCode(code, hashes);
  if (index >= 0) {
    const remaining = hashes.slice();
    remaining.splice(index, 1);
    await Admin.updateOne(
      { _id: admin._id },
      {
        $set: {
          "totp.recoveryCodesHash": remaining,
          "totp.failedAttempts": 0,
          "totp.lockedUntil": null,
        },
      }
    );
    return { ok: true, method: "recovery" };
  }

  return { ok: false, reason: "invalid" };
}

async function registerTotpFailure(admin) {
  const attempts = Number(admin.totp && admin.totp.failedAttempts ? admin.totp.failedAttempts : 0) + 1;
  const update = { "totp.failedAttempts": attempts };
  if (attempts >= TOTP_MAX_ATTEMPTS) {
    update["totp.lockedUntil"] = new Date(Date.now() + TOTP_LOCK_MS);
  }
  await Admin.updateOne({ _id: admin._id }, { $set: update });
  return { attempts, locked: attempts >= TOTP_MAX_ATTEMPTS };
}

function validateMfaToken(token) {
  if (!token) return null;
  try {
    const payload = jwt.verify(token, JWT_SECRET_ADMIN);
    if (payload.purpose !== "mfa") return null;
    return payload;
  } catch (err) {
    return null;
  }
}

module.exports.adminSignin_post = catchAsync(async (req, res) => {
  const { email, password } = req.body || {};

  if (!email || !password) {
    return errorRes(res, 400, "All fields are required.");
  }

  const savedAdmin = await Admin.findOne({ email }).populate({
    path: "role",
    select: "name permissions requireTotp zoneAccessMode zoneGrants isActive",
  });

  if (!savedAdmin) return errorRes(res, 400, "Invalid login credentials.");
  if (Admin.isDisabled(savedAdmin)) {
    return errorRes(res, 403, "Account is disabled.");
  }

  const doMatch = await bcrypt.compare(password, savedAdmin.password);
  if (!doMatch) return errorRes(res, 400, "Invalid login credentials.");

  const roleRequiresTotp =
    savedAdmin.role &&
    savedAdmin.role.isActive !== false &&
    savedAdmin.role.requireTotp === true;
  const totpRequired =
    roleRequiresTotp || Boolean(savedAdmin.totp && savedAdmin.totp.enabled);

  if (totpRequired) {
    const mfaToken = jwt.sign(
      {
        _id: savedAdmin._id,
        tokenVersion: savedAdmin.tokenVersion,
        purpose: "mfa",
      },
      JWT_SECRET_ADMIN,
      { expiresIn: MFA_TOKEN_TTL }
    );

    return successRes(res, {
      mfaRequired: true,
      mfaToken,
      enrollmentRequired: !Boolean(savedAdmin.totp && savedAdmin.totp.enabled),
      message: "Enter your authenticator code to finish signing in.",
    });
  }

  const token = await issueAdminSession(savedAdmin, req, res);

  await Admin.updateOne(
    { _id: savedAdmin._id },
    { $set: { lastLoginAt: new Date() } }
  ).catch((err) =>
    console.error("[admin signin] lastLoginAt update failed:", err.message)
  );

  await recordAudit({
    action: "AUTH_LOGIN",
    actor: savedAdmin._id,
    actorEmail: savedAdmin.email,
    targetType: "Admin",
    targetId: savedAdmin._id,
    ip: req.ip,
    userAgent: req.headers["user-agent"],
  });

  return successRes(res, {
    admin: {
      _id: savedAdmin._id,
      name: savedAdmin.name,
      email: savedAdmin.email,
      token,
    },
    message: "Signin success.",
  });
});

module.exports.adminTotpVerify_post = catchAsync(async (req, res) => {
  const { mfaToken, code } = req.body || {};

  if (!mfaToken || !code) {
    return errorRes(res, 400, "An MFA token and code are required.");
  }

  const payload = validateMfaToken(mfaToken);
  if (!payload) return errorRes(res, 401, "Invalid or expired MFA token.");

  const admin = await Admin.findById(payload._id).populate({
    path: "role",
    select: "name permissions requireTotp zoneAccessMode zoneGrants isActive",
  });

  if (!admin) return errorRes(res, 401, "Unauthorized access.");
  if (Admin.isDisabled(admin)) return errorRes(res, 401, "Account is disabled.");
  if (payload.tokenVersion !== admin.tokenVersion) {
    return errorRes(res, 401, "Session expired. Please sign in again.");
  }

  if (
    admin.totp &&
    admin.totp.lockedUntil &&
    new Date(admin.totp.lockedUntil).getTime() > Date.now()
  ) {
    return errorRes(
      res,
      429,
      "Too many failed authenticator attempts. Try again in 15 minutes."
    );
  }

  const result = await consumeTotpOrRecovery(admin, code);
  if (!result.ok) {
    const outcome = await registerTotpFailure(admin);
    if (outcome.locked) {
      return errorRes(
        res,
        429,
        "Too many failed authenticator attempts. Try again in 15 minutes."
      );
    }
    return errorRes(res, 401, "Invalid authenticator or recovery code.");
  }

  const token = await issueAdminSession(admin, req, res, new Date());

  await Admin.updateOne(
    { _id: admin._id },
    { $set: { lastLoginAt: new Date() } }
  ).catch((err) =>
    console.error("[admin totp verify] lastLoginAt update failed:", err.message)
  );

  await recordAudit({
    action: "AUTH_LOGIN",
    actor: admin._id,
    actorEmail: admin.email,
    targetType: "Admin",
    targetId: admin._id,
    ip: req.ip,
    userAgent: req.headers["user-agent"],
    metadata: { method: result.method },
  });

  return successRes(res, {
    admin: {
      _id: admin._id,
      name: admin.name,
      email: admin.email,
      token,
    },
    message: "Signin success.",
  });
});

module.exports.adminTotpSetup_post = catchAsync(async (req, res) => {
  const admin = await Admin.findById(req.admin._id);
  if (!admin) return errorRes(res, 401, "Unauthorized access.");

  const secret = generateSecret();
  const uri = keyUri(secret, admin.email);
  const qr = await qrDataUrl(uri);

  await Admin.updateOne(
    { _id: admin._id },
    {
      $set: {
        "totp.secretEnc": encryptSecret(secret),
        "totp.enabled": false,
        "totp.confirmedAt": null,
        "totp.lastUsedStep": 0,
        "totp.failedAttempts": 0,
        "totp.lockedUntil": null,
      },
    }
  );

  return successRes(res, {
    issuer: "DJ Admin",
    account: admin.email,
    secret,
    otpauthUri: uri,
    qrDataUrl: qr,
  });
});

module.exports.adminTotpEnable_post = catchAsync(async (req, res) => {
  const { code } = req.body || {};
  if (!code) return errorRes(res, 400, "An authenticator code is required.");

  const admin = await Admin.findById(req.admin._id);
  if (!admin) return errorRes(res, 401, "Unauthorized access.");

  if (!admin.totp || !admin.totp.secretEnc) {
    return errorRes(res, 400, "Start TOTP setup before verifying a code.");
  }

  let secret;
  try {
    secret = decryptSecret(admin.totp.secretEnc);
  } catch (err) {
    return errorRes(res, 500, "Stored TOTP secret could not be read.");
  }

  const result = verifyTotp(secret, code);
  if (!result.valid) {
    return errorRes(res, 401, "Invalid authenticator code.");
  }

  const { codes, hashes } = await generateRecoveryCodes(10);

  await Admin.updateOne(
    { _id: admin._id },
    {
      $set: {
        "totp.enabled": true,
        "totp.confirmedAt": new Date(),
        "totp.recoveryCodesHash": hashes,
        // Setup confirmation does not consume a login step; replay protection
        // starts with the first completed signin.
        "totp.lastUsedStep": 0,
        "totp.failedAttempts": 0,
        "totp.lockedUntil": null,
      },
    }
  );

  await recordAudit({
    action: "MFA_ENABLE",
    actor: admin._id,
    actorEmail: admin.email,
    targetType: "Admin",
    targetId: admin._id,
    ip: req.ip,
    userAgent: req.headers["user-agent"],
  });

  return successRes(res, {
    enabled: true,
    recoveryCodes: codes,
    message: "Two-factor authentication enabled. Store these recovery codes.",
  });
});

module.exports.adminTotpDisable_post = catchAsync(async (req, res) => {
  const { code } = req.body || {};

  const role = req.admin.role;
  if (role && role.isActive !== false && role.requireTotp) {
    return errorRes(res, 409, "Your role requires two-factor authentication.");
  }

  const admin = await Admin.findById(req.admin._id);
  if (!admin) return errorRes(res, 401, "Unauthorized access.");

  if (!admin.totp || !admin.totp.enabled) {
    return successRes(res, { enabled: false, message: "TOTP is already disabled." });
  }

  if (!code) {
    return errorRes(res, 400, "A current authenticator or recovery code is required.");
  }

  const result = await consumeTotpOrRecovery(admin, code);
  if (!result.ok) {
    await registerTotpFailure(admin);
    return errorRes(res, 401, "Invalid authenticator or recovery code.");
  }

  await Admin.updateOne(
    { _id: admin._id },
    {
      $set: {
        "totp.enabled": false,
        "totp.secretEnc": null,
        "totp.recoveryCodesHash": [],
        "totp.confirmedAt": null,
        "totp.lastUsedStep": 0,
        "totp.failedAttempts": 0,
        "totp.lockedUntil": null,
      },
    }
  );

  await recordAudit({
    action: "MFA_DISABLE",
    actor: admin._id,
    actorEmail: admin.email,
    targetType: "Admin",
    targetId: admin._id,
    ip: req.ip,
    userAgent: req.headers["user-agent"],
  });

  return successRes(res, { enabled: false, message: "TOTP disabled." });
});

module.exports.adminChangePassword_post = catchAsync(async (req, res) => {
  const currentPassword =
    (req.body && (req.body.currentPassword || req.body.oldPassword)) || "";
  const newPassword = (req.body && req.body.newPassword) || "";

  if (!currentPassword || !newPassword) {
    return errorRes(res, 400, "Current and new passwords are required.");
  }
  if (String(newPassword).length < 8) {
    return errorRes(res, 400, "The new password must be at least 8 characters.");
  }

  const admin = await Admin.findById(req.admin._id);
  if (!admin) return errorRes(res, 401, "Unauthorized access.");

  const matches = await bcrypt.compare(currentPassword, admin.password);
  if (!matches) return errorRes(res, 400, "Current password is incorrect.");

  const hashed = await bcrypt.hash(newPassword, 10);
  await Admin.updateOne(
    { _id: admin._id },
    {
      $set: { password: hashed, mustChangePassword: false },
      $inc: { tokenVersion: 1 },
    }
  );
  await revokeAllSessions(admin._id);

  await recordAudit({
    action: "ADMIN_PASSWORD_RESET",
    actor: admin._id,
    actorEmail: admin.email,
    targetType: "Admin",
    targetId: admin._id,
    ip: req.ip,
    userAgent: req.headers["user-agent"],
  });

  res.clearCookie("admin_token", { sameSite: "none", secure: true });
  return successRes(res, {
    message: "Password changed. Please sign in again.",
  });
});

module.exports.adminLogoutAll_post = catchAsync(async (req, res) => {
  const admin = await Admin.findById(req.admin._id);
  if (!admin) return errorRes(res, 401, "Unauthorized access.");

  await Admin.updateOne(
    { _id: admin._id },
    { $inc: { tokenVersion: 1 } }
  );
  await revokeAllSessions(admin._id);

  await recordAudit({
    action: "AUTH_LOGOUT",
    actor: admin._id,
    actorEmail: admin.email,
    targetType: "Admin",
    targetId: admin._id,
    ip: req.ip,
    userAgent: req.headers["user-agent"],
    metadata: { scope: "all" },
  });

  res.clearCookie("admin_token", { sameSite: "none", secure: true });
  return successRes(res, { message: "All sessions have been logged out." });
});

module.exports.userSignup_post = catchAsync(async (req, res) => {
  const { name, email, password, phoneNumber } = req.body;

  if (!name || !email || !password || !phoneNumber) {
    return errorRes(res, 400, "All fields are required.");
  }

  const savedAdmin = await Admin.findOne({ email });
  if (savedAdmin) {
    return errorRes(res, 400, "Use a different email for the user account.");
  }

  // Check if the phone number is associated with a different account
  const savedNumber = await User.findOne({ phoneNumber });
  if (savedNumber) {
    return errorRes(
      res,
      400,
      "Given phone number is associated with a different account."
    );
  }

  // Check if the email is already used by a user
  const existingUser = await User.findOne({ email });
  if (existingUser) {
    return errorRes(res, 400, "User already registered with the given email.");
  }

  // Hash the password
  const hashedPass = await bcrypt.hash(password, 10);

  // Create a new user
  const user = new User({
    name,
    email,
    phoneNumber,
    password: hashedPass,
  });

  const savedUser = await user.save();

  // Create a new cart for the user
  const newCart = new User_Cart({
    userId: savedUser._id,
    products: [],
  });
  const cart = await newCart.save();

  // Update user's cart reference
  savedUser.cart = cart._id;
  await savedUser.save();

  const { _id, displayImage, accountType, shippingAddress } = savedUser;

  // Generate a JWT token
  const token = jwt.sign({ _id, role: "user" }, JWT_SECRET_USER);

  return successRes(res, {
    user: {
      _id,
      name,
      displayImage,
      email,
      phoneNumber,
      cart: cart._id,
      accountType,
      shippingAddress,
      token,
    },
    message: "User added successfully.",
  });
});

module.exports.userSignin_post = async (req, res) => {
  const { email, password } = req.body;
  if (!email || !password)
    return errorRes(res, 400, "All fields are required.");
  User.findOne({
    email,
  })
    .then((savedUser) => {
      if (!savedUser) return errorRes(res, 400, "Invalid login credentials.");
      bcrypt
        .compare(password, savedUser.password)
        .then((doMatch) => {
          if (!doMatch) return errorRes(res, 400, "Invalid login credentials.");
          else if (savedUser.isBlocked)
            return errorRes(res, 400, "User blocked by admin.");

          const {
            _id,
            name,
            contactNumber,
            displayImage,
            cart,
            shippingAddress,
            email,
            phoneNumber,
            accountType,
            coupon_applied,
            isBlocked,
          } = savedUser;
          const token = jwt.sign({ _id, role: "user" }, JWT_SECRET_USER);
          res.cookie("user_token", token, {
            httpOnly: true,
            maxAge: 1000 * 60 * 60 * 24,
          });
          return successRes(res, {
            user: {
              _id,
              name,
              displayImage,
              email,
              contactNumber,
              accountType,
              phoneNumber,
              isBlocked,
              cart,
              coupon_applied,
              shippingAddress,
              token,
            },
            message: "Signin success.",
          });
        })
        .catch((err) => internalServerError(res, err));
    })
    .catch((err) => internalServerError(res, err));
};

// Verify Firebase ID token (from frontend phone OTP auth) and issue app JWT cookie
module.exports.firebaseLogin_post = catchAsync(async (req, res) => {
  const { idToken, displayName, email, phoneNumber, photoURL } = req.body || {};
  if (!idToken) return errorRes(res, 400, "Missing Firebase ID token.");

  const admin = ensureFirebaseAdmin();
  if (!admin || !admin.apps?.length) {
    return errorRes(
      res,
      500,
      "Auth service unavailable. Contact support (Firebase not configured)."
    );
  }

  let decoded;
  try {
    decoded = await admin.auth().verifyIdToken(idToken);
  } catch (e) {
    return errorRes(res, 401, "Invalid or expired Firebase ID token.");
  }

  const { uid, phone_number: firebasePhone, email: firebaseEmail, name } = decoded;

  // Find or create our local user
  let user = await User.findOne({ firebaseUid: uid });

  if (!user) {
    // Try to match by email or phone if present
    const query = [];
    if (firebaseEmail || email) query.push({ email: firebaseEmail || email });
    if (firebasePhone || phoneNumber) query.push({ phoneNumber: (firebasePhone || phoneNumber || '').replace(/[^0-9]/g, '') });

    if (query.length) {
      user = await User.findOne({ $or: query });
    }

    if (user) {
      user.firebaseUid = uid;
      if (!user.phoneNumber && (firebasePhone || phoneNumber)) {
        user.phoneNumber = String(firebasePhone || phoneNumber).replace(/[^0-9]/g, '');
      }
      if (!user.name && (displayName || name)) user.name = displayName || name;
      if (!user.email && (firebaseEmail || email)) user.email = (firebaseEmail || email).toLowerCase();
      if (!user.profileImageUrl && photoURL) user.profileImageUrl = photoURL;
      await user.save();
    } else {
      // Create new user with minimal fields
      user = new User({
        name: displayName || name || "",
        email: (firebaseEmail || email || `user_${uid}@placeholder.local`).toLowerCase(),
        phoneNumber: String(firebasePhone || phoneNumber || "").replace(/[^0-9]/g, ''),
        firebaseUid: uid,
      });

      // Ensure a cart exists
      const newCart = new User_Cart({ userId: user._id, products: [] });
      const cart = await newCart.save();
      user.cart = cart._id;
      await user.save();
    }
  }

  if (user.isBlocked) return errorRes(res, 403, "User blocked by admin.");

  const token = jwt.sign({ _id: user._id, role: "user" }, JWT_SECRET_USER);
  res.cookie("user_token", token, {
    httpOnly: true,
    maxAge: 1000 * 60 * 60 * 24,
  });

  const {
    _id,
    name: uName,
    displayImage,
    cart,
    shippingAddress,
    email: uEmail,
    phoneNumber: uPhone,
    accountType,
    coupon_applied,
    isBlocked,
  } = user;

  return successRes(res, {
    user: {
      _id,
      name: uName,
      displayImage,
      email: uEmail,
      contactNumber: uPhone,
      accountType,
      phoneNumber: uPhone,
      isBlocked,
      cart,
      coupon_applied,
      shippingAddress,
      token,
    },
    message: "Signin success.",
  });
});

module.exports.dashboardData = catchAsync(async (req, res) => {
  const { startDate, endDate } = req.query;

  // Helper function to format currency
  const formatCurrency = (amount) => {
    return new Intl.NumberFormat('en-IN', {
      style: 'currency',
      currency: 'INR',
      minimumFractionDigits: 0,
    }).format(amount || 0);
  };

  // Build date filter if startDate/endDate are provided
  const dateFilter = {};
  if (startDate || endDate) {
    dateFilter.createdAt = {};
    if (startDate) dateFilter.createdAt.$gte = new Date(startDate);
    if (endDate) {
      const end = new Date(endDate);
      end.setHours(23, 59, 59, 999);
      dateFilter.createdAt.$lte = end;
    }
  }

  // Get date ranges for default revenue labels (today / this month)
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const tomorrow = new Date(today);
  tomorrow.setDate(tomorrow.getDate() + 1);

  const firstDayOfMonth = new Date(today.getFullYear(), today.getMonth(), 1);
  const firstDayOfNextMonth = new Date(today.getFullYear(), today.getMonth() + 1, 1);

  // Order Metrics — filtered by date range when provided
  const orderDateFilter = { ...dateFilter };
  const TotalOrders = await User_Order.countDocuments(orderDateFilter);
  const CompleteOrders = await User_Order.countDocuments({
    ...orderDateFilter,
    order_status: "DELIVERED",
  });
  const PendingOrders = await User_Order.countDocuments({
    ...orderDateFilter,
    order_status: { $nin: ["DELIVERED", "CANCELLED_BY_ADMIN", "CANCELLED_BY_CUSTOMER", "RETURNED", "REFUNDED"] },
  });
  const CanceledOrders = await User_Order.countDocuments({
    ...orderDateFilter,
    order_status: { $in: ["CANCELLED_BY_ADMIN", "CANCELLED_BY_CUSTOMER"] },
  });

  const orderMetrics = [
    { title: "Total Orders", value: TotalOrders.toString() },
    { title: "Complete Orders", value: CompleteOrders.toString() },
    { title: "Pending Orders", value: PendingOrders.toString() },
    { title: "Canceled Orders", value: CanceledOrders.toString() },
  ];

  // Revenue Metrics — always scoped to dateFilter
  const revenueMatch = {
    ...dateFilter,
    payment_status: "COMPLETE",
    order_status: { $nin: ["CANCELLED_BY_ADMIN", "CANCELLED_BY_CUSTOMER"] }
  };

  const [revenueAgg] = await User_Order.aggregate([
    { $match: revenueMatch },
    { $group: { _id: null, total: { $sum: "$grandTotal" }, count: { $sum: 1 } } }
  ]);

  const periodTotal = revenueAgg?.total || 0;
  const periodCount = revenueAgg?.count || 0;
  const periodAvg = periodCount > 0 ? periodTotal / periodCount : 0;

  const revenueMetrics = [
    { title: "Revenue", value: formatCurrency(periodTotal) },
    { title: "Orders (Revenue)", value: periodCount.toString() },
    { title: "Total Revenue", value: formatCurrency(periodTotal) },
    { title: "Avg Order Value", value: formatCurrency(periodAvg) },
  ];

  // Product Metrics (not date-dependent — always show current state)
  const TotalProducts = await Product.countDocuments();
  const ActiveProducts = await Product.countDocuments({ isActive: true });
  const OutOfStockProducts = await Product.countDocuments({
    $expr: { $lte: ["$availableStock", 0] }
  });
  const FeaturedProducts = await Product.countDocuments({ isFeatured: true });

  const productMetrics = [
    { title: "Total Products", value: TotalProducts.toString() },
    { title: "Active Products", value: ActiveProducts.toString() },
    { title: "Out of Stock", value: OutOfStockProducts.toString() },
    { title: "Featured Products", value: FeaturedProducts.toString() },
  ];

  // Customer & Catalog Metrics — scoped to date filter when provided
  const TotalUsers = await User.countDocuments({});
  const NewUsers = await User.countDocuments(
    startDate || endDate
      ? dateFilter
      : { createdAt: { $gte: firstDayOfMonth, $lt: firstDayOfNextMonth } }
  );

  // Use the new Category model from category hierarchy system
  const TotalCategories = await Category.countDocuments({});

  // Get subcategory count
  const TotalSubcategories = await Subcategory.countDocuments({});

  const customerMetrics = [
    { title: "Total Customers", value: TotalUsers.toString() },
    { title: "New Users", value: NewUsers.toString() },
    { title: "Total Categories", value: TotalCategories.toString() },
    { title: "Total Subcategories", value: TotalSubcategories.toString() },
  ];

  return successRes(res, {
    orderMetrics,
    revenueMetrics,
    productMetrics,
    customerMetrics,
  });
});
module.exports.updateConstansts = catchAsync(async (req, res) => {
  const { constants } = req.body;
  if (!constants) return errorRes(res, 400, "No constants provided.");
   
  Array.from(constants).forEach(async (constant) => {
    const { name, value } = constant;
    await Constant.findOneAndUpdate(
      { name },
      { value },
      { new: true, upsert: true }
    );
  });

  return successRes(res, {
    message: "Constants updated successfully.",
  });
});

module.exports.getConstantData = catchAsync(async (req, res) => {
  const constants = await Constant.find({});

  return successRes(res, {
    constants,
  });
});

// Sanitized current-admin profile with effective permissions.
// `req.admin` is populated (including `role`) by requireAdminLogin.
module.exports.getAdminMe = (req, res) => {
  const admin = req.admin;
  if (!admin) return errorRes(res, 401, "Unauthorized access.");

  const isSuperAdmin = admin.isSuperAdmin === true;
  const role = admin.role;
  const roleActive = Boolean(role) && role.isActive !== false;

  const permissions = isSuperAdmin
    ? [{ key: "*", scope: "ALL" }]
    : roleActive
    ? (role.permissions || []).map(({ key, scope }) => ({
        key,
        scope: scope || undefined,
      }))
    : [];

  return successRes(res, {
    admin: {
      _id: admin._id,
      name: admin.name,
      email: admin.email,
      isActive: admin.isActive,
      lastLoginAt: admin.lastLoginAt || null,
      totpEnabled: Boolean(admin.totp && admin.totp.enabled),
      createdAt: admin.createdAt,
    },
    isSuperAdmin,
    role: role
      ? {
          _id: role._id,
          name: role.name,
          requireTotp: Boolean(role.requireTotp),
          zoneAccessMode: role.zoneAccessMode,
          isActive: role.isActive !== false,
        }
      : null,
    permissions,
  });
};

exports.getAdminData = (req, res) => {
  const userData = {
    id: req.admin.id,
    name: req.admin.name,
    email: req.admin.email,
    createdAt: req.admin.createdAt,
  };

  res.status(200).json({
    status: "success",
    userData,
  });
};

exports.getUserData = (req, res) => {
  const userData = {
    id: req.user.id,
    name: req.user.name,
    email: req.user.email,
    createdAt: req.user.createdAt,
  };

  res.status(200).json({
    status: "success",
    userData,
  });
};

// Logout endpoints
module.exports.userLogout_get = (req, res) => {
  try {
    // Clear user cookie used by app auth
    res.clearCookie("user_token");
    // Also clear legacy Google cookie if present
    res.clearCookie("token", { sameSite: "none", secure: true });
    return successRes(res, { message: "User logged out successfully." });
  } catch (e) {
    return errorRes(res, 500, "Failed to logout user.");
  }
};

module.exports.adminLogout_get = (req, res) => {
  try {
    // Clear admin cookie with matching attributes
    res.clearCookie("admin_token", { sameSite: "none", secure: true });
    return successRes(res, { message: "Admin logged out successfully." });
  } catch (e) {
    return errorRes(res, 500, "Failed to logout admin.");
  }
};

module.exports.logoutAll_get = (req, res) => {
  try {
    res.clearCookie("user_token");
    res.clearCookie("admin_token", { sameSite: "none", secure: true });
    res.clearCookie("token", { sameSite: "none", secure: true });
    return successRes(res, { message: "Logged out." });
  } catch (e) {
    return errorRes(res, 500, "Failed to logout.");
  }
};
