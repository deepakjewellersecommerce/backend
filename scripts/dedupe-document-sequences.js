/**
 * Merges duplicate counter rows in documentsequences, which stop the unique
 * indexes from being built (and so stop numbering). Keeps the highest number.
 *
 * Dry run by default; `--execute` deletes the extra rows and builds the indexes.
 * Numbers already issued twice on passes or invoices are not changed.
 * Conflicts it cannot merge are reported, and then nothing is changed.
 */
const mongoose = require("mongoose");
const DocumentSequence = require("../models/document-sequence.model");

// Gate-pass rows are identified by `key`; invoice rows by the four fields.
const identity = (row) =>
  JSON.stringify(row.key ? [row.key] : [row.docType, row.series, row.fiscalYear, row.branch]);

async function dedupe({ execute = false } = {}) {
  const groups = new Map();
  const rows = await DocumentSequence.collection.find().sort({ nextNumber: -1 }).toArray();
  for (const row of rows) groups.set(identity(row), [...(groups.get(identity(row)) || []), row]);

  const duplicates = [...groups.values()]
    .filter((group) => group.length > 1)
    .map(([keep, ...drop]) => ({ keep, drop }));

  // Rows with different keys can still collide on the four-field index (two gate-pass
  // years do). Merging would lose a series, so report them and change nothing.
  const slots = new Map();
  for (const [keep] of groups.values()) {
    const fields = [keep.docType, keep.series, keep.fiscalYear, keep.branch];
    if (fields.every((value) => value === undefined)) continue; // not in the sparse index
    const slot = JSON.stringify(fields);
    slots.set(slot, [...(slots.get(slot) || []), keep]);
  }
  const conflicts = [...slots.values()].filter((rows) => rows.length > 1);

  if (execute && conflicts.length === 0) {
    const ids = duplicates.flatMap((d) => d.drop.map((row) => row._id));
    await DocumentSequence.collection.deleteMany({ _id: { $in: ids } });
    await DocumentSequence.createIndexes();
  }
  return { duplicates, conflicts };
}

module.exports = { dedupe };

if (require.main === module) {
  require("dotenv").config();
  const execute = process.argv.includes("--execute");
  (async () => {
    // No automatic index or collection creation: a dry run must not write.
    await mongoose.connect(process.env.MONGO_URI, { autoIndex: false, autoCreate: false });
    const { duplicates, conflicts } = await dedupe({ execute });
    for (const { keep, drop } of duplicates) {
      console.log(`${identity(keep)}: keep ${keep.nextNumber}, remove ${drop.map((r) => r.nextNumber).join(", ")}`);
    }
    for (const rows of conflicts) {
      console.log(`CONFLICT, fix by hand: ${rows.map(identity).join(" and ")} share one unique-index slot.`);
    }
    const done = execute && conflicts.length === 0;
    console.log(`${duplicates.length} duplicated counter(s), ${conflicts.length} conflict(s). ${done ? "Cleaned." : "Nothing changed."}`);
    await mongoose.disconnect();
    if (conflicts.length) process.exitCode = 1;
  })().catch((error) => {
    console.error(error.message);
    process.exit(1);
  });
}
