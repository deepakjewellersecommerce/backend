const rateLimit = require("express-rate-limit");
const slowDown = require("express-slow-down");
const { errorRes } = require("../utility");
const { getSetting } = require("../models/system-setting.model");

const { MemoryStore } = rateLimit;

// Each limiter gets its own store so budgets never leak across limiters.
const stores = [];

function makeStore() {
  const store = new MemoryStore();
  stores.push(store);
  return store;
}

const EXEMPT_PREFIXES = [
  "/health",
  "/ready",
  "/api/internal/cron",
];

function isExempt(req) {
  const path = (req && (req.path || req.originalUrl)) || "";
  return EXEMPT_PREFIXES.some((prefix) => path.startsWith(prefix));
}

// Admin SPA routes are budgeted per admin by adminUserLimiter, so the per-IP
// limiter skips them. The unauthenticated sign-in endpoints stay per-IP limited.
const ADMIN_PREFIXES = ["/admin/", "/api/admin/"];
const UNAUTHENTICATED_ADMIN_PATHS = new Set([
  "/admin/signin",
  "/api/admin/signin",
  "/api/admin/auth/totp/verify",
]);

function isAuthenticatedAdminPath(req) {
  // Express routes are case-insensitive and ignore a trailing slash, so normalise
  // the same way before comparing; otherwise "/ADMIN/SIGNIN/" would bypass the limit.
  const path = ((req && req.path) || "").toLowerCase().replace(/\/+$/, "");
  return (
    ADMIN_PREFIXES.some((prefix) => path.startsWith(prefix)) &&
    !UNAUTHENTICATED_ADMIN_PATHS.has(path)
  );
}

const SETTINGS_TTL_MS = 30 * 1000;
let settingsCache = null;
let settingsCacheAt = 0;
let settingsInFlight = null;

/**
 * Read the (configurable) rate-limit settings, cached for 30 seconds so a
 * settings change applies without a restart but does not hit Mongo on every
 * request. Falls back to the Phase 0 keys for backwards compatibility.
 */
async function getRateLimitSettings(force = false) {
  const now = Date.now();
  if (!force && settingsCache && now - settingsCacheAt < SETTINGS_TTL_MS) {
    return settingsCache;
  }
  if (!force && settingsInFlight) return settingsInFlight;

  settingsInFlight = (async () => {
    const [
      enabled,
      perIpPerMinute,
      perUserPerMinute,
      authPer15Minutes,
      legacyPerUser,
    ] = await Promise.all([
      getSetting("security.rateLimit.enabled", true),
      getSetting("security.rateLimit.perIpPerMinute", 300),
      getSetting("security.rateLimit.perUserPerMinute", undefined),
      getSetting("security.rateLimit.authPer15Minutes", 5),
      getSetting("rateLimit.perAdminPerMin", 120),
    ]);

    const config = {
      enabled: enabled !== false,
      perIpPerMinute: Number.isFinite(Number(perIpPerMinute))
        ? Number(perIpPerMinute)
        : 300,
      perUserPerMinute: Number.isFinite(Number(perUserPerMinute))
        ? Number(perUserPerMinute)
        : Number(legacyPerUser) || 120,
      authPer15Minutes: Number.isFinite(Number(authPer15Minutes))
        ? Number(authPer15Minutes)
        : 5,
    };
    settingsCache = config;
    settingsCacheAt = Date.now();
    return config;
  })()
    .catch((err) => {
      console.error("[rateLimiter] Failed to load settings:", err.message);
      return {
        enabled: true,
        perIpPerMinute: 300,
        perUserPerMinute: 120,
        authPer15Minutes: 5,
      };
    })
    .finally(() => {
      settingsInFlight = null;
    });

  return settingsInFlight;
}

function invalidateRateLimitSettingsCache() {
  settingsCache = null;
  settingsCacheAt = 0;
}

function limitHandler(req, res, _next, options) {
  return errorRes(
    res,
    429,
    (options && options.message) || "Too many requests, please try again later."
  );
}

/**
 * Per-IP limiter (global). Default: 300 requests/minute/IP.
 */
const apiLimiter = rateLimit({
  windowMs: 60 * 1000,
  standardHeaders: true,
  legacyHeaders: false,
  store: makeStore(),
  limit: async () => (await getRateLimitSettings()).perIpPerMinute,
  skip: async (req) => {
    const config = await getRateLimitSettings();
    return !config.enabled || isExempt(req) || isAuthenticatedAdminPath(req);
  },
  handler: limitHandler,
  message: "Too many requests from this IP, please try again later.",
});

/**
 * Per-admin limiter. Mounted after authentication has populated req.admin.
 * Default: 120 requests/minute/admin, keyed by admin id with an IP fallback.
 */
const adminUserLimiter = rateLimit({
  windowMs: 60 * 1000,
  standardHeaders: true,
  legacyHeaders: false,
  store: makeStore(),
  keyGenerator: (req) =>
    req.admin && req.admin._id ? `admin:${req.admin._id}` : `ip:${req.ip}`,
  limit: async () => (await getRateLimitSettings()).perUserPerMinute,
  skip: async (req) => {
    const config = await getRateLimitSettings();
    return !config.enabled || !req.admin || isExempt(req);
  },
  handler: limitHandler,
  message: "Too many requests for this account, please try again later.",
});

/**
 * Stricter auth limiter. Default: 5 failed requests/15 minutes/IP.
 */
const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  standardHeaders: true,
  legacyHeaders: false,
  store: makeStore(),
  limit: async () => (await getRateLimitSettings()).authPer15Minutes,
  skip: async (req) => {
    const config = await getRateLimitSettings();
    return !config.enabled || isExempt(req);
  },
  skipSuccessfulRequests: true,
  handler: limitHandler,
  message: "Too many authentication attempts, please try again later.",
});

// --- Fixed-window specialist limiters (unchanged semantics) ----------------

const passwordResetLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  max: 3,
  message: "Too many password reset attempts, please try again later.",
  standardHeaders: true,
  legacyHeaders: false,
});

const orderLimiter = rateLimit({
  windowMs: 10 * 60 * 1000,
  max: 10,
  message: "Too many order attempts, please try again later.",
  standardHeaders: true,
  legacyHeaders: false,
});

const uploadLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 20,
  message: "Too many file uploads, please try again later.",
  standardHeaders: true,
  legacyHeaders: false,
});

const speedLimiter = slowDown({
  windowMs: 15 * 60 * 1000,
  delayAfter: 50,
  delayMs: 500,
  maxDelayMs: 20000,
  skipSuccessfulRequests: true,
  skip: (req) => isExempt(req),
});

// Backwards-compatible alias used by the old admin limiter name.
const adminLimiter = adminUserLimiter;

/**
 * Reset all in-memory buckets and the settings cache. Intended for tests.
 */
function resetRateLimiters() {
  for (const store of stores) {
    if (typeof store.resetAll === "function") {
      try {
        store.resetAll();
      } catch (_err) {
        // ignore
      }
    }
  }
  invalidateRateLimitSettingsCache();
}

module.exports = {
  apiLimiter,
  authLimiter,
  adminUserLimiter,
  adminLimiter,
  passwordResetLimiter,
  orderLimiter,
  speedLimiter,
  uploadLimiter,
  getRateLimitSettings,
  invalidateRateLimitSettingsCache,
  resetRateLimiters,
};
