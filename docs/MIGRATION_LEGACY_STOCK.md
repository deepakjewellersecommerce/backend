# Legacy stock to warehouse ledger migration

Script: `scripts/migrate-legacy-stock.js`
Tests: `test/migrate-legacy-stock.test.js` (mongodb-memory-server, never a real database)

## What it moves

- **Source:** the `Inventory` collection, rows with `currentStock > 0`. This is the collection behind the analytics stock card (the card sums `availableStock`).
- **Quantity migrated:** `currentStock` (on hand). `reservedStock` is not carried over. See open decision 1.
- **Target:** one `INITIAL_PLACEMENT` movement per row, `reason: "LEGACY_MIGRATION"`, posted through `stockMovementService.postMovement`. That call writes the immutable `StockMovement` and the `StockBalance` in one transaction.
- **Box:** `variant.homeBoxNumber`, then `product.homeBoxNumber`, then the `BOX<n>` token in `product.skuNo`. The box is the `InventoryNode` with `type: BOX` and that `boxNumber`.
- **Idempotency:** each movement carries `reference.idempotencyKey = legacy-stock:<inventoryId>`. Re-running never posts a second movement for the same row.

Note: `ProductVarient` has no `availableStock` field. Its `stock` is derived from balances by `postMovement`, so it is not a migration source.

## Buckets

Every row with `currentStock > 0` lands in exactly one bucket:

| Bucket | Meaning | What happens |
|---|---|---|
| `placeable` | Box exists, is movable, and (for variant rows) is `sellableOnline` | Written by `--execute` |
| `alreadyMigrated` | A prior movement already explains the row: `LEGACY_MIGRATION`, or `MIGRATION` from `scripts/migrate-warehouse.js` | Not written again. Flagged if the legacy quantity has drifted |
| `needsBox` | No `BOX<n>` node for the number (`BOX_MISSING`) | Nothing written. The script never creates boxes |
| `blocked` | Box is `SEALED` or `LOCKED`, or a variant row targets a box that is not `sellableOnline` | Nothing written |
| `unplaceable` | No box number on the variant or product, or the product or variant is missing | Nothing written |

The `sellableOnline` rule exists because `postMovement` re-derives `ProductVarient.stock` from sellable boxes. Placing a variant into a non-sellable box would set its storefront stock to 0.

## Running it

Run from `backend/`. The CLI reads `MONGO_URI` from `.env`. Only run it against a copy of production first (see below).

1. **Dry run (default, writes nothing):**
   ```bash
   node scripts/migrate-legacy-stock.js
   ```
   Prints the plan as JSON: each bucket's items, and `totals`.
2. **Review the report** (checklist):
   - `totals.diff` must be `0`. It is legacy units minus (explained + open units). A non-zero value is a classification bug.
   - `needsBox`: create or fix each missing box, then re-run the dry run. Do not create boxes just to clear the list.
   - `blocked`: decide per box. Unseal or unlock it, or make it sellable, then re-run.
   - `unplaceable`: set a `homeBoxNumber` on the product or variant, then re-run.
   - `alreadyMigrated` with `DRIFT_SINCE_MIGRATION` in reconciliation: the legacy quantity changed after a prior migration. Decide manually.
3. **Execute:**
   ```bash
   node scripts/migrate-legacy-stock.js --execute
   ```
   Writes the `placeable` rows, one transaction per row. A failing row is reported and does not stop the others. Then it runs reconciliation and exits with code `1` if `ok` is false.
4. **Reconciliation criterion:** `ok: true`, `unexplainedRows: []`, `diff: 0`, `ledger.ok: true`. This is the UAT item "legacy migration reconciliation with zero unexplained rows". Attach the JSON output to the UAT record.

## Rehearsal on a production-like copy (required before production)

1. Restore a recent production backup into a separate database (for example `dj_migration_rehearsal`).
2. Point a local `.env` (or the environment) `MONGO_URI` at that copy. Do not point it at production.
3. Run the dry run, review, then `--execute`. Re-run `--execute` to confirm zero writes.
4. Keep the JSON output from the rehearsal as the reconciliation report.
5. Only then run against production, in a maintenance window, with the same steps.

## Rollback

Movements and balances are append-only, so there are no deletes. Roll back by reversing the migration movements:

- `reverseMovement(movementId)` in `services/stock-movement.service.js` writes a new linked movement. For `INITIAL_PLACEMENT` it writes an `ADJUSTMENT` out of the box for the same quantity, with `reverses` pointing at the original.
- A movement can be reversed only once. Reversing twice fails with `MOVEMENT_ALREADY_REVERSED`.
- Find the migration movements with `StockMovement.find({ "reference.kind": "LEGACY_MIGRATION" })` and reverse each one.
- Reversal also re-derives `ProductVarient.stock`, so the storefront value comes back from the ledger.
- The `Inventory` source rows are never written by this script, so they are the untouched original after a rollback.

Rollback is a manual operation today. The script has no `--rollback` flag.

## Open decisions for the owner

1. **Quantity basis:** `currentStock` (on hand, used here) or `availableStock` (net of reservations, the figure on the analytics card). Reservations are not migrated. If open orders hold reserved units, the ledger on-hand total will be higher than the card total by that amount.
2. **Box for items without a box number:** these go to `unplaceable`. Options: leave them until a box number is set, add a default box (for example a "Main Warehouse" box), or add a manual placement step. The design doc does not decide this.
3. **Home box versus physical box:** the script uses the product's home box (where the SKU was catalogued). The legacy system has no physical location data, although `Inventory.location` has defaults ("Main Warehouse / A1 / 1") that are not real. Confirm whether home box is acceptable as the opening location.
4. **Sellable boxes:** variant stock migrates only into boxes marked `sellableOnline`. Confirm which boxes should be online. Non-sellable boxes block their variants until this is decided.
5. **Cutover:** after migration the legacy `Inventory` rows still change if the old flow runs. Decide whether the legacy flow is frozen at cutover. If it is not, drift will show up as `DRIFT_SINCE_MIGRATION` on the next dry run.
6. **Variant box precedence:** `variant.homeBoxNumber` overrides `product.homeBoxNumber`. Confirm this is intended.
7. **SKU fallback:** the `BOX<n>` token in `skuNo` is a last resort. Confirm it is acceptable, or require an explicit `homeBoxNumber`.
8. **Prior partial run:** `scripts/migrate-warehouse.js` (`reference.kind: "MIGRATION"`) is treated as already migrated. Confirm whether that script was ever run against production. If it was, its box choices stand, and this script will not move those units again.
