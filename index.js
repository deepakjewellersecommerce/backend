require("dotenv").config();
if (process.env.NODE_ENV !== "production" && process.env.NODE_ENV !== "test") {
  // Start daily silver price cron job locally only
  require("./utility/silver-price-cron");
  
  // MCX price fetch job - only schedule locally
  const { scheduleMCXPriceFetch } = require("./jobs/fetch-mcx-prices");
  scheduleMCXPriceFetch();
}
const express = require("express");
const cookieParser = require("cookie-parser");
const cors = require("cors");
const mongoose = require("mongoose");
const helmet = require("helmet");

// Security and performance middleware
const { apiLimiter, speedLimiter } = require("./middlewares/rateLimiter");
const { sanitizeInput } = require("./middlewares/validation");
const cacheService = require("./services/cache.service");

require("./models/admin.model");
require("./models/cart.model");
require("./models/user.model");
require("./models/notification.model");
require("./models/blog.model");
require("./models/coupon.model");
require("./models/product_category.model");
require("./models/product_color.model");
require("./models/product.model");
require("./models/order.model");
require("./models/FAQ.model");
require("./models/banner.model");
require("./models/site_trending_product.model");
require("./models/brand-model").default;

// Import new models
require("./models/silver-price.model");
require("./models/guest-order.model");
require("./models/loyalty-program.model");
require("./models/user-loyalty.model");
require("./models/inventory.model");

// Phase 2 warehouse core (tree, balances, movement ledger)
require("./models/inventory-node.model");
require("./models/stock-balance.model");
require("./models/stock-movement.model");
require("./models/hardware-device.model");
require("./models/weight-capture.model");
require("./models/device-test-run.model");

// Phase 0 foundations (settings, audit trail, roles)
require("./models/role.model");
require("./models/system-setting.model");
require("./models/audit-log.model");
require("./models/kyc-document.model");
require("./models/retention-policy.model");
require("./models/kyc-access-log.model");

// Phase 1 foundations (sessions, warehouse nodes for zone grants)
require("./models/admin-session.model");
require("./models/inventory-node.model");

// Phase 4 models (hot-swap policy & event audit)
require("./models/hot-swap-policy.model");
require("./models/hot-swap-event.model");

// Phase 5 — approvals, gate passes, lifecycle
require("./models/otp-challenge.model");
require("./models/approval-request.model");
require("./models/gate-pass-policy.model");
require("./models/gate-pass.model");
require("./models/gate-pass-escalation.model");
require("./models/document-sequence.model");
require("./models/lifecycle-config.model");
require("./models/lifecycle-event.model");
require("./models/pouch-weighment.model");
require("./models/audit-cycle.model");
require("./models/box-audit.model");

// Phase 7 — GST invoices, templates and provider submissions
require("./models/tax-invoice.model");
require("./models/invoice-template.model");
require("./models/einvoice-submission.model");

// Import multi-metal pricing models
require("./models/metal-price.model");
require("./models/metal-group.model");
require("./models/material.model");
require("./models/gender.model");
require("./models/item.model");
require("./models/category.model");
require("./models/subcategory.model");
require("./models/price-component.model");
require("./models/subcategory-pricing.model");
require("./models/product-sequence.model");

const auth_routes = require("./routes/auth.routes");
const product_category_routes = require("./routes/product_category.routes");
const product_color_routes = require("./routes/product_color.routes");
const product_routes = require("./routes/product.routes");
const productrating_routes = require("./routes/product-rating.routes");
const user_routes = require("./routes/user.routes");
const user_cart_routes = require("./routes/cart.routes");
const brand_routes = require("./routes/brand.route");
const blog_routes = require("./routes/blog.routes");
const coupon_routes = require("./routes/coupon.routes");
const faq_routes = require("./routes/FAQ.routes");
const user_order_routes = require("./routes/order.routes");
const banner_routes = require("./routes/banner.routes");
const site_trending_product_routes = require("./routes/site_trending_product.routes");
const product_varient_routes = require("./routes/product_varient.routes");
const tnc_routes = require("./routes/tnc.routes");
const notification_routes = require("./routes/notification.routes");

// Import new routes
const pricing_routes = require("./routes/pricing.routes");
const guest_checkout_routes = require("./routes/guest-checkout.routes");
const loyalty_routes = require("./routes/loyalty.routes");
const bulk_upload_routes = require("./routes/bulk-upload.routes");
const stripe_payment_routes = require("./routes/stripe-payment.routes");
const inventory_routes = require("./routes/inventory.routes");
const warehouse_routes = require("./routes/warehouse.routes");

// Import multi-metal pricing routes
const metal_price_routes = require("./routes/metal-price.routes");
const price_component_routes = require("./routes/price-component.routes");
const category_hierarchy_routes = require("./routes/category-hierarchy.routes");
const subcategory_v2_routes = require("./routes/subcategory-v2.routes");
const product_pricing_routes = require("./routes/product-pricing.routes");
const dashboard_analytics_routes = require("./routes/dashboard-analytics.routes");
const rfid_tag_routes = require("./routes/rfid-tag.routes");
const audit_log_routes = require("./routes/audit-log.routes");
const pan_routes = require("./routes/pan.routes");

// Phase 1 — RBAC roles, employee CRUD, settings
const role_routes = require("./routes/role.routes");
const employee_routes = require("./routes/employee.routes");
const settings_routes = require("./routes/settings.routes");
const hardware_routes = require("./routes/hardware.routes");
const kyc_routes = require("./routes/kyc.routes");

// Phase 4 — Pricing configurator & hot-swap
const pricing_configurator_routes = require("./routes/pricing-configurator.routes");
const hot_swap_routes = require("./routes/hot-swap.routes");
const gatepass_routes = require("./routes/gatepass.routes");
const lifecycle_routes = require("./routes/lifecycle.routes");
const pouch_routes = require("./routes/pouch.routes");
const audit_cycle_routes = require("./routes/audit-cycle.routes");
const tax_invoice_routes = require("./routes/tax-invoice.routes");

const passport = require("./utility/passport");
const { validateRoutePermissions } = require("./config/validate-route-permissions");

// Handle unhandled rejections globally to avoid crashes
process.on("unhandledRejection", (reason, promise) => {
  console.error("Unhandled Rejection at:", promise, "reason:", reason);
});

const PORT = process.env.PORT || 5000;
const MONGO_URI = process.env.MONGO_URI;

mongoose.set("strictQuery", true);

// Standard Mongoose connection strategy for serverless (Vercel)
const syncIndexes = require("./utility/sync-indexes");

const connectDB = async () => {
  if (mongoose.connection.readyState === 1) return;

  try {
    await mongoose.connect(MONGO_URI, {
      serverSelectionTimeoutMS: 5000,
      connectTimeoutMS: 10000,
      bufferCommands: false, // Turn off buffering to fail fast if connection drops
      family: 4,
    });
    console.log("Database Connected successfully.");
    syncIndexes().catch((e) => console.warn("[sync-indexes] Error:", e.message));
  } catch (err) {
    console.error("Mongoose connection failed:", err.message);
  }
};

// Initial connection attempt
connectDB();

const app = express();
// Vercel adds exactly one proxy hop; `true` would let clients spoof X-Forwarded-For.
app.set('trust proxy', 1);

// Middleware to ensure DB connection for every request in serverless
app.use(async (req, res, next) => {
  await connectDB();
  next();
});

const database = mongoose.connection;

// Security middleware
app.use(helmet({
  contentSecurityPolicy: {
    directives: {
      defaultSrc: ["'self'"],
      styleSrc: ["'self'", "'unsafe-inline'"],
      scriptSrc: ["'self'"],
      imgSrc: ["'self'", "data:", "https:"],
    },
  },
  crossOriginEmbedderPolicy: false
}));

// Rate limiting and speed control
app.use(apiLimiter);
app.use(speedLimiter);

// Input sanitization
app.use(sanitizeInput);

app.use(express.json({ extended: true, limit: '10mb' }));
app.use(cookieParser({ httpOnly: true, secure: true, sameSite: "none" }));

app.get("/", (req, res) => {
  res.status(200).json({ message: "DJ backend server is running" });
});

const corsOptions = {
  origin: [
    "http://localhost:3000",
    "http://localhost:3001",
    "http://localhost:5173",
    "https://dj-admin-eight.vercel.app",
    process.env.CLIENT_URL,
    process.env.ADMIN_URL,
  ].filter(Boolean),
  credentials: true,
  methods: ["GET", "POST", "PUT", "DELETE", "PATCH", "OPTIONS"],
  allowedHeaders: ["Content-Type", "Authorization", "X-Requested-With", "Accept"],
};

app.use(cors(corsOptions));
app.options("*", cors(corsOptions)); // Handle preflight for all routes

app.use(auth_routes);
app.use(productrating_routes);
app.use(product_category_routes);
app.use(product_color_routes);
app.use(brand_routes);
app.use(product_routes);
app.use(user_routes);
app.use(user_cart_routes);
app.use(notification_routes);
app.use(user_order_routes);
app.use(blog_routes);
app.use(coupon_routes);
app.use(faq_routes);
app.use(banner_routes);
app.use(site_trending_product_routes);
app.use(product_varient_routes);
app.use(tnc_routes);

// Use new routes
app.use(pricing_routes);
app.use(guest_checkout_routes);
app.use(loyalty_routes);
app.use(bulk_upload_routes);
app.use(stripe_payment_routes);
app.use(inventory_routes);
app.use(warehouse_routes);
// Silver price admin/manual update route
const silver_price_routes = require("./routes/silver-price.routes");
app.use(silver_price_routes);

// Use multi-metal pricing routes
app.use(metal_price_routes);
app.use(price_component_routes);
app.use(category_hierarchy_routes);
app.use(subcategory_v2_routes);
app.use(product_pricing_routes);
app.use(dashboard_analytics_routes);
app.use(rfid_tag_routes);
app.use(audit_log_routes);
app.use(pan_routes);

// Phase 1 routes
app.use(role_routes);
app.use(employee_routes);
app.use(settings_routes);
app.use(hardware_routes);
app.use(kyc_routes);

// Phase 4 — pricing configurator & hot-swap routes
app.use(pricing_configurator_routes);
app.use(hot_swap_routes);
app.use(gatepass_routes);
app.use(lifecycle_routes);
app.use(pouch_routes);
app.use(audit_cycle_routes);

// Daily audit cycle creation is safe in production; physical scan evidence is
// submitted by the authenticated audit scanner workflow.
if (process.env.NODE_ENV !== "test") require("./jobs/daily-audit").scheduleDailyAudit();
app.use(tax_invoice_routes);
app.post("/api/internal/cron/gatepass-sla", async (req, res, next) => {
  if (!process.env.INTERNAL_CRON_SECRET || req.get("x-cron-secret") !== process.env.INTERNAL_CRON_SECRET) return res.status(401).json({ success: false, message: "UNAUTHORIZED" });
  try { res.json({ success: true, ...(await require("./jobs/gatepass-sla").run()) }); } catch (error) { next(error); }
});

// Use product sequence routes (for SKU generation)
const product_sequence_routes = require("./routes/product-sequence.routes");
app.use("/api/product-sequence", product_sequence_routes);

//wrong routes
// ==================== HEALTH CHECK ENDPOINTS ====================

/**
 * GET /health — Basic liveness probe
 * Returns 200 if the process is running (for load balancers)
 */
app.get("/health", (req, res) => {
  res.status(200).json({
    status: "ok",
    uptime: Math.floor(process.uptime()),
    timestamp: new Date().toISOString()
  });
});

/**
 * GET /ready — Readiness probe
 * Checks MongoDB and Redis connectivity before accepting traffic
 */
app.get("/ready", async (req, res) => {
  const checks = {};

  // MongoDB check
  checks.mongodb = mongoose.connection.readyState === 1 ? "connected" : "disconnected";

  // Redis check
  checks.redis = cacheService.isConnected ? "connected" : "disconnected";

  const allHealthy = checks.mongodb === "connected";
  // Redis is optional — don't fail readiness if Redis is down

  res.status(allHealthy ? 200 : 503).json({
    status: allHealthy ? "ready" : "not_ready",
    checks,
    uptime: Math.floor(process.uptime()),
    timestamp: new Date().toISOString()
  });
});

app.all("/", (req, res) => {
  res.status(400).end();
});

// Boot validation: every declared route permission key must exist in the
// catalog (FEATURE_PLAN.md §4.1). Unknown keys fail boot immediately;
// legacy routes that declare no key are allowed (strictUnmapped: true in
// tests opts them out).
validateRoutePermissions(app);

const ApiError = require("./utility/ApiError");

const errorHandler = (err, req, res, _next) => {
  let error = err;

  if (!(error instanceof ApiError)) {
    const statusCode = error.statusCode || (error.name === "UnauthorizedError" ? 401 : 500);
    const message = error.message || "Internal server error";
    error = new ApiError(statusCode, message, [], err.stack);
  }

  console.error({
    message: error.message,
    statusCode: error.statusCode,
    stack: error.stack,
    url: req.originalUrl,
    method: req.method,
    ip: req.ip,
  });

  const response = {
    status: error.statusCode < 500 ? "fail" : "error",
    success: false,
    message: error.message,
    ...(error.errors && error.errors.length ? { errors: error.errors } : {}),
    ...(process.env.NODE_ENV === "development" && { stack: error.stack }),
  };

  return res.status(error.statusCode).json(response);
};

app.use(errorHandler);


// Export the Express app for Vercel
module.exports = app;
