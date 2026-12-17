/**
 * Phase 0 — security baseline & foundations integration/unit tests.
 *
 * Boots a real Express app from the production routers/middleware against a
 * throwaway mongodb-memory-server instance. `index.js` is deliberately not
 * required: it connects to the live MONGO_URI from `.env` and schedules cron
 * jobs.
 */

const express = require("express");
const jwt = require("jsonwebtoken");
const mongoose = require("mongoose");
const request = require("supertest");
const { MongoMemoryServer } = require("mongodb-memory-server");

// Register the models the real auth router/controller depend on before they
// are required (Mongoose resolves them lazily by name).
require("../models/admin.model");
require("../models/role.model");
require("../models/user.model");
require("../models/cart.model");
require("../models/order.model");
require("../models/product.model");
require("../models/product_category.model");
require("../models/category.model");
require("../models/subcategory.model");
require("../models/constant.model");

const authRoutes = require("../routes/auth.routes");
const {
  requireAdmin,
  requireAdminLogin,
  requireSuperAdmin,
} = require("../middlewares/requireLogin");
const {
  validateRoutePermissions,
} = require("../config/validate-route-permissions");
const {
  SystemSetting,
  DEFAULT_SETTINGS,
  getSetting,
} = require("../models/system-setting.model");
const { AuditLog } = require("../models/audit-log.model");
const { recordAudit } = require("../services/audit-log.service");

const Admin = mongoose.model("Admin");
const Role = mongoose.model("Role");

const JWT_SECRET_ADMIN =
  process.env.JWT_SECRET_ADMIN || "phase0-test-admin-secret";

let mongod;
let app;

function buildApp() {
  const testApp = express();
  testApp.use(express.json());

  // The real auth router, mounted exactly as index.js mounts it.
  testApp.use(authRoutes);

  // Probe routes exercising the real permission middleware.
  testApp.get(
    "/api/test/orders/view",
    requireAdmin("orders.view"),
    (req, res) => res.json({ ok: true })
  );
  testApp.get(
    "/api/test/super",
    requireAdminLogin,
    requireSuperAdmin,
    (req, res) => res.json({ ok: true })
  );

  return testApp;
}

async function createRole({
  name = "Sales",
  permissions = [],
  isActive = true,
} = {}) {
  return Role.create({
    name,
    permissions: permissions.map((key) => ({ key })),
    isActive,
  });
}

async function createAdmin({
  email = `admin-${Date.now()}-${Math.random()}@example.com`,
  role = null,
  isSuperAdmin = false,
  isActive = true,
  tokenVersion = 0,
} = {}) {
  return Admin.create({
    name: "Test Admin",
    email,
    password: "not-a-real-hash",
    role: role ? role._id : null,
    isSuperAdmin,
    isActive,
    tokenVersion,
  });
}

function signAdminToken(admin, overrides = {}) {
  return jwt.sign(
    {
      _id: admin._id,
      role: "admin",
      tokenVersion: admin.tokenVersion,
      ...overrides,
    },
    JWT_SECRET_ADMIN,
    { expiresIn: "1h" }
  );
}

function asAdmin(token) {
  return { Authorization: `Bearer ${token}` };
}

beforeAll(async () => {
  mongod = await MongoMemoryServer.create();
  await mongoose.connect(mongod.getUri(), { dbName: "phase0-test" });
  app = buildApp();
});

afterAll(async () => {
  await mongoose.disconnect();
  if (mongod) await mongod.stop();
});

afterEach(async () => {
  await Promise.all([
    Admin.deleteMany({}),
    Role.deleteMany({}),
    SystemSetting.deleteMany({}),
    // AuditLog is immutable via Mongoose middleware; bypass it for cleanup.
    AuditLog.collection.deleteMany({}),
  ]);
});

describe("Phase 0 — public admin signup is gone", () => {
  it("returns 404 for POST /admin/signup", async () => {
    const res = await request(app).post("/admin/signup").send({
      name: "Mallory",
      email: "mallory@example.com",
      password: "whatever",
    });

    expect(res.status).toBe(404);
  });

  it("returns 404 for the /api-prefixed signup path too", async () => {
    const res = await request(app).post("/api/admin/signup").send({});

    expect(res.status).toBe(404);
  });
});

describe("Phase 0 — requireAdminLogin token guards", () => {
  it("rejects a token for a deleted admin with 401", async () => {
    const admin = await createAdmin();
    const token = signAdminToken(admin);
    await Admin.deleteOne({ _id: admin._id });

    const res = await request(app).get("/admin/me").set(asAdmin(token));

    expect(res.status).toBe(401);
  });

  it("rejects a disabled admin token with 401", async () => {
    const admin = await createAdmin({ isActive: false });
    const token = signAdminToken(admin);

    const res = await request(app).get("/admin/me").set(asAdmin(token));

    expect(res.status).toBe(401);
  });

  it("rejects a token whose tokenVersion is stale with 401", async () => {
    const admin = await createAdmin({ tokenVersion: 2 });
    const token = signAdminToken(admin, { tokenVersion: 1 });

    const res = await request(app).get("/admin/me").set(asAdmin(token));

    expect(res.status).toBe(401);
  });

  it("rejects a request with no token with 401", async () => {
    const res = await request(app).get("/admin/me");

    expect(res.status).toBe(401);
  });
});

describe("Phase 0 — GET /admin/me", () => {
  it("returns a sanitized admin, role, and resolved permissions", async () => {
    const role = await createRole({
      name: "Sales",
      permissions: ["orders.view", "orders.update_status"],
    });
    const admin = await createAdmin({ role });
    const token = signAdminToken(admin);

    const res = await request(app).get("/admin/me").set(asAdmin(token));

    expect(res.status).toBe(200);
    const body = res.body.data;

    expect(body.admin._id).toBe(String(admin._id));
    expect(body.admin.name).toBe(admin.name);
    expect(body.admin.email).toBe(admin.email);
    // Never leak credentials or session internals.
    expect(body.admin.password).toBeUndefined();
    expect(body.admin.tokenVersion).toBeUndefined();
    expect(body.admin.totp).toBeUndefined();

    expect(body.isSuperAdmin).toBe(false);
    expect(body.role).toMatchObject({
      _id: String(role._id),
      name: "Sales",
      isActive: true,
    });
    expect(body.permissions).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ key: "orders.view" }),
        expect.objectContaining({ key: "orders.update_status" }),
      ])
    );
    expect(body.permissions).toHaveLength(2);
  });

  it("grants the wildcard permission to a super admin", async () => {
    const admin = await createAdmin({ isSuperAdmin: true });
    const token = signAdminToken(admin);

    const res = await request(app).get("/admin/me").set(asAdmin(token));

    expect(res.status).toBe(200);
    expect(res.body.data.isSuperAdmin).toBe(true);
    expect(res.body.data.role).toBeNull();
    expect(res.body.data.permissions).toEqual([
      { key: "*", scope: "ALL" },
    ]);
  });

  it("reports no permissions when the assigned role is inactive", async () => {
    const role = await createRole({
      name: "Retired",
      permissions: ["orders.view"],
      isActive: false,
    });
    const admin = await createAdmin({ role });
    const token = signAdminToken(admin);

    const res = await request(app).get("/admin/me").set(asAdmin(token));

    expect(res.status).toBe(200);
    expect(res.body.data.permissions).toEqual([]);
    expect(res.body.data.role.isActive).toBe(false);
  });
});

describe("Phase 0 — requireAdmin(key) enforcement", () => {
  it("allows an admin whose role grants the key", async () => {
    const role = await createRole({ permissions: ["orders.view"] });
    const admin = await createAdmin({ role });

    const res = await request(app)
      .get("/api/test/orders/view")
      .set(asAdmin(signAdminToken(admin)));

    expect(res.status).toBe(200);
  });

  it("returns 403 when the role does not grant the key", async () => {
    const role = await createRole({ permissions: ["products.view"] });
    const admin = await createAdmin({ role });

    const res = await request(app)
      .get("/api/test/orders/view")
      .set(asAdmin(signAdminToken(admin)));

    expect(res.status).toBe(403);
  });

  it("returns 403 when the admin has no role", async () => {
    const admin = await createAdmin({ role: null });

    const res = await request(app)
      .get("/api/test/orders/view")
      .set(asAdmin(signAdminToken(admin)));

    expect(res.status).toBe(403);
  });

  it("returns 403 when the assigned role is inactive", async () => {
    const role = await createRole({
      permissions: ["orders.view"],
      isActive: false,
    });
    const admin = await createAdmin({ role });

    const res = await request(app)
      .get("/api/test/orders/view")
      .set(asAdmin(signAdminToken(admin)));

    expect(res.status).toBe(403);
  });

  it("bypasses role checks for a super admin", async () => {
    const admin = await createAdmin({ isSuperAdmin: true, role: null });

    const res = await request(app)
      .get("/api/test/orders/view")
      .set(asAdmin(signAdminToken(admin)));

    expect(res.status).toBe(200);
  });

  it("returns 401 when no token is supplied", async () => {
    const res = await request(app).get("/api/test/orders/view");

    expect(res.status).toBe(401);
  });
});

describe("Phase 0 — requireSuperAdmin", () => {
  it("returns 403 for a non-super-admin", async () => {
    const role = await createRole({ permissions: ["orders.view"] });
    const admin = await createAdmin({ role });

    const res = await request(app)
      .get("/api/test/super")
      .set(asAdmin(signAdminToken(admin)));

    expect(res.status).toBe(403);
  });

  it("passes for isSuperAdmin: true", async () => {
    const admin = await createAdmin({ isSuperAdmin: true });

    const res = await request(app)
      .get("/api/test/super")
      .set(asAdmin(signAdminToken(admin)));

    expect(res.status).toBe(200);
  });
});

describe("Phase 0 — route permission validation", () => {
  it("exposes permissionKey metadata on requireAdmin(key)", () => {
    const middleware = requireAdmin("orders.view");

    expect(middleware.permissionKey).toBe("orders.view");
    // Express flattens the array; the permission handler itself carries the
    // key so validateRoutePermissions sees it in the route stack.
    expect(middleware[1].permissionKey).toBe("orders.view");
  });

  function appWithPermission(key) {
    const probe = express();
    probe.get("/probe", requireAdmin(key), (req, res) => res.json({ ok: true }));
    return probe;
  }

  it("passes for a valid catalog key", () => {
    const result = validateRoutePermissions(
      appWithPermission("orders.update_status")
    );

    expect(result.routes).toHaveLength(1);
    expect(result.routes[0]).toMatchObject({
      method: "GET",
      path: "/probe",
      permissionKeys: ["orders.update_status"],
    });
  });

  it("throws on an unknown permission key", () => {
    expect(() =>
      validateRoutePermissions(appWithPermission("orders.nonexistent"))
    ).toThrow(/orders\.nonexistent/);
  });

  it("passes on the real app's registered routes", () => {
    expect(() => validateRoutePermissions(app)).not.toThrow();
  });
});

describe("Phase 0 — SystemSetting defaults", () => {
  it("returns DEFAULT_SETTINGS when nothing is stored", async () => {
    expect(DEFAULT_SETTINGS["audit.sealedSamplePercent"]).toBe(0);
    expect(DEFAULT_SETTINGS["hardware.scaleMandatory"]).toBe(true);
    expect(DEFAULT_SETTINGS["lifecycle.enabled"]).toBe(false);

    expect(await getSetting("audit.sealedSamplePercent")).toBe(0);
    expect(await getSetting("hardware.scaleMandatory")).toBe(true);
    expect(await getSetting("lifecycle.enabled")).toBe(false);

    // The same helper is exposed as a model static.
    expect(await SystemSetting.getSetting("audit.sealedSamplePercent")).toBe(0);
  });

  it("prefers a stored value over the default", async () => {
    await SystemSetting.create({ key: "lifecycle.enabled", value: true });

    expect(await getSetting("lifecycle.enabled")).toBe(true);
  });

  it("returns the caller fallback for an unknown key", async () => {
    expect(await getSetting("unknown.setting", "fallback")).toBe("fallback");
  });
});

describe("Phase 0 — audit trail", () => {
  it("recordAudit persists an immutable AuditLog entry", async () => {
    const entry = await recordAudit({
      action: "AUTH_LOGIN",
      actorEmail: "admin@example.com",
      targetType: "Admin",
      ip: "127.0.0.1",
      userAgent: "vitest",
      strict: true,
    });

    expect(entry).not.toBeNull();
    expect(entry._id).toBeDefined();

    const stored = await AuditLog.findById(entry._id);
    expect(stored.action).toBe("AUTH_LOGIN");
    expect(stored.actorEmail).toBe("admin@example.com");
    expect(stored.targetType).toBe("Admin");

    // Write-once: edits through the model are rejected.
    stored.summary = "tampered";
    await expect(stored.save()).rejects.toThrow(/immutable/i);

    await expect(
      AuditLog.findOneAndUpdate({ _id: entry._id }, { summary: "tampered" })
    ).rejects.toThrow(/immutable/i);

    // Deletes through the model are rejected too.
    await expect(AuditLog.deleteMany({})).rejects.toThrow(/immutable/i);

    expect(await AuditLog.countDocuments({ _id: entry._id })).toBe(1);
  });

  it("does not throw on a failed write unless strict is set", async () => {
    // Invalid action trips the schema enum.
    await expect(
      recordAudit({ action: "NOT_A_REAL_ACTION" })
    ).resolves.toBeNull();

    await expect(
      recordAudit({ action: "NOT_A_REAL_ACTION", strict: true })
    ).rejects.toThrow();
  });
});
