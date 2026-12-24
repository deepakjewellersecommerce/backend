/**
 * Drop the old unique index on user_carts "products.productId".
 *
 * It let only one cart be empty and only one cart hold a given product, so new
 * signups failed. Removing `unique` from the model does not drop it. Run this
 * AFTER deploying the new model: old code recreates the index when it starts.
 *
 * Usage:
 *   node scripts/drop-cart-product-index.js
 *   node scripts/drop-cart-product-index.js --execute
 */

"use strict";

// The cart model is not required: connecting with it loaded would build indexes, even in a dry run.
const mongoose = require("mongoose");

const COLLECTION = "user_carts";

async function dropIndex(db, execute) {
  const carts = db.collection(COLLECTION);
  let indexes;
  try {
    indexes = await carts.indexes();
  } catch (error) {
    if (error.codeName !== "NamespaceNotFound") throw error;
    indexes = [];
  }
  const target = indexes.find(
    (index) => index.unique && JSON.stringify(index.key) === '{"products.productId":1}'
  );
  if (target && execute) await carts.dropIndex(target.name);
  return { found: target?.name ?? null, dropped: Boolean(target && execute) };
}

async function main(argv) {
  require("dotenv").config();
  const execute = argv.includes("--execute");
  const uri = process.env.MONGO_URI;
  if (!uri) throw new Error("MONGO_URI is not set");

  await mongoose.connect(uri, { serverSelectionTimeoutMS: 10000 });
  try {
    const { db } = mongoose.connection;
    // Printed before anything is dropped, so a wrong target is visible.
    console.log(`Host: ${mongoose.connection.host}. Database: ${db.databaseName}. Mode: ${execute ? "EXECUTE" : "DRY RUN"}`);
    const result = await dropIndex(db, execute);
    if (!result.found) console.log("No unique index on products.productId. Nothing to do.");
    else if (result.dropped) console.log(`Dropped index ${result.found}.`);
    else console.log(`Would drop index ${result.found}. Re-run with --execute.`);
  } finally {
    await mongoose.disconnect();
  }
}

module.exports = { dropIndex, COLLECTION };

if (require.main === module) {
  main(process.argv.slice(2)).catch((error) => {
    console.error("[drop-cart-product-index] failed:", error);
    process.exit(1);
  });
}
