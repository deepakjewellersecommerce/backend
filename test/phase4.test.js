/**
 * Phase 4 — Pricing configurator & per-category/item hot-swap tolerance
 * (FEATURE_PLAN.md §2.3 C1-C4, §4.3.4, §6.2 Phase 4)
 *
 * Integration tests booting a real Express app against mongodb-memory-server.
 */

const express = require("express");
const jwt = require("jsonwebtoken");
const mongoose = require("mongoose");
const request = require("supertest");
const { MongoMemoryServer } = require("mongodb-memory-server");

// Register every model the routes/controllers/services touch.
require("../models/admin.model");
require("../models/role.model");
require("../models/user.model");
require("../models/material.model");
require("../models/metal-price.model");
require("../models/price-component.model");
require("../models/subcategory.model");
require("../models/subcategory-pricing.model");
require("../models/product.model");
require("../models/product_varient");
require("../models/rfid-tag.model");
require("../models/inventory-node.model");
require("../models/hot-swap-policy.model");
require("../models/hot-swap-event.model");

const pricingConfiguratorRoutes = require("../routes/pricing-configurator.routes");
const hotSwapRoutes = require("../routes/hot-swap.routes");
const { requireAdmin } = require("../middlewares/requireLogin");
const { validateRoutePermissions } = require("../config/validate-route-permissions");
const { resolveHotSwapPolicy } = require("../services/hot-swap.service");

const Admin = mongoose.model("Admin");
const Role = mongoose.model("Role");
const MetalPrice = mongoose.model("MetalPrice");
const SubcategoryPricing = mongoose.model("SubcategoryPricing");
const Product = mongoose.model("Product");
const ProductVariant = mongoose.model("ProductVarient");
const RfidTag = mongoose.model("RfidTag");
const InventoryNode = mongoose.model("InventoryNode");
const HotSwapPolicy = mongoose.model("HotSwapPolicy");
const HotSwapEvent = mongoose.model("HotSwapEvent");
const Subcategory = mongoose.model("Subcategory");

const JWT_SECRET_ADMIN = process.env.JWT_SECRET_ADMIN || "phase0-test-admin-secret";

let mongod;
let app;
let superAdmin;
let superAdminToken;

function buildApp() {
  const testApp = express();
  testApp.use(express.json());
  testApp.use(pricingConfiguratorRoutes);
  testApp.use(hotSwapRoutes);

  // Probe routes so validateRoutePermissions can see declared keys.
  testApp.get(
    "/api/test/pricing/view",
    requireAdmin("pricing.view"),
    (req, res) => res.json({ ok: true })
  );
  testApp.get(
    "/api/test/pricing/edit_components",
    requireAdmin("pricing.edit_components"),
    (req, res) => res.json({ ok: true })
  );
  testApp.get(
    "/api/test/hot-swap/view",
    requireAdmin("pricing.view"),
    (req, res) => res.json({ ok: true })
  );

  // Convert thrown service/controller errors into JSON error responses.
  testApp.use((err, req, res, _next) => {
    const status = err.statusCode || 500;
    res.status(status).json({
      status: "error",
      error: { code: err.code || status, message: err.message }
    });
  });

  return testApp;
}

function signToken(admin) {
  return jwt.sign(
    { _id: admin._id, tokenVersion: admin.tokenVersion },
    JWT_SECRET_ADMIN,
    { expiresIn: "1h" }
  );
}

function asAdmin(token) {
  return { Authorization: `Bearer ${token}` };
}

// Raw-insert subcategories to bypass the heavy Level 1-4 hierarchy middleware.
async function insertSubcategory(_id, ancestorPath = [], fullCategoryId) {
  return Subcategory.collection.insertOne({
    _id,
    name: "Test Subcategory",
    slug: "test-subcategory",
    idAttribute: "TSC",
    materialId: new mongoose.Types.ObjectId(),
    genderId: new mongoose.Types.ObjectId(),
    itemId: new mongoose.Types.ObjectId(),
    categoryId: new mongoose.Types.ObjectId(),
    ancestorPath,
    level: ancestorPath.length ? 6 : 5,
    depth: ancestorPath.length,
    fullCategoryId: fullCategoryId || `G22-F-N-T-TSC-${Date.now()}`,
    hasPricingConfig: false,
    isActive: true
  });
}

async function seed() {
  await MetalPrice.create({
    metalType: "GOLD_22K",
    pricePerGram: 6000,
    source: "MANUAL"
  });

  const root = new mongoose.Types.ObjectId();
  const child = new mongoose.Types.ObjectId();
  await insertSubcategory(root, [], "G22-F-N-T-RNG");
  await insertSubcategory(child, [root], "G22-F-N-T-RNG-GRNG");

  await SubcategoryPricing.create({
    subcategoryId: root,
    pricingMode: "SUBCATEGORY_DYNAMIC",
    ratePolicy: { source: "AUTO" },
    weightBands: [
      { minGrams: 0, maxGrams: 5, ratePerGram: 6000, makingChargeMode: "PERCENT_OF_METAL", makingChargeValue: 15, wastagePercent: 5, flatAddOn: 0, label: "0-5g" },
      { minGrams: 5, maxGrams: 20, ratePerGram: 5900, makingChargeMode: "PERCENT_OF_METAL", makingChargeValue: 15, wastagePercent: 5, flatAddOn: 0, label: "5-20g" }
    ],
    rounding: { mode: "NEAREST_RUPEE", confirmed: false },
    confirmedDefaults: {
      makingCharges: false, wastage: false, gst: false,
      rateSource: false, weightBands: false, rounding: false
    }
  });

  const p1 = await Product.create({
    productTitle: "Ring 1",
    productSlug: "ring-1",
    skuNo: "RING1",
    subcategoryId: root,
    metalType: "GOLD_22K",
    grossWeight: 10,
    netWeight: 8,
    pricingMode: "SUBCATEGORY_DYNAMIC"
  });
  const p2 = await Product.create({
    productTitle: "Ring 2",
    productSlug: "ring-2",
    skuNo: "RING2",
    subcategoryId: root,
    metalType: "GOLD_22K",
    grossWeight: 10,
    netWeight: 8,
    pricingMode: "SUBCATEGORY_DYNAMIC"
  });

  return { root, child, p1, p2 };
}

beforeAll(async () => {
  mongod = await MongoMemoryServer.create();
  await mongoose.connect(mongod.getUri(), { dbName: "phase4-test" });
  app = buildApp();
});

afterAll(async () => {
  await mongoose.disconnect();
  if (mongod) await mongod.stop();
});

beforeEach(async () => {
  superAdmin = await Admin.create({
    name: "Super Admin",
    email: `super-${Date.now()}-${Math.random()}@example.com`,
    password: "not-a-real-hash",
    isSuperAdmin: true,
    tokenVersion: 0
  });
  superAdminToken = signToken(superAdmin);
  await seed();
});

afterEach(async () => {
  await Promise.all([
    Admin.deleteMany({}),
    Role.deleteMany({}),
    MetalPrice.deleteMany({}),
    SubcategoryPricing.deleteMany({}),
    Product.deleteMany({}),
    ProductVariant.deleteMany({}),
    RfidTag.deleteMany({}),
    InventoryNode.deleteMany({}),
    HotSwapPolicy.deleteMany({}),
    HotSwapEvent.deleteMany({}),
    Subcategory.collection.deleteMany({})
  ]);
});

describe("Phase 4 — pricing configurator: sample price across 3 modes", () => {
  it("computes SUBCATEGORY_DYNAMIC accurately", async () => {
    const res = await request(app)
      .post("/api/admin/pricing/preview")
      .set(asAdmin(superAdminToken))
      .send({
        netWeightGrams: 10,
        metalRatePerGram: 6000,
        mode: "SUBCATEGORY_DYNAMIC"
      });

    expect(res.status).toBe(200);
    expect(res.body.data.result.mode).toBe("SUBCATEGORY_DYNAMIC");
    // metalCost 60000 + making 9000 + wastage 3000 + gst 2160 = 74160
    expect(res.body.data.result.total).toBe(74160);
    expect(res.body.data.result.metalCost).toBe(60000);
    expect(res.body.data.result.makingCharge).toBe(9000);
    expect(res.body.data.result.wastage).toBe(3000);
  });

  it("computes WEIGHT_BAND_SLAB accurately", async () => {
    const res = await request(app)
      .post("/api/admin/pricing/preview")
      .set(asAdmin(superAdminToken))
      .send({
        netWeightGrams: 10,
        metalRatePerGram: 6000,
        mode: "WEIGHT_BAND_SLAB",
        config: {
          weightBands: [
            { minGrams: 0, maxGrams: 5, ratePerGram: 6000, makingChargeMode: "PERCENT_OF_METAL", makingChargeValue: 15, wastagePercent: 5 },
            { minGrams: 5, maxGrams: 20, ratePerGram: 5900, makingChargeMode: "PERCENT_OF_METAL", makingChargeValue: 15, wastagePercent: 5 }
          ],
          rounding: { mode: "NEAREST_RUPEE" }
        }
      });

    expect(res.status).toBe(200);
    expect(res.body.data.result.mode).toBe("WEIGHT_BAND_SLAB");
    // 10 * 5900 = 59000 + making 8850 + wastage 2950 + gst 2124 = 72924
    expect(res.body.data.result.total).toBe(72924);
  });

  it("computes STATIC_PRICE accurately", async () => {
    const res = await request(app)
      .post("/api/admin/pricing/preview")
      .set(asAdmin(superAdminToken))
      .send({
        netWeightGrams: 10,
        metalRatePerGram: 6000,
        mode: "STATIC_PRICE",
        config: { fixedMrp: 50000, rounding: { mode: "NEAREST_RUPEE" } }
      });

    expect(res.status).toBe(200);
    expect(res.body.data.result.mode).toBe("STATIC_PRICE");
    expect(res.body.data.result.total).toBe(50000);
  });

  it("applies UP_TO_RUPEE rounding", async () => {
    const res = await request(app)
      .post("/api/admin/pricing/preview")
      .set(asAdmin(superAdminToken))
      .send({
        netWeightGrams: 10,
        metalRatePerGram: 6000,
        mode: "STATIC_PRICE",
        config: { fixedMrp: 50000.45, rounding: { mode: "UP_TO_RUPEE" } }
      });

    expect(res.status).toBe(200);
    expect(res.body.data.result.total).toBe(50001);
  });

  it("rejects a sample weight with no matching band", async () => {
    const res = await request(app)
      .post("/api/admin/pricing/preview")
      .set(asAdmin(superAdminToken))
      .send({
        netWeightGrams: 50,
        metalRatePerGram: 6000,
        mode: "WEIGHT_BAND_SLAB",
        config: {
          weightBands: [{ minGrams: 0, maxGrams: 5, ratePerGram: 6000 }],
          rounding: { mode: "NEAREST_RUPEE" }
        }
      });

    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe("NO_MATCHING_BAND");
  });
});

describe("Phase 4 — weight bands validation", () => {
  it("rejects overlapping weight bands with 400 VALIDATION_ERROR", async () => {
    const res = await request(app)
      .put("/api/admin/pricing/weight-bands")
      .set(asAdmin(superAdminToken))
      .send({
        subcategoryId: String((await SubcategoryPricing.findOne()).subcategoryId),
        weightBands: [
          { minGrams: 0, maxGrams: 10, ratePerGram: 6000, label: "low" },
          { minGrams: 5, maxGrams: 15, ratePerGram: 5900, label: "overlap" }
        ]
      });

    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe("VALIDATION_ERROR");
    expect(res.body.error.message).toContain("overlap");
  });

  it("rejects minGrams >= maxGrams", async () => {
    const res = await request(app)
      .put("/api/admin/pricing/weight-bands")
      .set(asAdmin(superAdminToken))
      .send({
        subcategoryId: String((await SubcategoryPricing.findOne()).subcategoryId),
        weightBands: [
          { minGrams: 10, maxGrams: 5, ratePerGram: 6000, label: "bad" }
        ]
      });

    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe("VALIDATION_ERROR");
  });

  it("accepts valid non-overlapping sorted bands", async () => {
    const pricing = await SubcategoryPricing.findOne();
    const res = await request(app)
      .put("/api/admin/pricing/weight-bands")
      .set(asAdmin(superAdminToken))
      .send({
        subcategoryId: String(pricing.subcategoryId),
        weightBands: [
          { minGrams: 0, maxGrams: 5, ratePerGram: 6000, label: "low" },
          { minGrams: 5, maxGrams: 20, ratePerGram: 5900, label: "high" }
        ]
      });

    expect(res.status).toBe(200);
    expect(res.body.data.weightBands).toHaveLength(2);
  });

  it("GET weight-bands returns bands for a scope", async () => {
    const pricing = await SubcategoryPricing.findOne();
    const res = await request(app)
      .get("/api/admin/pricing/weight-bands")
      .set(asAdmin(superAdminToken))
      .query({ subcategoryId: String(pricing.subcategoryId) });

    expect(res.status).toBe(200);
    expect(Array.isArray(res.body.data.weightBands)).toBe(true);
    expect(res.body.data.weightBands).toHaveLength(2);
  });
});

describe("Phase 4 — impact preview", () => {
  it("reports the affected product count and before/after sample", async () => {
    const pricing = await SubcategoryPricing.findOne();
    const res = await request(app)
      .post("/api/admin/pricing/impact")
      .set(asAdmin(superAdminToken))
      .send({
        subcategoryId: String(pricing.subcategoryId),
        netWeightGrams: 10,
        metalRatePerGram: 6000,
        newConfig: {
          pricingMode: "WEIGHT_BAND_SLAB",
          weightBands: [
            { minGrams: 0, maxGrams: 5, ratePerGram: 6000, makingChargeMode: "PERCENT_OF_METAL", makingChargeValue: 15, wastagePercent: 5 },
            { minGrams: 5, maxGrams: 20, ratePerGram: 5900, makingChargeMode: "PERCENT_OF_METAL", makingChargeValue: 15, wastagePercent: 5 }
          ],
          rounding: { mode: "NEAREST_RUPEE" }
        }
      });

    expect(res.status).toBe(200);
    expect(res.body.data.affectedCount).toBe(2);
    expect(res.body.data.beforeSample.total).toBe(74160);
    expect(res.body.data.afterSample.total).toBe(72924);
    expect(res.body.data.sampleWeightGrams).toBe(10);
  });
});

describe("Phase 4 — confirm defaults", () => {
  it("tracks confirmedDefaults with confirmedBy and confirmedAt", async () => {
    const pricing = await SubcategoryPricing.findOne();
    const res = await request(app)
      .post("/api/admin/pricing/confirm-defaults")
      .set(asAdmin(superAdminToken))
      .send({
        subcategoryId: String(pricing.subcategoryId),
        confirmedBy: String(superAdmin._id)
      });

    expect(res.status).toBe(200);
    expect(res.body.data.confirmedDefaults.makingCharges).toBe(true);
    expect(res.body.data.confirmedDefaults.wastage).toBe(true);
    expect(res.body.data.confirmedDefaults.gst).toBe(true);
    expect(res.body.data.confirmedDefaults.rateSource).toBe(true);
    expect(res.body.data.confirmedDefaults.weightBands).toBe(true);
    expect(res.body.data.confirmedDefaults.rounding).toBe(true);
    expect(res.body.data.confirmedDefaults.confirmedBy).toBe(String(superAdmin._id));
    expect(res.body.data.confirmedDefaults.confirmedAt).toBeDefined();

    const updated = await SubcategoryPricing.findById(pricing._id);
    expect(updated.confirmedDefaults.confirmedBy.toString()).toBe(superAdmin._id.toString());
    expect(updated.confirmedDefaults.confirmedAt).toBeInstanceOf(Date);
  });
});

describe("Phase 4 — pricing config resolve", () => {
  it("resolves config by subcategory scope", async () => {
    const pricing = await SubcategoryPricing.findOne();
    const res = await request(app)
      .get("/api/admin/pricing/config")
      .set(asAdmin(superAdminToken))
      .query({ subcategoryId: String(pricing.subcategoryId) });

    expect(res.status).toBe(200);
    expect(res.body.data.source).toBe("subcategory");
    expect(res.body.data.config.pricingMode).toBe("SUBCATEGORY_DYNAMIC");
    expect(res.body.data.config.weightBands).toHaveLength(2);
  });
});

describe("Phase 4 — hot-swap policy resolution order", () => {
  let p1, catId, itemId;
  beforeEach(async () => {
    const s = await seedData();
    p1 = s.p1;
    catId = s.catId;
    itemId = s.itemId;
  });

  it("resolves PRODUCT > ITEM > CATEGORY > GLOBAL", async () => {
    const productRes = await resolveHotSwapPolicy({ productId: p1._id });
    expect(productRes.scope).toBe("PRODUCT");

    const itemRes = await resolveHotSwapPolicy({ itemId });
    expect(itemRes.scope).toBe("ITEM");

    const catRes = await resolveHotSwapPolicy({ categoryId: catId });
    expect(catRes.scope).toBe("CATEGORY");

    const globalRes = await resolveHotSwapPolicy({});
    expect(globalRes.scope).toBe("GLOBAL");

    // Product override wins over category when both are supplied.
    const both = await resolveHotSwapPolicy({ productId: p1._id, categoryId: catId });
    expect(both.scope).toBe("PRODUCT");
  });
});

describe("Phase 4 — hot-swap simulate actions", () => {
  let p1, origTag, sibTag, soldTag, lockedSibling;
  beforeEach(async () => {
    const s = await seedData();
    p1 = s.p1;
    origTag = s.origTag;
    sibTag = s.sibTag;
    soldTag = s.soldTag;
    lockedSibling = s.lockedSibling;
  });

  it("heavier sibling within tolerance -> DISPATCH_NO_CHARGE", async () => {
    const res = await request(app)
      .post("/api/admin/hot-swap/simulate")
      .set(asAdmin(superAdminToken))
      .send({
        originalTagId: String(origTag._id),
        siblingTagId: String(sibTag._id),
        originalWeightGrams: 10,
        siblingWeightGrams: 10.05,
        metalRatePerGram: 6000,
        productId: String(p1._id)
      });

    expect(res.status).toBe(200);
    expect(res.body.data.action).toBe("DISPATCH_NO_CHARGE");
    expect(res.body.data.refundAmount).toBe(0);
    expect(res.body.data.withinTolerance).toBe(true);
    expect(res.body.data.resolvedPolicy.scope).toBe("PRODUCT");
  });

  it("lighter sibling within tolerance -> REFUND_DELTA = delta * rate", async () => {
    const res = await request(app)
      .post("/api/admin/hot-swap/simulate")
      .set(asAdmin(superAdminToken))
      .send({
        originalTagId: String(origTag._id),
        siblingTagId: String(sibTag._id),
        originalWeightGrams: 10,
        siblingWeightGrams: 9.9,
        metalRatePerGram: 6000,
        productId: String(p1._id)
      });

    expect(res.status).toBe(200);
    expect(res.body.data.action).toBe("REFUND_DELTA");
    // delta 0.1g * 6000 = 600
    expect(res.body.data.refundAmount).toBe(600);
    expect(res.body.data.withinTolerance).toBe(true);
  });

  it("outside tolerance -> REQUIRE_APPROVAL", async () => {
    const res = await request(app)
      .post("/api/admin/hot-swap/simulate")
      .set(asAdmin(superAdminToken))
      .send({
        originalTagId: String(origTag._id),
        siblingTagId: String(sibTag._id),
        originalWeightGrams: 10,
        siblingWeightGrams: 10.5,
        metalRatePerGram: 6000,
        productId: String(p1._id)
      });

    expect(res.status).toBe(200);
    expect(res.body.data.action).toBe("REQUIRE_APPROVAL");
    expect(res.body.data.withinTolerance).toBe(false);
    expect(res.body.data.refundAmount).toBe(0);
  });

  it("rejects a missing / sold sibling", async () => {
    const res = await request(app)
      .post("/api/admin/hot-swap/simulate")
      .set(asAdmin(superAdminToken))
      .send({
        originalTagId: String(origTag._id),
        siblingTagId: String(soldTag._id),
        originalWeightGrams: 10,
        siblingWeightGrams: 9.9,
        metalRatePerGram: 6000,
        productId: String(p1._id)
      });

    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe("SIBLING_UNAVAILABLE");
  });

  it("rejects a sibling in a locked box", async () => {
    const res = await request(app)
      .post("/api/admin/hot-swap/simulate")
      .set(asAdmin(superAdminToken))
      .send({
        originalTagId: String(origTag._id),
        siblingTagId: String(lockedSibling._id),
        originalWeightGrams: 10,
        siblingWeightGrams: 9.9,
        metalRatePerGram: 6000,
        productId: String(p1._id)
      });

    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe("SIBLING_BOX_LOCKED");
  });
});

describe("Phase 4 — hot-swap events", () => {
  it("lists recorded hot-swap events", async () => {
    await HotSwapEvent.create({
      orderId: new mongoose.Types.ObjectId(),
      originalTag: new mongoose.Types.ObjectId(),
      siblingTag: new mongoose.Types.ObjectId(),
      originalWeightGrams: 10,
      siblingWeightGrams: 9.9,
      deltaGrams: -0.1,
      action: "REFUND_DELTA",
      refundAmount: 600,
      performedBy: superAdmin._id,
      status: "AUTO"
    });

    const res = await request(app)
      .get("/api/admin/hot-swap/events")
      .set(asAdmin(superAdminToken));

    expect(res.status).toBe(200);
    expect(Array.isArray(res.body.data.events)).toBe(true);
    expect(res.body.data.events.length).toBeGreaterThan(0);
  });
});

describe("Phase 4 — route permission validation", () => {
  it("passes validateRoutePermissions on the mounted app", () => {
    expect(() => validateRoutePermissions(app)).not.toThrow();
  });
});

// Re-seed helper used by the hot-swap describe blocks (isolated per test).
async function seedData() {
  await MetalPrice.deleteMany({});
  await SubcategoryPricing.deleteMany({});
  await Product.deleteMany({});
  await HotSwapPolicy.deleteMany({});
  await Subcategory.collection.deleteMany({});

  await MetalPrice.create({ metalType: "GOLD_22K", pricePerGram: 6000, source: "MANUAL" });

  const root = new mongoose.Types.ObjectId();
  const catId = new mongoose.Types.ObjectId();
  const itemId = new mongoose.Types.ObjectId();
  await insertSubcategory(root, []);

  await SubcategoryPricing.create({
    subcategoryId: root,
    pricingMode: "SUBCATEGORY_DYNAMIC",
    weightBands: [
      { minGrams: 0, maxGrams: 5, ratePerGram: 6000 },
      { minGrams: 5, maxGrams: 20, ratePerGram: 5900 }
    ],
    rounding: { mode: "NEAREST_RUPEE" }
  });

  const p1 = await Product.create({
    productTitle: "Ring X",
    productSlug: "ring-x",
    skuNo: "RINGX",
    subcategoryId: root,
    metalType: "GOLD_22K",
    grossWeight: 10,
    netWeight: 8,
    pricingMode: "SUBCATEGORY_DYNAMIC"
  });

  const box = await InventoryNode.create({
    role: "STORAGE", type: "BOX", name: "Box 1", boxNumber: 1,
    metalScope: "GOLD", holdsStock: true, auditState: "OPEN"
  });
  const lockedBox = await InventoryNode.create({
    role: "STORAGE", type: "BOX", name: "Box 2", boxNumber: 2,
    metalScope: "GOLD", holdsStock: true, auditState: "LOCKED"
  });

  const origTag = await RfidTag.create({
    rfidCode: "TAG-ORIG-X", product: p1._id, serialNumber: 1, status: "ACTIVE",
    currentNode: box._id, skuNo: "RINGX", grossWeight: 10, netWeight: 8
  });
  const sibTag = await RfidTag.create({
    rfidCode: "TAG-SIB-X", product: p1._id, serialNumber: 2, status: "ACTIVE",
    currentNode: box._id, skuNo: "RINGX", grossWeight: 10, netWeight: 7.9
  });
  const soldTag = await RfidTag.create({
    rfidCode: "TAG-SOLD-X", product: p1._id, serialNumber: 3, status: "SOLD",
    currentNode: box._id, skuNo: "RINGX"
  });
  const lockedSibling = await RfidTag.create({
    rfidCode: "TAG-LOCKED-X", product: p1._id, serialNumber: 4, status: "ACTIVE",
    currentNode: lockedBox._id, skuNo: "RINGX"
  });

  await HotSwapPolicy.create({
    scope: "GLOBAL", scopeId: null, tolerancePercent: 2, toleranceMg: 100,
    heavierAction: "DISPATCH_NO_CHARGE", lighterAction: "REFUND_DELTA", isActive: true
  });
  await HotSwapPolicy.create({
    scope: "CATEGORY", scopeId: catId, tolerancePercent: 2, toleranceMg: 100,
    heavierAction: "DISPATCH_NO_CHARGE", lighterAction: "REFUND_DELTA", isActive: true
  });
  await HotSwapPolicy.create({
    scope: "ITEM", scopeId: itemId, tolerancePercent: 2, toleranceMg: 100,
    heavierAction: "DISPATCH_NO_CHARGE", lighterAction: "REFUND_DELTA", isActive: true
  });
  await HotSwapPolicy.create({
    scope: "PRODUCT", scopeId: p1._id, tolerancePercent: 2, toleranceMg: 100,
    heavierAction: "DISPATCH_NO_CHARGE", lighterAction: "REFUND_DELTA", isActive: true
  });

  return { root, p1, catId, itemId, origTag, sibTag, soldTag, lockedSibling };
}
