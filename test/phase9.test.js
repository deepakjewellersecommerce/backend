const mongoose = require("mongoose");
const jwt = require("jsonwebtoken");
const request = require("supertest");
const { MongoMemoryReplSet } = require("mongodb-memory-server");

let repl;
let app;
let Admin;
let Role;

beforeAll(async () => {
  repl = await MongoMemoryReplSet.create({ replSet: { count: 1 } });
  process.env.MONGO_URI = repl.getUri();
  process.env.NODE_ENV = "test";
  process.env.JWT_SECRET_ADMIN = "phase9-test-admin-secret";
  process.env.KYC_ENCRYPTION_KEY = Buffer.alloc(32, 9).toString("base64");
  process.env.GST_CREDENTIALS_ENCRYPTION_KEY = "phase9-test-gst-secret";
  app = require("../index");
  await mongoose.connection.asPromise();
  Admin = mongoose.model("Admin");
  Role = mongoose.model("Role");
});

afterAll(async () => {
  await mongoose.disconnect();
  await repl.stop();
});

beforeEach(async () => {
  await Promise.all([Admin.deleteMany({}), Role.deleteMany({})]);
});

function tokenFor(admin) {
  return jwt.sign(
    { _id: String(admin._id), tokenVersion: admin.tokenVersion, purpose: "admin" },
    process.env.JWT_SECRET_ADMIN,
    { expiresIn: "5m" }
  );
}

describe("Phase 9 release hardening", () => {
  it("boots the fully mounted Express app with valid declared permissions", () => {
    const { validateRoutePermissions } = require("../config/validate-route-permissions");
    const result = validateRoutePermissions(app);
    expect(result.checked).toBeGreaterThan(200);
    expect(result.routes.some((route) => route.permissionKeys.includes("SUPER_ADMIN_ONLY"))).toBe(true);

    const phaseGroups = ["hardware", "inventory", "pricing", "hot-swap-policies", "gate-passes", "lifecycle", "pouches", "audits", "invoices", "kyc", "settings", "employees", "roles"];
    for (const group of phaseGroups) {
      expect(result.routes.some((route) => route.path.includes(group) && route.permissionKeys.length > 0), group).toBe(true);
    }
  });

  it("enforces 401 and 403 across Phase 0–8 protected route groups", async () => {
    const role = await Role.create({ name: "No permissions", permissions: [], isActive: true });
    const admin = await Admin.create({ name: "Restricted", email: "restricted@phase9.test", password: "x", role: role._id, isSuperAdmin: false });
    const auth = `Bearer ${tokenFor(admin)}`;
    const paths = [
      "/api/admin/hardware/health",
      "/api/admin/inventory/nodes/tree",
      "/api/admin/pricing/config",
      "/api/admin/hot-swap-policies",
      "/api/admin/gate-passes",
      "/api/admin/lifecycle/config",
      "/api/admin/inventory/pouches",
      "/api/admin/audits/cycles",
      "/api/admin/invoices",
      "/api/admin/kyc/expiring",
      "/api/admin/settings/security",
      "/api/admin/employees",
      "/api/admin/roles",
    ];
    for (const path of paths) {
      expect((await request(app).get(path)).status, `unauthenticated ${path}`).toBe(401);
      expect((await request(app).get(path).set("Authorization", auth)).status, `zero-permission ${path}`).toBe(403);
    }
  });

  it("preserves GST/KYC masking, mandatory scale, and locked-box movement invariants", async () => {
    const credentials = require("../services/gst-credentials.service");
    const { SystemSetting } = require("../models/system-setting.model");
    const gst = await credentials.saveSettings({ provider: "STUB", credentials: { clientId: "client-secret-5678", clientSecret: "private-1234" } }, new mongoose.Types.ObjectId());
    expect(JSON.stringify(gst)).not.toContain("client-secret-5678");
    expect(JSON.stringify(gst)).not.toContain("private-1234");

    const kyc = require("../services/kyc.service");
    const doc = await kyc.createDocument({ customer: new mongoose.Types.ObjectId(), purpose: "REGULATORY", documentType: "PAN", documentNumber: "ABCDE1234F", files: [] });
    expect(doc.maskedNumber).toBe("XXXX XXXX 1234");
    expect(doc.documentNumberEnc).toBeUndefined();

    await SystemSetting.findOneAndUpdate({ key: "hardware.scaleMandatory" }, { key: "hardware.scaleMandatory", value: true }, { upsert: true });
    await expect(require("../services/hardware.service").consumeWeightCapture({ operatorId: new mongoose.Types.ObjectId() })).rejects.toMatchObject({ message: "SCALE_REQUIRED" });

    const { InventoryNode } = require("../models/inventory-node.model");
    const { postMovement } = require("../services/stock-movement.service");
    const Product = mongoose.model("Product");
    const box = await InventoryNode.create({ role: "STORAGE", type: "BOX", name: "Locked", code: "BOX9009", boxNumber: 9009, boxKind: "PIECE", holdsStock: true, auditState: "LOCKED", lock: { isLocked: true } });
    const product = await Product.create({ productTitle: "Ring", productSlug: `phase9-${Date.now()}`, skuNo: "P9-RING", subcategoryId: new mongoose.Types.ObjectId(), metalType: "GOLD_22K", netWeight: 1, grossWeight: 1 });
    await expect(postMovement({ type: "RECEIPT", to: box._id, product: product._id, quantity: 1 })).rejects.toMatchObject({ message: "BOX_LOCKED" });
  });
});
