const express = require("express");
const router = express.Router();
const auth_controller = require("../controllers/auth.controller");
const {
  requireAdminLogin,
  requireUserLogin,
} = require("../middlewares/requireLogin");
const passport = require("passport");
const googleUser_Controller = require("../utility/google");
const { authLimiter } = require("../middlewares/rateLimiter");

// --- Admin auth (both historical /admin and phase-plan /api/admin aliases) ---
router.post("/admin/signin", authLimiter, auth_controller.adminSignin_post);
router.post(
  "/api/admin/signin",
  authLimiter,
  auth_controller.adminSignin_post
);
router.post(
  "/api/admin/auth/totp/verify",
  authLimiter,
  auth_controller.adminTotpVerify_post
);

router.get("/admin/me", requireAdminLogin, auth_controller.getAdminMe);
router.get("/api/admin/me", requireAdminLogin, auth_controller.getAdminMe);

router.post(
  "/api/admin/me/totp/setup",
  requireAdminLogin,
  auth_controller.adminTotpSetup_post
);
router.post(
  "/api/admin/me/totp/verify",
  requireAdminLogin,
  auth_controller.adminTotpEnable_post
);
router.post(
  "/api/admin/me/totp/disable",
  requireAdminLogin,
  auth_controller.adminTotpDisable_post
);
router.post(
  "/api/admin/me/change-password",
  requireAdminLogin,
  auth_controller.adminChangePassword_post
);
router.post(
  "/api/admin/me/logout-all",
  requireAdminLogin,
  auth_controller.adminLogoutAll_post
);

router.post("/user/signup", auth_controller.userSignup_post);
router.post("/user/signin", auth_controller.userSignin_post);
router.post("/user/firebase-login", auth_controller.firebaseLogin_post);
router.get("/user/current", requireAdminLogin, auth_controller.getAdminData);
router.get("/user/getData", requireUserLogin, auth_controller.getUserData);
router.get("/user/constants", auth_controller.getConstantData);
router.post("/user/constants", requireAdminLogin,auth_controller.updateConstansts);

// Legacy logout cleaned up and specific endpoints added
router.get("/logout", auth_controller.logoutAll_get); // clears user_token, admin_token, and legacy token
router.get("/user/logout", auth_controller.userLogout_get);
router.get("/admin/logout", auth_controller.adminLogout_get);

router.get("/admin/dashboard",requireAdminLogin,auth_controller.dashboardData);
router.get("/admin/constant",requireUserLogin,auth_controller.getConstantData);
router.get(
  "/auth/google/callback",
  passport.authenticate("google", {
    session: false,
    scope: ["profile", "email"],
  }),
  async (req, res) => {
    try {
      const result = await googleUser_Controller(req.user);
      res.cookie("token", result.token, {
        httpOnly: true,
        secure: true,
        sameSite: "none",
      });
      res.redirect(process.env.CLIENT_URL);
    } catch (error) {
      console.log(error);
    }
  }
);

/* router.get(
  "/facebook/callback",
  passport.authenticate("facebook", {
    failureRedirect: "/login/failed",
  }),
  function (req, res) {
    const token = req.user; // Assuming req.user contains the JWT token
    res.cookie("token", token, {
      httpOnly: true,
      // secure: true,
    });
    res.redirect(process.env.CLIENT_URL); // Redirect to the desired page after successful login
  }
);
 */
router.get(
  "/auth/google",
  passport.authenticate("google", {
    session: false,
    scope: ["profile", "email"],
  })
);

/* router.get(
  "/facebook",
  passport.authenticate("facebook", {
    scope: ["email"],
  })
); */

module.exports = router;
