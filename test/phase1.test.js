/**
 * Phase 1 — RBAC roles, employee CRUD, per-role TOTP, sessions, zone access,
 * configurable rate limits, and settings endpoints.
 *
 * Boots a real Express app from the production routers/middleware against a
 * throwaway mongodb-memory-server instance.
 */

const express = require("express");
const jwt = require("jsonwebtoken");
const mongoose = require("mongoose");
const bcrypt = require("bcrypt");
const request = require("supertest");
const { MongoMemoryServer } = require("mongodb-memory-server");
const { authenticator } = require("otplib");

// Register the models the real auth router/controller depend on.
require("../models/admin.model");
require("../models/admin-session.model");
require("../models/role.model");
require("../models/user.model");
require("../models/cart.model");
require("../models/order.model");
require("../models/product.model");
require("../models/product_category.model");
require("../models/category.model");
require("../models/subcategory.model");
require("../models/constant.model");
require("../models/inventory-node.model");

const authRoutes = require("../routes/auth.routes");
const roleRoutes = require("../routes/role.routes");
const employeeRoutes = require("../routes/employee.routes");
const settingsRoutes = require("../routes/settings.routes");
const { requireAdmin } = require("../middlewares/requireLogin");
const {
  apiLimiter,
  resetRateLimiters,
} = require("../middlewares/rateLimiter");
const { assertZone } = require("../services/access.service");
const {
  validateRoutePermissions,
} = require("../config/validate-route-permissions");
const {
  SystemSetting,
} = require("../models/system-setting.model");
const { AuditLog } = require("../models/audit-log.model");

const Admin = mongoose.model("Admin");
const Role = mongoose.model("Role");
const AdminSession = mongoose.model("AdminSession");
const InventoryNode = mongoose.model("InventoryNode");

const JWT_SECRET_ADMIN =
  process.env.JWT_SECRET_ADMIN || "phase0-test-admin-secret";
const PASSWORD = "Password123!";

let mongod;
let app;
let passwordHash;

function wrap(handler) {
  return (req, res, next) => {
    Promise.resolve()
      .then(() => handler(req, res, next))
      .catch(next);
  };
}

function buildApp() {
  const testApp = express();
  testApp.use(apiLimiter);
  testApp.use(express.json());

  testApp.use(authRoutes);
  testApp.use(roleRoutes);
  testApp.use(employeeRoutes);
  testApp.use(settingsRoutes);

  testApp.get("/api/test/ping", (req, res) => res.json({ ok: true }));
  testApp.get(
    "/api/test/zone/:id/read",
    requireAdmin("inventory.view"),
    wrap(async (req, res) => {
      await assertZone(req, req.params.id, "READ");
      res.json({ ok: true, level: "READ" });
    })
  );
  testApp.get(
    "/api/test/zone/:id/write",
    requireAdmin("inventory.manage_locations"),
    wrap(async (req, res) => {
      await assertZone(req, req.params.id, "WRITE");
      res.json({ ok: true, level: "WRITE" });
    })
  );

  testApp.use((err, req, res, _next) => {
    const status = err.statusCode || 500;
    res.status(status).json({
      status: "error",
      error: { code: status, message: err.message },
    });
  });

  return testApp;
}

let adminSequence = 0;

async function createAdmin({
  name = "Test Admin",
  email,
  role = null,
  isSuperAdmin = false,
  status = "ACTIVE",
  tokenVersion = 0,
  totpEnabled = false,
} = {}) {
  adminSequence += 1;
  const doc = await Admin.create({
    name,
    email: email || `admin-${adminSequence}-${Date.now()}@example.com`,
    password: passwordHash,
    role: role ? role._id : null,
    isSuperAdmin,
    status,
    isActive: status !== "DISABLED",
    tokenVersion,
    totp: { enabled: totpEnabled },
  });
  return doc;
}

async function createRole({
  name,
  permissions = [],
  requireTotp = false,
  zoneAccessMode = "GRANTED",
  zoneGrants = [],
  isActive = true,
} = {}) {
  adminSequence += 1;
  return Role.create({
    name: name || `Role ${adminSequence} ${Date.now()}`,
    permissions: permissions.map((value) =>
      typeof value === "string" ? { key: value } : value
    ),
    requireTotp,
    zoneAccessMode,
    zoneGrants,
    isActive,
  });
}

function signAdminToken(admin, overrides = {}) {
  return jwt.sign(
    {
      _id: admin._id,
      role: "admin",
      tokenVersion: admin.tokenVersion || 0,
      purpose: "admin",
      ...overrides,
    },
    JWT_SECRET_ADMIN,
    { expiresIn: "12h" }
  );
}

function asAdmin(token) {
  return { Authorization: `Bearer ${token}` };
}

async function signin(email, password = PASSWORD) {
  return request(app).post("/api/admin/signin").send({ email, password });
}

beforeAll(async () => {
  passwordHash = await bcrypt.hash(PASSWORD, 10);
  mongod = await MongoMemoryServer.create();
  await mongoose.connect(mongod.getUri(), { dbName: "phase1-test" });
  app = buildApp();
});

afterAll(async () => {
  await mongoose.disconnect();
  if (mongod) await mongod.stop();
});

beforeEach(async () => {
  resetRateLimiters();
});

afterEach(async () => {
  await Promise.all([
    Admin.deleteMany({}),
    Role.deleteMany({}),
    AdminSession.deleteMany({}),
    InventoryNode.deleteMany({}),
    SystemSetting.deleteMany({}),
    // AuditLog is immutable via Mongoose middleware; bypass it for cleanup.
    AuditLog.collection.deleteMany({}),
  ]);
});

describe("Phase 1 — permissions catalog & role CRUD", () => {
  it("serves the catalog to a super admin and rejects a non-super admin", async () => {
    const superAdmin = await createAdmin({ isSuperAdmin: true });
    const role = await createRole({ permissions: ["orders.view"] });
    const employee = await createAdmin({ role });

    const forbidden = await request(app)
      .get("/api/admin/permissions/catalog")
      .set(asAdmin(signAdminToken(employee)));
    expect(forbidden.status).toBe(403);

    const res = await request(app)
      .get("/api/admin/permissions/catalog")
      .set(asAdmin(signAdminToken(superAdmin)));

    expect(res.status).toBe(200);
    expect(Array.isArray(res.body.data.catalog)).toBe(true);
    expect(
      res.body.data.catalog.some((entry) => entry.key === "inventory.transfer")
    ).toBe(true);
  });

  it("auto-adds module.view when any action in the module is selected", async () => {
    const superAdmin = await createAdmin({ isSuperAdmin: true });

    const res = await request(app)
      .post("/api/admin/roles")
      .set(asAdmin(signAdminToken(superAdmin)))
      .send({
        name: "Warehouse",
        permissions: [
          "inventory.transfer",
          { key: "orders.update_status", scope: "ALL" },
        ],
      });

    expect(res.status).toBe(200);
    const keys = res.body.data.role.permissions.map((permission) => permission.key);
    expect(keys).toEqual(
      expect.arrayContaining([
        "inventory.transfer",
        "inventory.view",
        "orders.update_status",
        "orders.view",
      ])
    );
    expect(res.body.data.role.zoneAccessMode).toBe("GRANTED");
  });

  it("lists roles with employee counts and updates them", async () => {
    const superAdmin = await createAdmin({ isSuperAdmin: true });
    const role = await createRole({ permissions: ["orders.view"] });
    await createAdmin({ role });

    const list = await request(app)
      .get("/api/admin/roles")
      .set(asAdmin(signAdminToken(superAdmin)));
    expect(list.status).toBe(200);
    expect(list.body.data.items[0].employeeCount).toBe(1);

    const patch = await request(app)
      .patch(`/api/admin/roles/${role._id}`)
      .set(asAdmin(signAdminToken(superAdmin)))
      .send({ permissions: ["products.create"], requireTotp: true });

    expect(patch.status).toBe(200);
    const keys = patch.body.data.role.permissions.map((permission) => permission.key);
    expect(keys).toEqual(
      expect.arrayContaining(["products.create", "products.view"])
    );
    expect(patch.body.data.role.requireTotp).toBe(true);
  });

  it("returns 409 when deleting a role that still has employees", async () => {
    const superAdmin = await createAdmin({ isSuperAdmin: true });
    const role = await createRole({ permissions: ["orders.view"] });
    const employee = await createAdmin({ role });

    const blocked = await request(app)
      .delete(`/api/admin/roles/${role._id}`)
      .set(asAdmin(signAdminToken(superAdmin)));
    expect(blocked.status).toBe(409);

    await Admin.deleteOne({ _id: employee._id });
    const deleted = await request(app)
      .delete(`/api/admin/roles/${role._id}`)
      .set(asAdmin(signAdminToken(superAdmin)));
    expect(deleted.status).toBe(200);
  });

  it("writes ROLE/PERMISSION audit entries", async () => {
    const superAdmin = await createAdmin({ isSuperAdmin: true });
    const res = await request(app)
      .post("/api/admin/roles")
      .set(asAdmin(signAdminToken(superAdmin)))
      .send({ name: "Audited", permissions: ["orders.view"] });

    expect(res.status).toBe(200);
    const roleAudit = await AuditLog.findOne({
      action: "ROLE_CREATE",
      entityType: "ROLE",
    });
    const permAudit = await AuditLog.findOne({
      action: "PERMISSION_CHANGE",
      entityType: "PERMISSION",
    });
    expect(roleAudit).not.toBeNull();
    expect(permAudit).not.toBeNull();
  });
});

describe("Phase 1 — employee CRUD and last-super-admin guard", () => {
  it("creates, reads, lists and updates an employee", async () => {
    const superAdmin = await createAdmin({ isSuperAdmin: true });
    const role = await createRole({ permissions: ["orders.view"] });
    const token = signAdminToken(superAdmin);

    const created = await request(app)
      .post("/api/admin/employees")
      .set(asAdmin(token))
      .send({ name: "Shop Clerk", email: "clerk@example.com", role: role._id });

    expect(created.status).toBe(200);
    expect(created.body.data.tempPassword).toBeTruthy();
    expect(created.body.data.employee.role.name).toBe(role.name);
    const employeeId = created.body.data.employee._id;

    const detail = await request(app)
      .get(`/api/admin/employees/${employeeId}`)
      .set(asAdmin(token));
    expect(detail.status).toBe(200);
    expect(detail.body.data.employee.email).toBe("clerk@example.com");

    const list = await request(app)
      .get(`/api/admin/employees?role=${role._id}`)
      .set(asAdmin(token));
    expect(list.status).toBe(200);
    expect(list.body.data.total).toBe(1);

    const patched = await request(app)
      .patch(`/api/admin/employees/${employeeId}`)
      .set(asAdmin(token))
      .send({ name: "Shop Clerk 2" });
    expect(patched.status).toBe(200);
    expect(patched.body.data.employee.name).toBe("Shop Clerk 2");
  });

  it("refuses to disable or demote the last active super admin", async () => {
    const superAdmin = await createAdmin({ isSuperAdmin: true });
    const token = signAdminToken(superAdmin);

    const disable = await request(app)
      .post(`/api/admin/employees/${superAdmin._id}/disable`)
      .set(asAdmin(token));
    expect(disable.status).toBe(409);

    const demote = await request(app)
      .patch(`/api/admin/employees/${superAdmin._id}`)
      .set(asAdmin(token))
      .send({ isSuperAdmin: false });
    expect(demote.status).toBe(409);

    // With a second active super admin, disabling the first is allowed.
    await createAdmin({ isSuperAdmin: true });
    const allowed = await request(app)
      .post(`/api/admin/employees/${superAdmin._id}/disable`)
      .set(asAdmin(token));
    expect(allowed.status).toBe(200);
  });

  it("bumps tokenVersion on disable, password reset and TOTP reset", async () => {
    const superAdmin = await createAdmin({ isSuperAdmin: true });
    const employee = await createAdmin({ tokenVersion: 0 });
    const token = signAdminToken(superAdmin);
    const employeeToken = signAdminToken(employee);

    const disabled = await request(app)
      .post(`/api/admin/employees/${employee._id}/disable`)
      .set(asAdmin(token));
    expect(disabled.status).toBe(200);

    let stored = await Admin.findById(employee._id);
    expect(stored.tokenVersion).toBe(1);
    expect(stored.status).toBe("DISABLED");

    expect(
      (await request(app).get("/api/admin/me").set(asAdmin(employeeToken))).status
    ).toBe(401);

    const enabled = await request(app)
      .post(`/api/admin/employees/${employee._id}/enable`)
      .set(asAdmin(token));
    expect(enabled.status).toBe(200);

    const reset = await request(app)
      .post(`/api/admin/employees/${employee._id}/reset-password`)
      .set(asAdmin(token));
    expect(reset.status).toBe(200);
    expect(reset.body.data.tempPassword).toBeTruthy();

    stored = await Admin.findById(employee._id);
    expect(stored.tokenVersion).toBe(2);

    const resetTotp = await request(app)
      .post(`/api/admin/employees/${employee._id}/reset-totp`)
      .set(asAdmin(token));
    expect(resetTotp.status).toBe(200);

    stored = await Admin.findById(employee._id);
    expect(stored.tokenVersion).toBe(3);
    expect(stored.totp.enabled).toBe(false);
  });

  it("blocks an employee with no permission from an admin-only endpoint", async () => {
    const role = await createRole({ permissions: ["products.view"] });
    const employee = await createAdmin({ role });

    const res = await request(app)
      .get("/api/admin/employees")
      .set(asAdmin(signAdminToken(employee)));
    expect(res.status).toBe(403);
  });
});

describe("Phase 1 — per-role TOTP", () => {
  async function enableTotp(admin, token) {
    const setup = await request(app)
      .post("/api/admin/me/totp/setup")
      .set(asAdmin(token))
      .send({});
    expect(setup.status).toBe(200);
    expect(setup.body.data.otpauthUri).toContain("otpauth://totp/");
    expect(setup.body.data.qrDataUrl).toMatch(/^data:image\/png;base64,/);

    const secret = setup.body.data.secret;
    const code = authenticator.generate(secret);
    const verify = await request(app)
      .post("/api/admin/me/totp/verify")
      .set(asAdmin(token))
      .send({ code });
    expect(verify.status).toBe(200);
    expect(verify.body.data.recoveryCodes).toHaveLength(10);
    return { secret, recoveryCodes: verify.body.data.recoveryCodes };
  }

  it("requires MFA at signin, creates a session, and rejects a replayed step", async () => {
    const admin = await createAdmin({ isSuperAdmin: true });
    const token = signAdminToken(admin);
    const { secret } = await enableTotp(admin, token);

    const first = await signin(admin.email);
    expect(first.status).toBe(200);
    expect(first.body.data.mfaRequired).toBe(true);
    expect(first.body.data.mfaToken).toBeTruthy();
    expect(first.body.data.admin).toBeUndefined();
    expect(await AdminSession.countDocuments({})).toBe(0);

    const code = authenticator.generate(secret);
    const verified = await request(app)
      .post("/api/admin/auth/totp/verify")
      .send({ mfaToken: first.body.data.mfaToken, code });

    expect(verified.status).toBe(200);
    expect(verified.body.data.admin.token).toBeTruthy();
    expect(await AdminSession.countDocuments({ admin: admin._id })).toBe(1);

    // Reusing the same TOTP step must be rejected.
    const second = await signin(admin.email);
    const replay = await request(app)
      .post("/api/admin/auth/totp/verify")
      .send({ mfaToken: second.body.data.mfaToken, code });
    expect(replay.status).toBe(401);
  });

  it("accepts a recovery code exactly once", async () => {
    const admin = await createAdmin({ isSuperAdmin: true });
    const token = signAdminToken(admin);
    const { recoveryCodes } = await enableTotp(admin, token);
    const recovery = recoveryCodes[0];

    const first = await signin(admin.email);
    const used = await request(app)
      .post("/api/admin/auth/totp/verify")
      .send({ mfaToken: first.body.data.mfaToken, code: recovery });
    expect(used.status).toBe(200);

    const second = await signin(admin.email);
    const reused = await request(app)
      .post("/api/admin/auth/totp/verify")
      .send({ mfaToken: second.body.data.mfaToken, code: recovery });
    expect(reused.status).toBe(401);
  });

  it("locks the challenge for 15 minutes after five failures", async () => {
    await SystemSetting.create({
      key: "security.rateLimit.authPer15Minutes",
      value: 100,
    });
    resetRateLimiters();

    const admin = await createAdmin({ isSuperAdmin: true });
    const token = signAdminToken(admin);
    const { secret } = await enableTotp(admin, token);

    const login = await signin(admin.email);
    const mfaToken = login.body.data.mfaToken;

    let lastStatus = 0;
    for (let i = 0; i < 5; i += 1) {
      const res = await request(app)
        .post("/api/admin/auth/totp/verify")
        .send({ mfaToken, code: "000000" });
      lastStatus = res.status;
    }
    expect(lastStatus).toBe(429);

    const fresh = await signin(admin.email);
    const correct = await request(app)
      .post("/api/admin/auth/totp/verify")
      .send({
        mfaToken: fresh.body.data.mfaToken,
        code: authenticator.generate(secret),
      });
    expect(correct.status).toBe(429);
  });

  it("refuses self-disable when the role requires TOTP", async () => {
    const role = await createRole({
      permissions: ["orders.view"],
      requireTotp: true,
    });
    const admin = await createAdmin({ role });
    const token = signAdminToken(admin);
    const { secret } = await enableTotp(admin, token);

    const res = await request(app)
      .post("/api/admin/me/totp/disable")
      .set(asAdmin(token))
      .send({ code: authenticator.generate(secret) });
    expect(res.status).toBe(409);
  });

  it("lets a super admin reset an employee's TOTP and invalidate sessions", async () => {
    const superAdmin = await createAdmin({ isSuperAdmin: true });
    const employee = await createAdmin();
    const employeeToken = signAdminToken(employee);
    await enableTotp(employee, employeeToken);

    const before = await Admin.findById(employee._id);
    const res = await request(app)
      .post(`/api/admin/employees/${employee._id}/reset-totp`)
      .set(asAdmin(signAdminToken(superAdmin)));

    expect(res.status).toBe(200);
    const after = await Admin.findById(employee._id);
    expect(after.totp.enabled).toBe(false);
    expect(after.tokenVersion).toBe(before.tokenVersion + 1);
  });
});

describe("Phase 1 — AdminSession idle and absolute expiry", () => {
  it("rejects a session idle for more than 15 minutes", async () => {
    const admin = await createAdmin();
    const login = await signin(admin.email);
    expect(login.status).toBe(200);
    const token = login.body.data.admin.token;

    const session = await AdminSession.findOne({ admin: admin._id });
    expect(session).not.toBeNull();

    await AdminSession.updateOne(
      { _id: session._id },
      { $set: { lastSeenAt: new Date(Date.now() - 16 * 60 * 1000) } }
    );

    const res = await request(app).get("/api/admin/me").set(asAdmin(token));
    expect(res.status).toBe(401);
  });

  it("rejects a session past its absolute expiry", async () => {
    const admin = await createAdmin();
    const login = await signin(admin.email);
    const token = login.body.data.admin.token;
    const session = await AdminSession.findOne({ admin: admin._id });

    await AdminSession.updateOne(
      { _id: session._id },
      { $set: { expiresAt: new Date(Date.now() - 1000) } }
    );

    const res = await request(app).get("/api/admin/me").set(asAdmin(token));
    expect(res.status).toBe(401);
  });
});

describe("Phase 1 — zone access enforcement", () => {
  async function makeZoneTree() {
    const gold = await InventoryNode.create({
      role: "STORAGE",
      type: "ZONE",
      name: "Gold Vault",
      code: "ZONE-GOLD",
      metalScope: "GOLD",
      holdsStock: false,
    });
    const silver = await InventoryNode.create({
      role: "STORAGE",
      type: "ZONE",
      name: "Silver Safe",
      code: "ZONE-SILVER",
      metalScope: "SILVER",
      holdsStock: false,
    });
    const goldBox = await InventoryNode.create({
      role: "STORAGE",
      type: "BOX",
      name: "Gold Box 1",
      code: "BOX1",
      boxNumber: 1,
      metalScope: "GOLD",
      holdsStock: true,
      parent: gold._id,
      ancestors: [gold._id],
    });
    const silverBox = await InventoryNode.create({
      role: "STORAGE",
      type: "BOX",
      name: "Silver Box 1",
      code: "BOX2",
      boxNumber: 2,
      metalScope: "SILVER",
      holdsStock: true,
      parent: silver._id,
      ancestors: [silver._id],
    });
    return { gold, silver, goldBox, silverBox };
  }

  it("enforces gold-only READ/WRITE and fails closed", async () => {
    const { gold, silver, goldBox, silverBox } = await makeZoneTree();

    const role = await createRole({
      permissions: ["inventory.view", "inventory.manage_locations"],
      zoneAccessMode: "GRANTED",
      zoneGrants: [{ zone: gold._id, level: "WRITE" }],
    });
    const admin = await createAdmin({ role });
    const token = signAdminToken(admin);

    expect(
      (await request(app).get(`/api/test/zone/${goldBox._id}/read`).set(asAdmin(token))).status
    ).toBe(200);
    // WRITE implies READ.
    expect(
      (await request(app).get(`/api/test/zone/${goldBox._id}/write`).set(asAdmin(token))).status
    ).toBe(200);
    expect(
      (await request(app).get(`/api/test/zone/${silverBox._id}/read`).set(asAdmin(token))).status
    ).toBe(403);
    expect(
      (await request(app).get(`/api/test/zone/${silverBox._id}/write`).set(asAdmin(token))).status
    ).toBe(403);

    // A new box under Gold is automatically covered by the Gold grant.
    const newGoldBox = await InventoryNode.create({
      role: "STORAGE",
      type: "BOX",
      name: "Gold Box 3",
      code: "BOX3",
      boxNumber: 3,
      metalScope: "GOLD",
      holdsStock: true,
      parent: gold._id,
      ancestors: [gold._id],
    });
    expect(
      (await request(app).get(`/api/test/zone/${newGoldBox._id}/read`).set(asAdmin(token))).status
    ).toBe(200);

    // GRANTED with no grants is fail-closed.
    const emptyRole = await createRole({
      permissions: ["inventory.view", "inventory.manage_locations"],
      zoneAccessMode: "GRANTED",
      zoneGrants: [],
    });
    const emptyAdmin = await createAdmin({ role: emptyRole });
    expect(
      (
        await request(app)
          .get(`/api/test/zone/${goldBox._id}/read`)
          .set(asAdmin(signAdminToken(emptyAdmin)))
      ).status
    ).toBe(403);

    // Super admin bypasses zone grants.
    const superAdmin = await createAdmin({ isSuperAdmin: true });
    const superToken = signAdminToken(superAdmin);
    expect(
      (await request(app).get(`/api/test/zone/${silverBox._id}/read`).set(asAdmin(superToken))).status
    ).toBe(200);
    expect(
      (await request(app).get(`/api/test/zone/${silverBox._id}/write`).set(asAdmin(superToken))).status
    ).toBe(200);
  });

  it("ALL mode grants every zone, including new ones", async () => {
    const { silverBox } = await makeZoneTree();
    const role = await createRole({
      permissions: ["inventory.view", "inventory.manage_locations"],
      zoneAccessMode: "ALL",
    });
    const admin = await createAdmin({ role });

    expect(
      (
        await request(app)
          .get(`/api/test/zone/${silverBox._id}/write`)
          .set(asAdmin(signAdminToken(admin)))
      ).status
    ).toBe(200);
  });
});

describe("Phase 1 — configurable rate limiting", () => {
  it("returns 429 with rate-limit headers on the 31st request in a minute", async () => {
    await SystemSetting.create({ key: "security.rateLimit.perIpPerMinute", value: 30 });
    resetRateLimiters();
    let lastResponse;
    for (let i = 0; i < 31; i += 1) {
      lastResponse = await request(app).get("/api/test/ping");
    }

    expect(lastResponse.status).toBe(429);
    expect(lastResponse.headers["retry-after"]).toBeDefined();
    expect(lastResponse.headers["ratelimit-limit"]).toBe("30");
  });

  it("keeps per-user budgets independent behind one shared IP", async () => {
    await Promise.all([
      SystemSetting.create({
        key: "security.rateLimit.perIpPerMinute",
        value: 1000,
      }),
      SystemSetting.create({
        key: "security.rateLimit.perUserPerMinute",
        value: 3,
      }),
    ]);
    resetRateLimiters();

    const adminA = await createAdmin();
    const adminB = await createAdmin();
    const tokenA = signAdminToken(adminA);
    const tokenB = signAdminToken(adminB);

    for (let i = 0; i < 3; i += 1) {
      const res = await request(app).get("/api/admin/me").set(asAdmin(tokenA));
      expect(res.status).toBe(200);
    }
    const blocked = await request(app).get("/api/admin/me").set(asAdmin(tokenA));
    expect(blocked.status).toBe(429);

    const independent = await request(app).get("/api/admin/me").set(asAdmin(tokenB));
    expect(independent.status).toBe(200);
  });

  it("applies a settings change within the cache TTL", async () => {
    const superAdmin = await createAdmin({ isSuperAdmin: true });
    const token = signAdminToken(superAdmin);

    const patch = await request(app)
      .patch("/api/admin/settings/security")
      .set(asAdmin(token))
      .send({ rateLimit: { perIpPerMinute: 1000 } });
    expect(patch.status).toBe(200);
    resetRateLimiters();

    let lastStatus = 0;
    for (let i = 0; i < 31; i += 1) {
      const res = await request(app).get("/api/test/ping");
      lastStatus = res.status;
    }
    expect(lastStatus).toBe(200);
  });
});

describe("Phase 1 — per-IP default is 300", () => {
  it("reports 300 and allows well over 30 requests when nothing is stored", async () => {
    const superAdmin = await createAdmin({ isSuperAdmin: true });
    const security = await request(app)
      .get("/api/admin/settings/security")
      .set(asAdmin(signAdminToken(superAdmin)));
    expect(security.body.data.rateLimit.perIpPerMinute).toBe(300);

    for (let i = 0; i < 40; i += 1) {
      expect((await request(app).get("/api/test/ping")).status).toBe(200);
    }
  });

  it("keeps a stored perIpPerMinute of 30 over the default", async () => {
    await SystemSetting.create({ key: "security.rateLimit.perIpPerMinute", value: 30 });
    resetRateLimiters();

    for (let i = 0; i < 30; i += 1) {
      expect((await request(app).get("/api/test/ping")).status).toBe(200);
    }
    expect((await request(app).get("/api/test/ping")).status).toBe(429);
  });

  it("falls back to 300, not the legacy 30, when the stored value is unusable", async () => {
    await SystemSetting.create({ key: "security.rateLimit.perIpPerMinute", value: "not-a-number" });
    resetRateLimiters();

    const superAdmin = await createAdmin({ isSuperAdmin: true });
    const security = await request(app)
      .get("/api/admin/settings/security")
      .set(asAdmin(signAdminToken(superAdmin)));
    expect(security.body.data.rateLimit.perIpPerMinute).toBe(300);

    for (let i = 0; i < 31; i += 1) {
      expect((await request(app).get("/api/test/ping")).status).toBe(200);
    }
  });
});

describe("Phase 1 — access settings honesty", () => {
  it("counts active non-super employees with no role or no zone access as unassigned", async () => {
    const zone = await InventoryNode.create({
      role: "STORAGE",
      type: "ZONE",
      name: "Gold Vault",
      code: "ZONE-GOLD-ACC",
      metalScope: "GOLD",
      holdsStock: false,
    });
    const emptyRole = await createRole({ permissions: ["inventory.view"] });
    const allRole = await createRole({
      permissions: ["inventory.view"],
      zoneAccessMode: "ALL",
    });
    const grantedRole = await createRole({
      permissions: ["inventory.view"],
      zoneGrants: [{ zone: zone._id, level: "READ" }],
    });
    await createAdmin({ role: null });
    await createAdmin({ role: emptyRole });
    await createAdmin({ role: allRole });
    await createAdmin({ role: grantedRole });
    await createAdmin({ role: null, status: "DISABLED" });
    await createAdmin({ role: null, isSuperAdmin: true });

    const superAdmin = await createAdmin({ isSuperAdmin: true });
    const access = await request(app)
      .get("/api/admin/settings/access")
      .set(asAdmin(signAdminToken(superAdmin)));
    expect(access.status).toBe(200);
    expect(access.body.data.unassignedEmployees).toBe(2);
  });

  it("lists warehouses under locations while zones stays ZONE-only", async () => {
    const zone = await InventoryNode.create({
      role: "STORAGE",
      type: "ZONE",
      name: "Gold Vault",
      code: "ZONE-GOLD-LOC",
      metalScope: "GOLD",
      holdsStock: false,
    });
    const warehouse = await InventoryNode.create({
      role: "STORAGE",
      type: "WAREHOUSE",
      name: "Main Warehouse",
      code: "WH-MAIN",
      holdsStock: false,
    });

    const superAdmin = await createAdmin({ isSuperAdmin: true });
    const access = await request(app)
      .get("/api/admin/settings/access")
      .set(asAdmin(signAdminToken(superAdmin)));
    expect(access.status).toBe(200);

    const { zones, locations } = access.body.data;
    expect(zones.map((z) => z._id)).toEqual([String(zone._id)]);
    expect(locations.map((l) => l._id)).toEqual(
      expect.arrayContaining([String(zone._id), String(warehouse._id)])
    );
    expect(locations.every((l) => ["WAREHOUSE", "ZONE"].includes(l.type))).toBe(true);
    expect(locations.find((l) => l._id === String(warehouse._id))).toMatchObject({
      name: "Main Warehouse",
      code: "WH-MAIN",
      type: "WAREHOUSE",
    });
  });
});

describe("Phase 1 — settings endpoints", () => {
  it("reads and updates security, access and company settings", async () => {
    const superAdmin = await createAdmin({ isSuperAdmin: true });
    const token = signAdminToken(superAdmin);

    const security = await request(app)
      .get("/api/admin/settings/security")
      .set(asAdmin(token));
    expect(security.status).toBe(200);
    expect(security.body.data.rateLimit.perIpPerMinute).toBe(300);

    const access = await request(app)
      .get("/api/admin/settings/access")
      .set(asAdmin(token));
    expect(access.status).toBe(200);
    expect(Array.isArray(access.body.data.zones)).toBe(true);
    expect(typeof access.body.data.unassignedEmployees).toBe("number");

    const company = await request(app)
      .patch("/api/admin/settings/company")
      .set(asAdmin(token))
      .send({ legalName: "DJ Jewellery Pvt Ltd", gstin: "27ABCDE1234F1Z5" });
    expect(company.status).toBe(200);
    expect(company.body.data.legalName).toBe("DJ Jewellery Pvt Ltd");

    const updated = await request(app)
      .get("/api/admin/settings/company")
      .set(asAdmin(token));
    expect(updated.body.data.gstin).toBe("27ABCDE1234F1Z5");
  });

  it("enforces settings permission keys for non-super admins", async () => {
    const role = await createRole({ permissions: ["settings.view"] });
    const admin = await createAdmin({ role });
    const token = signAdminToken(admin);

    expect(
      (await request(app).get("/api/admin/settings/security").set(asAdmin(token))).status
    ).toBe(200);

    const forbidden = await request(app)
      .patch("/api/admin/settings/security")
      .set(asAdmin(token))
      .send({ session: { idleMinutes: 30 } });
    expect(forbidden.status).toBe(403);
  });
});

describe("Phase 1 — boot validation", () => {
  it("passes route permission validation for all new routes", () => {
    expect(() => validateRoutePermissions(app)).not.toThrow();
  });
});
