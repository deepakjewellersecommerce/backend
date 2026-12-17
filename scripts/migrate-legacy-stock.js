#!/usr/bin/env node
/**
 * Legacy Inventory -> warehouse ledger migration.
 *
 * Source: `Inventory` rows with currentStock > 0 (the collection behind the
 * analytics "stock" card). Target: one INITIAL_PLACEMENT movement per row into
 * the product's home box (BOX{n}), posted through stockMovementService.postMovement
 * so the StockBalance and immutable StockMovement are written atomically.
 *
 * Dry run by default. Writes only with --execute.
 *   node scripts/migrate-legacy-stock.js            # report only
 *   node scripts/migrate-legacy-stock.js --execute  # write
 *
 * This file must not connect or read .env at load time: tests require it.
 */

const mongoose = require("mongoose");
const Inventory = require("../models/inventory.model");
const { Product } = require("../models/product.model");
const ProductVariant = require("../models/product_varient");
const { InventoryNode, NODE_TYPES, AUDIT_STATES } = require("../models/inventory-node.model");
const { StockMovement, MOVEMENT_TYPES } = require("../models/stock-movement.model");
const stockMovementService = require("../services/stock-movement.service");

const REASON = "LEGACY_MIGRATION";
const KIND = "LEGACY_MIGRATION";
// Written by scripts/migrate-warehouse.js; those rows count as already migrated.
const PRIOR_KINDS = [KIND, "MIGRATION"];

function extractBoxNumber(sku) {
  const match = String(sku || "").toUpperCase().match(/BOX[\s\-_]*0*(\d+)/);
  return match ? Number(match[1]) : null;
}

function idempotencyKeyFor(inventoryId) {
  return `legacy-stock:${inventoryId}`;
}

function sumBy(items, field) {
  return items.reduce((total, item) => total + (item[field] || 0), 0);
}

function indexById(docs) {
  return new Map(docs.map((doc) => [String(doc._id), doc]));
}

function boxBlocker(box, variantId) {
  if (box.lock && box.lock.isLocked) return "BOX_LOCKED";
  if (box.auditState === AUDIT_STATES.LOCKED) return "BOX_LOCKED";
  if (box.auditState === AUDIT_STATES.SEALED) return "BOX_SEALED";
  // Variant stock is re-derived from sellableOnline balances; a non-sellable
  // box would zero the storefront stock, so it is blocked for variant rows.
  if (variantId && !box.sellableOnline) return "BOX_NOT_SELLABLE";
  return null;
}

function resolveBoxNumber(product, variant) {
  return (
    (variant && variant.homeBoxNumber) ||
    product.homeBoxNumber ||
    extractBoxNumber(product.skuNo) ||
    null
  );
}

function classify(row, ctx) {
  const base = {
    inventoryId: row._id,
    product: row.product,
    variant: row.variant || null,
    quantity: row.currentStock,
  };

  const prior = ctx.priorByRow.get(String(row._id));
  if (prior) {
    return { bucket: "alreadyMigrated", item: { ...base, migratedQuantity: prior.quantity } };
  }

  const product = ctx.products.get(String(row.product));
  if (!product) return { bucket: "unplaceable", item: { ...base, reason: "PRODUCT_NOT_FOUND" } };

  const variant = row.variant ? ctx.variants.get(String(row.variant)) : null;
  if (row.variant && !variant) {
    return { bucket: "unplaceable", item: { ...base, reason: "VARIANT_NOT_FOUND" } };
  }

  const boxNumber = resolveBoxNumber(product, variant);
  if (!boxNumber) return { bucket: "unplaceable", item: { ...base, reason: "NO_BOXNUMBER" } };

  const box = ctx.boxes.get(boxNumber);
  if (!box) return { bucket: "needsBox", item: { ...base, boxNumber, reason: "BOX_MISSING" } };

  const blocker = boxBlocker(box, row.variant);
  if (blocker) {
    return { bucket: "blocked", item: { ...base, boxNumber, boxId: box._id, reason: blocker } };
  }

  return {
    bucket: "placeable",
    item: {
      ...base,
      boxNumber,
      boxId: box._id,
      idempotencyKey: idempotencyKeyFor(row._id),
    },
  };
}

async function loadContext(rows) {
  const productIds = [...new Set(rows.map((r) => String(r.product)))];
  const variantIds = rows.filter((r) => r.variant).map((r) => r.variant);
  const rowIds = rows.map((r) => r._id);

  const [products, variants, boxes, priorMovements] = await Promise.all([
    Product.find({ _id: { $in: productIds } }).select("skuNo homeBoxNumber").lean(),
    ProductVariant.find({ _id: { $in: variantIds } }).select("homeBoxNumber").lean(),
    InventoryNode.find({ type: NODE_TYPES.BOX }).lean(),
    StockMovement.find({
      "reference.kind": { $in: PRIOR_KINDS },
      "reference.legacyInventoryId": { $in: rowIds },
    })
      .select("reference quantity")
      .lean(),
  ]);

  const boxesByNumber = new Map(boxes.map((b) => [b.boxNumber, b]));
  const priorByRow = new Map();
  for (const m of priorMovements) {
    priorByRow.set(String(m.reference.legacyInventoryId), m);
  }

  return {
    products: indexById(products),
    variants: indexById(variants),
    boxes: boxesByNumber,
    priorByRow,
  };
}

/**
 * Read-only. Classifies every legacy row with currentStock > 0 into exactly one bucket.
 */
async function plan() {
  const rows = await Inventory.find({ currentStock: { $gt: 0 } }).lean();
  const ctx = await loadContext(rows);

  const buckets = { placeable: [], alreadyMigrated: [], needsBox: [], blocked: [], unplaceable: [] };
  for (const row of rows) {
    const { bucket, item } = classify(row, ctx);
    buckets[bucket].push(item);
  }

  const openItems = [...buckets.needsBox, ...buckets.blocked, ...buckets.unplaceable];
  const legacyUnits = sumBy(rows, "currentStock");
  const explainedUnits = sumBy(buckets.placeable, "quantity") + sumBy(buckets.alreadyMigrated, "quantity");
  const openUnits = sumBy(openItems, "quantity");

  return {
    ...buckets,
    totals: {
      rows: rows.length,
      legacyUnits,
      availableUnits: sumBy(rows, "availableStock"),
      placeableUnits: sumBy(buckets.placeable, "quantity"),
      alreadyMigratedUnits: sumBy(buckets.alreadyMigrated, "quantity"),
      needsBoxUnits: sumBy(buckets.needsBox, "quantity"),
      blockedUnits: sumBy(buckets.blocked, "quantity"),
      unplaceableUnits: sumBy(buckets.unplaceable, "quantity"),
      diff: legacyUnits - (explainedUnits + openUnits),
    },
  };
}

async function alreadyPosted(inventoryId, idempotencyKey, session) {
  const found = await StockMovement.findOne({
    $or: [
      { "reference.idempotencyKey": idempotencyKey },
      { "reference.kind": { $in: PRIOR_KINDS }, "reference.legacyInventoryId": inventoryId },
    ],
  })
    .session(session)
    .lean();
  return Boolean(found);
}

async function postOne(item) {
  const session = await mongoose.startSession();
  try {
    let skipped = false;
    await session.withTransaction(async () => {
      if (await alreadyPosted(item.inventoryId, item.idempotencyKey, session)) {
        skipped = true;
        return;
      }
      await stockMovementService.postMovement(
        {
          type: MOVEMENT_TYPES.INITIAL_PLACEMENT,
          to: item.boxId,
          product: item.product,
          variant: item.variant,
          quantity: item.quantity,
          reason: REASON,
          reference: {
            kind: KIND,
            idempotencyKey: item.idempotencyKey,
            legacyInventoryId: item.inventoryId,
            legacyQuantity: item.quantity,
          },
        },
        { session }
      );
    });
    return skipped ? "skipped" : "written";
  } finally {
    await session.endSession();
  }
}

/**
 * Writes only the placeable rows of a plan. Each row is its own transaction;
 * a failure is recorded and does not stop the others.
 */
async function execute(planResult) {
  const result = { written: [], skipped: [], failed: [] };
  for (const item of planResult.placeable) {
    try {
      const outcome = await postOne(item);
      result[outcome === "written" ? "written" : "skipped"].push(String(item.inventoryId));
    } catch (error) {
      result.failed.push({ inventoryId: String(item.inventoryId), error: error.message });
    }
  }
  return result;
}

/**
 * Checks, after execute(), that every legacy unit is explained: a matching
 * migration movement, a prior migration, or an open bucket with a reason.
 */
async function reconcile(planResult) {
  const placeableIds = planResult.placeable.map((i) => i.inventoryId);
  const movements = await StockMovement.find({
    "reference.kind": KIND,
    "reference.legacyInventoryId": { $in: placeableIds },
  })
    .select("reference quantity")
    .lean();
  const movementByRow = new Map(
    movements.map((m) => [String(m.reference.legacyInventoryId), m])
  );

  const unexplainedRows = [];
  for (const item of planResult.placeable) {
    const m = movementByRow.get(String(item.inventoryId));
    if (!m) unexplainedRows.push({ inventoryId: String(item.inventoryId), reason: "NO_MOVEMENT" });
    else if (m.quantity !== item.quantity) {
      unexplainedRows.push({ inventoryId: String(item.inventoryId), reason: "QTY_MISMATCH" });
    }
  }
  for (const item of planResult.alreadyMigrated) {
    if (item.migratedQuantity !== item.quantity) {
      unexplainedRows.push({ inventoryId: String(item.inventoryId), reason: "DRIFT_SINCE_MIGRATION" });
    }
  }

  const { totals } = planResult;
  const explainedUnits = sumBy(planResult.placeable, "quantity") + totals.alreadyMigratedUnits;
  const openUnits =
    totals.needsBoxUnits + totals.blockedUnits + totals.unplaceableUnits;
  const diff = totals.legacyUnits - (explainedUnits + openUnits);

  const ledger = await stockMovementService.reconcile();

  return {
    ok: unexplainedRows.length === 0 && diff === 0 && ledger.ok,
    unexplainedRows,
    legacyUnits: totals.legacyUnits,
    explainedUnits,
    openUnits,
    diff,
    ledger: { ok: ledger.ok, checked: ledger.checked, mismatches: ledger.mismatches },
  };
}

async function main(argv) {
  require("dotenv").config();
  const shouldExecute = argv.includes("--execute");
  const uri = process.env.MONGO_URI;
  if (!uri) throw new Error("MONGO_URI is not set");

  await mongoose.connect(uri, { serverSelectionTimeoutMS: 10000 });
  try {
    const planResult = await plan();
    console.log(JSON.stringify({ mode: shouldExecute ? "EXECUTE" : "DRY_RUN", plan: planResult }, null, 2));
    if (!shouldExecute) {
      console.log("Dry run: nothing written. Re-run with --execute to write.");
      return;
    }
    const executed = await execute(planResult);
    const report = await reconcile(planResult);
    console.log(JSON.stringify({ executed, reconciliation: report }, null, 2));
    if (!report.ok) process.exitCode = 1;
  } finally {
    await mongoose.disconnect();
  }
}

module.exports = { plan, execute, reconcile, REASON, KIND };

if (require.main === module) {
  main(process.argv.slice(2)).catch((error) => {
    console.error("[migrate-legacy-stock] failed:", error);
    process.exit(1);
  });
}
