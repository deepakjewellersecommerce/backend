#!/usr/bin/env node
/**
 * Idempotent warehouse migration (FEATURE_PLAN.md §2.2 B2).
 *
 * 1. Creates a BOX{n} InventoryNode for every distinct boxNumber found in
 *    ProductSequence or in an existing product SKU (`...BOX14...`).
 * 2. Backfills `homeBox` / `homeBoxNumber` / `homeBoxCode` on products.
 * 3. Migrates legacy Inventory rows into StockBalance + a RECEIPT movement
 *    (reference.kind = "MIGRATION") exactly once.
 *
 * Usage:
 *   node scripts/migrate-warehouse.js            # apply
 *   node scripts/migrate-warehouse.js --dry-run  # report only
 */

require("dotenv").config();
const mongoose = require("mongoose");

const Product = require("../models/product.model").Product;
const ProductVariant = require("../models/product_varient");
const ProductSequence = require("../models/product-sequence.model");
const Inventory = require("../models/inventory.model");
const { InventoryNode } = require("../models/inventory-node.model");
const { StockBalance } = require("../models/stock-balance.model");
const { StockMovement, MOVEMENT_TYPES } = require("../models/stock-movement.model");
const warehouseService = require("../services/warehouse.service");
const stockMovementService = require("../services/stock-movement.service");

const DRY_RUN = process.argv.includes("--dry-run");

function extractBoxNumber(...values) {
  for (const value of values) {
    if (value === null || value === undefined) continue;
    const match = String(value).toUpperCase().match(/BOX[\s\-_]*0*(\d+)/);
    if (match) return Number(match[1]);
  }
  return null;
}

async function collectBoxNumbers() {
  const numbers = new Set();

  const sequences = await ProductSequence.find({}).select("boxNumber").lean();
  for (const sequence of sequences) {
    if (Number.isInteger(sequence.boxNumber) && sequence.boxNumber > 0) {
      numbers.add(sequence.boxNumber);
    }
  }

  const products = await Product.find({}).select("skuNo homeBoxNumber").lean();
  for (const product of products) {
    const number =
      product.homeBoxNumber || extractBoxNumber(product.skuNo);
    if (Number.isInteger(number) && number > 0) numbers.add(number);
  }

  return numbers;
}

async function ensureBoxes(boxNumbers) {
  const created = [];
  const existing = [];

  for (const boxNumber of boxNumbers) {
    const found = await InventoryNode.findOne({
      type: "BOX",
      boxNumber,
    });
    if (found) {
      existing.push(boxNumber);
      continue;
    }
    if (DRY_RUN) {
      created.push(boxNumber);
      continue;
    }
    await warehouseService.resolveOrCreateBox(boxNumber, {
      name: `Box ${boxNumber}`,
      sellableOnline: true,
    });
    created.push(boxNumber);
  }

  return { created, existing };
}

async function backfillProducts() {
  const products = await Product.find({
    $or: [
      { homeBox: null },
      { homeBoxNumber: null },
      { homeBoxCode: null },
    ],
  });

  let updated = 0;
  for (const product of products) {
    const boxNumber =
      product.homeBoxNumber || extractBoxNumber(product.skuNo);
    if (!boxNumber) continue;

    const box = await InventoryNode.findOne({ type: "BOX", boxNumber });
    if (!box) continue;

    product.homeBox = box._id;
    product.homeBoxNumber = box.boxNumber;
    product.homeBoxCode = box.code;
    if (!DRY_RUN) await product.save();
    updated += 1;
  }

  return updated;
}

async function migrateLegacyInventory() {
  const rows = await Inventory.find({ currentStock: { $gt: 0 } });
  const migrated = [];
  const skipped = [];
  const unresolved = [];

  for (const row of rows) {
    const product = await Product.findById(row.product).select(
      "skuNo homeBoxNumber"
    );
    if (!product) {
      unresolved.push(String(row._id));
      continue;
    }

    const boxNumber =
      product.homeBoxNumber || extractBoxNumber(product.skuNo);
    if (!boxNumber) {
      unresolved.push(String(row._id));
      continue;
    }

    const box = await InventoryNode.findOne({ type: "BOX", boxNumber });
    if (!box) {
      unresolved.push(String(row._id));
      continue;
    }

    const alreadyMigrated = await StockMovement.findOne({
      "reference.kind": "MIGRATION",
      "reference.legacyInventoryId": row._id,
    }).lean();

    const existingBalance = await StockBalance.findOne({
      node: box._id,
      product: product._id,
      variant: row.variant || null,
    });

    if (alreadyMigrated || existingBalance) {
      skipped.push(String(row._id));
      continue;
    }

    if (DRY_RUN) {
      migrated.push({ inventory: String(row._id), boxNumber, quantity: row.currentStock });
      continue;
    }

    await stockMovementService.postMovement({
      type: MOVEMENT_TYPES.RECEIPT,
      to: box._id,
      product: product._id,
      variant: row.variant || null,
      quantity: row.currentStock,
      reason: "Legacy inventory migration",
      reference: { kind: "MIGRATION", legacyInventoryId: row._id },
      unitCost: row.costPrice,
    });

    migrated.push({ inventory: String(row._id), boxNumber, quantity: row.currentStock });
  }

  return { migrated, skipped, unresolved };
}

async function main() {
  const uri = process.env.MONGO_URI;
  if (!uri) {
    throw new Error("MONGO_URI is not set");
  }

  await mongoose.connect(uri, { serverSelectionTimeoutMS: 10000 });
  console.log(`[migrate-warehouse] connected${DRY_RUN ? " (dry run)" : ""}`);

  const boxNumbers = await collectBoxNumbers();
  const boxes = await ensureBoxes(boxNumbers);
  const productsUpdated = await backfillProducts();
  const inventory = await migrateLegacyInventory();

  console.log(
    JSON.stringify(
      {
        boxes: {
          discovered: Array.from(boxNumbers).sort((a, b) => a - b),
          created: boxes.created.sort((a, b) => a - b),
          existing: boxes.existing.sort((a, b) => a - b),
        },
        productsUpdated,
        inventory,
        dryRun: DRY_RUN,
      },
      null,
      2
    )
  );

  await mongoose.disconnect();
}

main().catch(async (error) => {
  console.error("[migrate-warehouse] failed:", error);
  try {
    await mongoose.disconnect();
  } catch (_) {
    /* ignore */
  }
  process.exit(1);
});
