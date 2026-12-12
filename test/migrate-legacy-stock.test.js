/**
 * Legacy Inventory -> warehouse ledger migration (scripts/migrate-legacy-stock.js).
 *
 * Runs only against a throwaway mongodb-memory-server REPLICA SET (postMovement
 * needs transactions). The script is required as a module; its CLI never runs
 * here, and it never reads backend/.env.
 */

const mongoose = require("mongoose");
const { MongoMemoryReplSet } = require("mongodb-memory-server");

// Product's pre-save hooks populate these; register them as phase2.test.js does.
require("../models/category.model");
require("../models/subcategory.model");
const { Product } = require("../models/product.model");
const ProductVariant = require("../models/product_varient");
const Inventory = require("../models/inventory.model");
const { InventoryNode } = require("../models/inventory-node.model");
const { StockBalance } = require("../models/stock-balance.model");
const { StockMovement } = require("../models/stock-movement.model");
const stockMovementService = require("../services/stock-movement.service");
const {
  plan,
  execute,
  reconcile,
} = require("../scripts/migrate-legacy-stock");

let mongod;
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

async function makeBox(boxNumber, overrides = {}) {
  return InventoryNode.create({
    role: "STORAGE",
    type: "BOX",
    name: `Box ${boxNumber}`,
    boxNumber,
    sellableOnline: true,
    ...overrides,
  });
}

async function makeLegacyRow({ product, variant = null, currentStock, reservedStock = 0 }) {
  return Inventory.create({
    product: product._id,
    variant: variant ? variant._id : null,
    currentStock,
    reservedStock,
  });
}

async function counts() {
  return {
    movements: await StockMovement.countDocuments({}),
    balances: await StockBalance.countDocuments({}),
  };
}

async function balanceQty(box, product, variant = null) {
  const row = await StockBalance.findOne({
    node: box._id,
    product: product._id,
    variant: variant ? variant._id : null,
  }).lean();
  return row ? row.quantity : 0;
}

beforeAll(async () => {
  mongod = await MongoMemoryReplSet.create({
    replSet: { count: 1, storageEngine: "wiredTiger" },
  });
  await mongoose.connect(mongod.getUri(), { dbName: "migrate-legacy-stock-test" });
});

afterAll(async () => {
  await mongoose.disconnect();
  if (mongod) await mongod.stop();
});

afterEach(async () => {
  await Promise.all([
    Inventory.deleteMany({}),
    InventoryNode.deleteMany({}),
    StockBalance.deleteMany({}),
    // Append-only guards block model deletes; bypass for cleanup.
    StockMovement.collection.deleteMany({}),
    Product.deleteMany({}),
    ProductVariant.deleteMany({}),
  ]);
});

describe("migrate-legacy-stock: dry run", () => {
  it("plan() writes nothing", async () => {
    const box = await makeBox(101);
    const product = await makeProduct({ homeBoxNumber: 101 });
    const variant = await makeVariant(product, 0);
    await makeLegacyRow({ product, variant, currentStock: 5 });

    const before = await counts();
    const result = await plan();

    expect(result.placeable).toHaveLength(1);
    expect(await counts()).toEqual(before);
    const reloaded = await ProductVariant.findById(variant._id).lean();
    expect(reloaded.stock).toBe(0);
    expect(box).toBeTruthy();
  });
});

describe("migrate-legacy-stock: execute", () => {
  it("creates balances and movements that match legacy totals", async () => {
    const boxA = await makeBox(101);
    const boxB = await makeBox(102);
    const productA = await makeProduct({ homeBoxNumber: 101 });
    const variantA = await makeVariant(productA, 0);
    const productB = await makeProduct({ homeBoxNumber: 102 });
    await makeLegacyRow({ product: productA, variant: variantA, currentStock: 5 });
    await makeLegacyRow({ product: productB, currentStock: 7 });

    const p = await plan();
    expect(p.totals.legacyUnits).toBe(12);
    expect(p.totals.placeableUnits).toBe(12);

    const result = await execute(p);
    expect(result.failed).toEqual([]);
    expect(result.written).toHaveLength(2);

    expect(await balanceQty(boxA, productA, variantA)).toBe(5);
    expect(await balanceQty(boxB, productB)).toBe(7);

    const movements = await StockMovement.find({}).lean();
    expect(movements).toHaveLength(2);
    for (const m of movements) {
      expect(m.type).toBe("INITIAL_PLACEMENT");
      expect(m.reason).toBe("LEGACY_MIGRATION");
      expect(m.reference.kind).toBe("LEGACY_MIGRATION");
    }
    expect(movements.reduce((sum, m) => sum + m.quantity, 0)).toBe(12);

    const variantAfter = await ProductVariant.findById(variantA._id).lean();
    expect(variantAfter.stock).toBe(5);
  });

  it("is idempotent: re-running never duplicates movements or balances", async () => {
    const box = await makeBox(201);
    const product = await makeProduct({ homeBoxNumber: 201 });
    await makeLegacyRow({ product, currentStock: 4 });

    const first = await plan();
    await execute(first);
    const afterFirst = await counts();

    // Same (stale) plan executed again: skipped by the idempotency key.
    const replay = await execute(first);
    expect(replay.written).toEqual([]);
    expect(await counts()).toEqual(afterFirst);

    // Fresh plan: the row is now explained by the existing movement.
    const second = await plan();
    expect(second.placeable).toEqual([]);
    expect(second.alreadyMigrated).toHaveLength(1);
    const again = await execute(second);
    expect(again.written).toEqual([]);
    expect(await counts()).toEqual(afterFirst);
    expect(await balanceQty(box, product)).toBe(4);
  });

  it("treats rows already migrated by scripts/migrate-warehouse.js as explained", async () => {
    const box = await makeBox(301);
    const product = await makeProduct({ homeBoxNumber: 301 });
    const row = await makeLegacyRow({ product, currentStock: 3 });
    await stockMovementService.postMovement({
      type: "RECEIPT",
      to: box._id,
      product: product._id,
      quantity: 3,
      reason: "Legacy inventory migration",
      reference: { kind: "MIGRATION", legacyInventoryId: row._id },
    });
    const before = await counts();

    const p = await plan();
    expect(p.placeable).toEqual([]);
    expect(p.alreadyMigrated).toHaveLength(1);
    await execute(p);
    expect(await counts()).toEqual(before);
  });
});

describe("migrate-legacy-stock: open buckets", () => {
  it("routes rows whose box does not exist to needsBox and writes nothing for them", async () => {
    const product = await makeProduct({ homeBoxNumber: 555 });
    await makeLegacyRow({ product, currentStock: 9 });

    const p = await plan();
    expect(p.placeable).toEqual([]);
    expect(p.needsBox).toHaveLength(1);
    expect(p.needsBox[0].boxNumber).toBe(555);

    await execute(p);
    expect(await StockMovement.countDocuments({})).toBe(0);
    expect(await StockBalance.countDocuments({})).toBe(0);
    expect(await InventoryNode.countDocuments({ boxNumber: 555 })).toBe(0);
  });

  it("routes rows without any box number to unplaceable", async () => {
    const product = await makeProduct({ homeBoxNumber: null, skuNo: "NOBOXSKU" });
    await makeLegacyRow({ product, currentStock: 2 });

    const p = await plan();
    expect(p.unplaceable).toHaveLength(1);
    expect(p.unplaceable[0].reason).toBe("NO_BOXNUMBER");
  });

  it("blocks sealed boxes and non-sellable boxes for variant stock, writing nothing", async () => {
    await makeBox(401, { auditState: "SEALED" });
    await makeBox(402, { sellableOnline: false });
    const productSealed = await makeProduct({ homeBoxNumber: 401 });
    const variantSealed = await makeVariant(productSealed, 0);
    const productHidden = await makeProduct({ homeBoxNumber: 402 });
    const variantHidden = await makeVariant(productHidden, 0);
    await makeLegacyRow({ product: productSealed, variant: variantSealed, currentStock: 1 });
    await makeLegacyRow({ product: productHidden, variant: variantHidden, currentStock: 1 });

    const p = await plan();
    const reasons = p.blocked.map((b) => b.reason).sort();
    expect(reasons).toEqual(["BOX_NOT_SELLABLE", "BOX_SEALED"]);

    await execute(p);
    expect(await StockMovement.countDocuments({})).toBe(0);
  });
});

describe("migrate-legacy-stock: reconciliation", () => {
  it("reports zero unexplained rows and zero difference after execute", async () => {
    await makeBox(501);
    const product = await makeProduct({ homeBoxNumber: 501 });
    const variant = await makeVariant(product, 0);
    await makeLegacyRow({ product, variant, currentStock: 6 });
    await makeLegacyRow({ product: await makeProduct({ homeBoxNumber: 999 }), currentStock: 2 });

    const p = await plan();
    expect(p.totals.diff).toBe(0);
    await execute(p);

    const report = await reconcile(p);
    expect(report.unexplainedRows).toEqual([]);
    expect(report.diff).toBe(0);
    expect(report.ledger.ok).toBe(true);
    expect(report.ok).toBe(true);
  });
});
