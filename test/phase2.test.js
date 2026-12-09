/**
 * Phase 2 — Warehouse core & SKU-matched boxes (FEATURE_PLAN.md §6.2).
 *
 * Boots the real warehouse/inventory routers against a throwaway
 * mongodb-memory-server REPLICA SET so `postMovement()` transactions work.
 */

const express = require("express");
const jwt = require("jsonwebtoken");
const mongoose = require("mongoose");
const request = require("supertest");
const { MongoMemoryReplSet } = require("mongodb-memory-server");

// Models used directly by the routers/services.
require("../models/admin.model");
require("../models/role.model");
require("../models/user.model");
require("../models/category.model");
require("../models/subcategory.model");
require("../models/product.model");
require("../models/product_varient");
require("../models/product-sequence.model");
require("../models/inventory.model");
require("../models/rfid-tag.model");
require("../models/inventory-node.model");
require("../models/stock-balance.model");
require("../models/stock-movement.model");

const warehouseRoutes = require("../routes/warehouse.routes");
const inventoryRoutes = require("../routes/inventory.routes");
const warehouseService = require("../services/warehouse.service");
const stockMovementService = require("../services/stock-movement.service");
const { Product } = require("../models/product.model");
const ProductVariant = require("../models/product_varient");
const ProductSequence = require("../models/product-sequence.model");
const { InventoryNode } = require("../models/inventory-node.model");
const { StockBalance } = require("../models/stock-balance.model");
const { StockMovement } = require("../models/stock-movement.model");

const Admin = mongoose.model("Admin");
const JWT_SECRET_ADMIN =
  process.env.JWT_SECRET_ADMIN || "phase0-test-admin-secret";

let mongod;
let app;
let admin;
let token;

function buildApp() {
  const testApp = express();
  testApp.use(express.json());
  testApp.use(warehouseRoutes);
  testApp.use(inventoryRoutes);
  // Mirror index.js error shape so tests can assert status/message codes.
  testApp.use((err, req, res, _next) => {
    const status = err.statusCode || 500;
    res.status(status).json({
      status: "error",
      error: { code: status, message: err.message },
    });
  });
  return testApp;
}

function auth() {
  return { Authorization: `Bearer ${token}` };
}

let counter = 0;
function unique(prefix) {
  counter += 1;
  return `${prefix}-${Date.now()}-${counter}`;
}

async function makeProduct(overrides = {}) {
  return Product.create({
    productTitle: unique("Product"),
    productSlug: unique("product-slug"),
    skuNo: unique("SKU").toUpperCase(),
    subcategoryId: new mongoose.Types.ObjectId(),
    metalType: "GOLD_22K",
    netWeight: 1,
    grossWeight: 1.2,
    ...overrides,
  });
}

async function makeVariant(product, stock = 0) {
  return ProductVariant.create({
    productId: product._id,
    size: "Free",
    stock,
    netWeight: 1,
    grossWeight: 1.2,
  });
}

async function makeTree({ boxNumber = 101, sellableOnline = true, metalScope = "GOLD" } = {}) {
  const warehouse = await warehouseService.createNode({
    role: "STORAGE",
    type: "WAREHOUSE",
    code: unique("WH").toUpperCase(),
    name: "Main Warehouse",
    metalScope: "MIXED",
  });
  const zone = await warehouseService.createNode({
    role: "STORAGE",
    type: "ZONE",
    code: unique("ZONE").toUpperCase(),
    name: "Gold Vault",
    parent: warehouse._id,
    metalScope,
  });
  const box = await warehouseService.createNode({
    role: "STORAGE",
    type: "BOX",
    name: `Box ${boxNumber}`,
    boxNumber,
    parent: zone._id,
    metalScope,
    sellableOnline,
  });
  return { warehouse, zone, box };
}

async function receipt({ to, product, variant = null, quantity, reason = "seed" }) {
  return stockMovementService.postMovement({
    type: "RECEIPT",
    to,
    product,
    variant,
    quantity,
    reason,
  });
}

beforeAll(async () => {
  mongod = await MongoMemoryReplSet.create({
    replSet: { count: 1, storageEngine: "wiredTiger" },
  });
  await mongoose.connect(mongod.getUri(), { dbName: "phase2-test" });
  app = buildApp();
});

afterAll(async () => {
  await mongoose.disconnect();
  if (mongod) await mongod.stop();
});

beforeEach(async () => {
  admin = await Admin.create({
    name: "Phase 2 Super",
    email: unique("super") + "@example.com",
    password: "not-real",
    isSuperAdmin: true,
    isActive: true,
    tokenVersion: 0,
  });
  token = jwt.sign(
    { _id: admin._id, role: "admin", tokenVersion: admin.tokenVersion },
    JWT_SECRET_ADMIN,
    { expiresIn: "1h" }
  );
});

afterEach(async () => {
  await Promise.all([
    Admin.deleteMany({}),
    InventoryNode.deleteMany({}),
    StockBalance.deleteMany({}),
    // Append-only guards block model deletes; bypass for cleanup.
    StockMovement.collection.deleteMany({}),
    Product.deleteMany({}),
    ProductVariant.deleteMany({}),
    ProductSequence.deleteMany({}),
  ]);
});

describe("Phase 2 — Q13 BOX{n} creation and initial placement", () => {
  it("creates BOX14 from boxNumber 14 and posts INITIAL_PLACEMENT", async () => {
    const { warehouse, zone } = await makeTree({ boxNumber: 200 });

    // The SKU embeds the same box token.
    const { sku } = await ProductSequence.getAndIncrementSequence(
      new mongoose.Types.ObjectId(),
      14,
      "G22FNG"
    );
    expect(sku).toContain("BOX14");

    const product = await makeProduct({ skuNo: sku });
    const box = await warehouseService.assignCatalogHomeBox({
      product,
      boxNumber: 14,
      quantity: 1,
      actorId: admin._id,
      sellableOnline: true,
      parent: zone._id,
    });

    expect(box.code).toBe("BOX14");
    expect(box.boxNumber).toBe(14);
    expect(String(box.parent)).toBe(String(zone._id));

    const refreshed = await Product.findById(product._id);
    expect(refreshed.homeBoxNumber).toBe(14);
    expect(refreshed.homeBoxCode).toBe("BOX14");
    expect(String(refreshed.homeBox)).toBe(String(box._id));

    const balance = await StockBalance.findOne({
      node: box._id,
      product: product._id,
      variant: null,
    });
    expect(balance.quantity).toBe(1);

    const placement = await StockMovement.findOne({
      type: "INITIAL_PLACEMENT",
      to: box._id,
    });
    expect(placement).toBeTruthy();
    expect(placement.quantity).toBe(1);
  });

  it("resolves BOX14, BOX-14 and legacy aliases to the same node", async () => {
    const node = await warehouseService.createNode({
      role: "STORAGE",
      type: "BOX",
      name: "Legacy Gold Box",
      boxNumber: 14,
      metalScope: "GOLD",
      legacyCodes: ["BOX-G-014"],
    });

    expect(String((await warehouseService.resolveNodeByAlias("BOX14"))._id)).toBe(
      String(node._id)
    );
    expect(String((await warehouseService.resolveNodeByAlias("BOX-14"))._id)).toBe(
      String(node._id)
    );
    expect(
      String((await warehouseService.resolveNodeByAlias("BOX-G-014"))._id)
    ).toBe(String(node._id));

    const res = await request(app)
      .get("/api/admin/inventory/find")
      .query({ q: "BOX-14" })
      .set(auth());

    expect(res.status).toBe(200);
    expect(res.body.data.node.code).toBe("BOX14");
  });
});

describe("Phase 2 — box rules", () => {
  it("rejects a boxNumber change once the box holds stock", async () => {
    const { box } = await makeTree({ boxNumber: 300 });
    const product = await makeProduct();
    await receipt({ to: box._id, product: product._id, quantity: 2 });

    const res = await request(app)
      .patch(`/api/admin/inventory/nodes/${box._id}`)
      .set(auth())
      .send({ boxNumber: 301 });

    expect(res.status).toBe(409);
    expect(res.body.error.message).toBe("BOX_NUMBER_IMMUTABLE");

    const unchanged = await InventoryNode.findById(box._id);
    expect(unchanged.boxNumber).toBe(300);
    expect(unchanged.code).toBe("BOX300");
  });

  it("rejects deleting or deactivating a node with non-zero balance", async () => {
    const { box } = await makeTree({ boxNumber: 302 });
    const product = await makeProduct();
    await receipt({ to: box._id, product: product._id, quantity: 1 });

    const del = await request(app)
      .delete(`/api/admin/inventory/nodes/${box._id}`)
      .set(auth());
    expect(del.status).toBe(409);
    expect(del.body.error.message).toBe("NON_ZERO_BALANCE");

    const patch = await request(app)
      .patch(`/api/admin/inventory/nodes/${box._id}`)
      .set(auth())
      .send({ isActive: false });
    expect(patch.status).toBe(409);
    expect(patch.body.error.message).toBe("NON_ZERO_BALANCE");
  });
});

describe("Phase 2 — postMovement engine", () => {
  it("keeps Σ movements === balance.quantity across receipt/transfer/adjustment", async () => {
    const a = await makeTree({ boxNumber: 400, sellableOnline: true });
    const b = await makeTree({ boxNumber: 401, sellableOnline: false });
    const product = await makeProduct();

    await receipt({ to: a.box._id, product: product._id, quantity: 5 });

    await request(app)
      .post("/api/admin/inventory/transfers")
      .set(auth())
      .send({
        from: a.box._id,
        to: b.box._id,
        product: product._id,
        quantity: 2,
        reason: "move",
      })
      .expect(201);

    await request(app)
      .post("/api/admin/inventory/adjustments")
      .set(auth())
      .send({
        node: a.box._id,
        product: product._id,
        quantity: 1,
        direction: "OUT",
        reason: "correction",
      })
      .expect(201);

    await request(app)
      .post("/api/admin/inventory/adjustments")
      .set(auth())
      .send({
        node: b.box._id,
        product: product._id,
        quantity: 3,
        direction: "IN",
        reason: "correction",
      })
      .expect(201);

    const sourceBalance = await StockBalance.findOne({
      node: a.box._id,
      product: product._id,
      variant: null,
    });
    expect(sourceBalance.quantity).toBe(2);

    const destBalance = await StockBalance.findOne({
      node: b.box._id,
      product: product._id,
      variant: null,
    });
    expect(destBalance.quantity).toBe(5);

    for (const balance of [sourceBalance, destBalance]) {
      const signed = await stockMovementService.getSignedBalance(
        balance.node,
        balance.product,
        balance.variant
      );
      expect(signed).toBe(balance.quantity);
    }

    const res = await request(app)
      .post("/api/admin/inventory/reconcile")
      .set(auth())
      .send({});
    expect(res.status).toBe(200);
    expect(res.body.data.ok).toBe(true);
    expect(res.body.data.checked).toBeGreaterThanOrEqual(2);
    expect(res.body.data.mismatches).toEqual([]);
  });

  it("rejects a transfer above the source balance with INSUFFICIENT_STOCK", async () => {
    const a = await makeTree({ boxNumber: 402 });
    const b = await makeTree({ boxNumber: 403 });
    const product = await makeProduct();
    await receipt({ to: a.box._id, product: product._id, quantity: 1 });

    const res = await request(app)
      .post("/api/admin/inventory/transfers")
      .set(auth())
      .send({
        from: a.box._id,
        to: b.box._id,
        product: product._id,
        quantity: 5,
        reason: "too many",
      });

    expect(res.status).toBe(409);
    expect(res.body.error.message).toBe("INSUFFICIENT_STOCK");

    const balance = await StockBalance.findOne({
      node: a.box._id,
      product: product._id,
      variant: null,
    });
    expect(balance.quantity).toBe(1);
  });

  it("rejects SEALED and LOCKED boxes with BOX_SEALED / BOX_LOCKED", async () => {
    const { box } = await makeTree({ boxNumber: 404 });
    const product = await makeProduct();

    await InventoryNode.updateOne(
      { _id: box._id },
      { $set: { auditState: "SEALED" } }
    );

    const sealed = await request(app)
      .post("/api/admin/inventory/receipts")
      .set(auth())
      .send({ to: box._id, product: product._id, quantity: 1 });
    expect(sealed.status).toBe(409);
    expect(sealed.body.error.message).toBe("BOX_SEALED");

    await InventoryNode.updateOne(
      { _id: box._id },
      { $set: { auditState: "LOCKED", "lock.isLocked": true } }
    );

    const locked = await request(app)
      .post("/api/admin/inventory/receipts")
      .set(auth())
      .send({ to: box._id, product: product._id, quantity: 1 });
    expect(locked.status).toBe(409);
    expect(locked.body.error.message).toBe("BOX_LOCKED");
  });

  it("derives ProductVarient.stock from sellableOnline balances", async () => {
    const online = await makeTree({ boxNumber: 410, sellableOnline: true });
    const offline = await makeTree({ boxNumber: 411, sellableOnline: false });
    const product = await makeProduct();
    const variant = await makeVariant(product, 0);

    await receipt({
      to: online.box._id,
      product: product._id,
      variant: variant._id,
      quantity: 5,
    });

    expect((await ProductVariant.findById(variant._id)).stock).toBe(5);

    await request(app)
      .post("/api/admin/inventory/transfers")
      .set(auth())
      .send({
        from: online.box._id,
        to: offline.box._id,
        product: product._id,
        variant: variant._id,
        quantity: 2,
        reason: "move offline",
      })
      .expect(201);

    expect((await ProductVariant.findById(variant._id)).stock).toBe(3);
  });
});

describe("Phase 2 — node move and reconciliation", () => {
  it("rewrites subtree ancestors and pathLabel in one move", async () => {
    const a = await warehouseService.createNode({
      role: "STORAGE",
      type: "WAREHOUSE",
      code: unique("WHA").toUpperCase(),
      name: "Warehouse A",
    });
    const b = await warehouseService.createNode({
      role: "STORAGE",
      type: "WAREHOUSE",
      code: unique("WHB").toUpperCase(),
      name: "Warehouse B",
    });
    const zone = await warehouseService.createNode({
      role: "STORAGE",
      type: "ZONE",
      code: unique("ZONEM").toUpperCase(),
      name: "Move Zone",
      parent: a._id,
      metalScope: "GOLD",
    });
    const box = await warehouseService.createNode({
      role: "STORAGE",
      type: "BOX",
      name: "Moved Box",
      boxNumber: 500,
      parent: zone._id,
      metalScope: "GOLD",
    });

    const res = await request(app)
      .post(`/api/admin/inventory/nodes/${zone._id}/move`)
      .set(auth())
      .send({ parent: b._id });
    expect(res.status).toBe(200);

    const movedZone = await InventoryNode.findById(zone._id);
    const movedBox = await InventoryNode.findById(box._id);

    expect(String(movedZone.parent)).toBe(String(b._id));
    expect(movedZone.ancestors.map(String)).toEqual([String(b._id)]);
    expect(movedBox.ancestors.map(String)).toEqual([
      String(b._id),
      String(zone._id),
    ]);
    expect(movedBox.pathLabel).toContain("Warehouse B");
    expect(movedBox.pathLabel).toContain("Moved Box");
  });

  it("reports balance drift in the reconciliation report", async () => {
    const { box } = await makeTree({ boxNumber: 501 });
    const product = await makeProduct();
    await receipt({ to: box._id, product: product._id, quantity: 4 });

    // Simulate drift by editing the balance outside postMovement().
    await StockBalance.updateOne(
      { node: box._id, product: product._id, variant: null },
      { $set: { quantity: 9 } }
    );

    const drift = await request(app)
      .post("/api/admin/inventory/reconcile")
      .set(auth())
      .send({ node: box._id, product: product._id });
    expect(drift.status).toBe(200);
    expect(drift.body.data.ok).toBe(false);
    expect(drift.body.data.mismatches).toHaveLength(1);
    expect(drift.body.data.mismatches[0]).toMatchObject({
      balanceQuantity: 9,
      movementSum: 4,
      difference: 5,
    });

    await StockBalance.updateOne(
      { node: box._id, product: product._id, variant: null },
      { $set: { quantity: 4 } }
    );

    const clean = await request(app)
      .post("/api/admin/inventory/reconcile")
      .set(auth())
      .send({ node: box._id, product: product._id });
    expect(clean.body.data.ok).toBe(true);
    expect(clean.body.data.mismatches).toEqual([]);
  });
});
