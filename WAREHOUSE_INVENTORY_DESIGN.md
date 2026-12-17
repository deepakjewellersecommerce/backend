# Warehouse & Multi-Channel Inventory — Schema Design

Source: client meeting 2026-11-13 (Gemini notes) + flow sketch
`Production / Vendor → Warehouse (boxes) → Website / Shop / Mall Counters`.

## Requirements

1. Admin can add **any number of inputs** (production houses, vendors…) where stock comes from.
2. Admin can add **any number of outputs** (website, shops, mall counters, marketplaces…) where stock is sold.
3. Warehouse holds **any number of boxes**, each with a **unique, user-entered ID**.
4. Every box shows the inventory it holds.
5. Any product/piece can be looked up: **which box, and where in the warehouse** that box is.
6. Replace daily Excel tracking: every movement is recorded (who, when, bill/order no.).

Meeting extras this design leaves room for, without building them now: production
stages 1–3, lockers/strong rooms, per-node managers, mall bill numbers.

## Core idea

Three collections replace the current `Inventory` model:

| Collection        | What it is                                             | Answers |
|-------------------|--------------------------------------------------------|---------|
| `InventoryNode`   | Every place stock can come from, sit in, or go to — a tree | "What sources / boxes / channels exist, and where is box X?" |
| `StockBalance`    | Current qty of a product+variant at one node           | "What's in box X?" / "Where is product Y?" |
| `StockMovement`   | Append-only ledger of every change                     | "How did it get there? Who moved it? Which bill?" |

Plus one field on the existing `RfidTag` (`currentNode`) for piece-level location.

Inputs, warehouse/boxes and outputs are all `InventoryNode` documents. "Any number of"
anything is just more rows — no schema change to add a 4th mall or a new vendor.

```
SOURCE                STORAGE (tree, any depth)              CHANNEL
──────                ─────────────────────────              ───────
Production House ─┐   Main Warehouse                     ┌─► Website        (holdsStock: false)
  ├ Stage 1        │     ├ Locker Room A                 ├─► Shop           (holdsStock: true)
  ├ Stage 2        ├──►  │   ├ Rack 1                    └─► Mall Counters
  └ Stage 3        │     │   │   ├ BOX-G-001  ◄── stock        ├ Mall 1 Counter (holdsStock: true)
Vendor: ABC Gold ──┘     │   │   └ BOX-G-002                   └ Mall 2 Counter (holdsStock: true)
                         └ Strong Room
                             └ BOX-S-001
```

---

## 1. `InventoryNode`

```js
const NODE_ROLE = { SOURCE: "SOURCE", STORAGE: "STORAGE", CHANNEL: "CHANNEL" };

const NODE_TYPE = {
  // SOURCE
  PRODUCTION: "PRODUCTION", PRODUCTION_STAGE: "PRODUCTION_STAGE", VENDOR: "VENDOR",
  // STORAGE
  WAREHOUSE: "WAREHOUSE", ZONE: "ZONE",   // room / locker / rack / shelf — any grouping level
  BOX: "BOX",
  // CHANNEL
  WEBSITE: "WEBSITE", SHOP: "SHOP", MALL: "MALL", COUNTER: "COUNTER", MARKETPLACE: "MARKETPLACE",
};

const inventoryNodeSchema = new mongoose.Schema({
  role: { type: String, enum: Object.values(NODE_ROLE), required: true },
  type: { type: String, enum: Object.values(NODE_TYPE), required: true },

  name: { type: String, required: true, trim: true, maxlength: 100 },   // "Mall 1 – Phoenix", "Box G-014"
  code: { type: String, required: true, trim: true, uppercase: true,    // user-entered unique ID, e.g. "BOX-G-014"
          maxlength: 30, match: /^[A-Z0-9_-]+$/ },

  // Tree: Warehouse → Zone(s) → Box, Mall → Counter, Production → Stage
  parent:    { type: ObjectId, ref: "InventoryNode", default: null },
  ancestors: [{ type: ObjectId, ref: "InventoryNode" }],   // root-first, maintained on save/move
  pathLabel: { type: String },                              // "Main Warehouse / Locker Room A / Rack 1 / BOX-G-014"

  holdsStock:      { type: Boolean, required: true },        // false for SOURCE, WEBSITE, MALL (container), WAREHOUSE/ZONE
  sellableOnline:  { type: Boolean, default: false },        // stock here counts toward website availability

  // Optional details by role (all optional, kept flat)
  contact:  { name: String, phone: String, email: String, gstin: String }, // vendors
  address:  { type: String, maxlength: 300 },                              // shops, malls, warehouses
  // Who works here is set on the employee (work locations) — see EMPLOYEE_ROLES_DESIGN.md
  notes:    { type: String, maxlength: 500 },

  isActive: { type: Boolean, default: true },
  createdBy: { type: ObjectId, ref: "Admin" },
}, { timestamps: true });

inventoryNodeSchema.index({ code: 1 }, { unique: true });          // box IDs unique across the system
inventoryNodeSchema.index({ parent: 1, isActive: 1 });
inventoryNodeSchema.index({ ancestors: 1 });                        // "all boxes inside Main Warehouse"
inventoryNodeSchema.index({ role: 1, type: 1, isActive: 1 });
```

### Invariants (enforced in the service, validated on create/update)

| Rule | Why |
|------|-----|
| `parent.role === child.role` | A box can't sit under a vendor. |
| `BOX` → `holdsStock: true`, cannot have children | Box is the leaf storage unit. |
| `WAREHOUSE`/`ZONE`/`MALL`/`PRODUCTION` → `holdsStock: false` | Containers; their totals are rolled up from children via `ancestors`. |
| `SOURCE` → `holdsStock: false` | We don't track the vendor's inventory. |
| `parent` cannot be self or a descendant | No cycles. |
| Moving a node rewrites `ancestors`/`pathLabel` of its subtree (one transaction) | Location lookups stay correct. |
| Node with non-zero `StockBalance` cannot be deactivated/deleted | No orphaned stock. |

`code` is unique across all nodes (simplest; one search box finds a box, counter or vendor).

## 2. `StockBalance` — what is where right now

```js
const stockBalanceSchema = new mongoose.Schema({
  node:    { type: ObjectId, ref: "InventoryNode", required: true },   // only nodes with holdsStock
  product: { type: ObjectId, ref: "Product", required: true },
  variant: { type: ObjectId, ref: "ProductVarient", default: null },
  quantity:   { type: Number, required: true, min: 0, default: 0 },
  reserved:   { type: Number, required: true, min: 0, default: 0 },     // held for unshipped website orders
}, { timestamps: true });

stockBalanceSchema.index({ node: 1, product: 1, variant: 1 }, { unique: true });
stockBalanceSchema.index({ product: 1, variant: 1, quantity: 1 });    // "where is this product?"
```

- **Only ever changed by posting a `StockMovement`** (same transaction) — never edited directly.
  Updates use `$inc` with a guard `{ quantity: { $gte: qty } }` so concurrent moves can't go negative.
- Box contents: `StockBalance.find({ node: boxId, quantity: { $gt: 0 } })`.
- Warehouse/zone contents: balances whose node has `ancestors: warehouseId`.
- Rows at zero can be kept (cheap) or deleted — either is fine.

## 3. `StockMovement` — the ledger (replaces Excel)

```js
const MOVEMENT_TYPE = {
  RECEIPT:    "RECEIPT",     // SOURCE  → stock node      (vendor purchase, production output)
  TRANSFER:   "TRANSFER",    // stock   → stock           (box→box, box→shop, box→mall counter)
  SALE:       "SALE",        // stock   → CHANNEL         (website order, shop bill, counter bill)
  RETURN:     "RETURN",      // CHANNEL → stock           (customer return)
  ADJUSTMENT: "ADJUSTMENT",  // stock   ±                 (audit count correction, damage, loss)
};

const stockMovementSchema = new mongoose.Schema({
  type: { type: String, enum: Object.values(MOVEMENT_TYPE), required: true },
  from: { type: ObjectId, ref: "InventoryNode", default: null },
  to:   { type: ObjectId, ref: "InventoryNode", default: null },

  product:  { type: ObjectId, ref: "Product", required: true },
  variant:  { type: ObjectId, ref: "ProductVarient", default: null },
  quantity: { type: Number, required: true, min: 1 },          // ADJUSTMENT uses `direction`
  direction:{ type: String, enum: ["IN", "OUT"] },              // ADJUSTMENT only
  rfidCodes:[{ type: String, uppercase: true }],                // pieces moved, when tagged (length === quantity)

  // External document this movement belongs to
  reference: {
    kind:   { type: String, enum: ["ORDER", "GUEST_ORDER", "SALE_BILL", "PURCHASE_INVOICE", "PRODUCTION_BATCH", "AUDIT"] },
    id:     { type: ObjectId },          // User_Order / GuestOrder _id when applicable
    number: { type: String, trim: true } // bill no., invoice no., batch no.
  },
  unitCost:  { type: Number, min: 0 },   // RECEIPT: purchase/production cost per unit
  reason:    { type: String, maxlength: 300 },
  performedBy: { type: ObjectId, ref: "Admin", required: true },
}, { timestamps: { createdAt: true, updatedAt: false } });

stockMovementSchema.index({ product: 1, variant: 1, createdAt: -1 });
stockMovementSchema.index({ from: 1, createdAt: -1 });
stockMovementSchema.index({ to: 1, createdAt: -1 });
stockMovementSchema.index({ "reference.kind": 1, "reference.number": 1 });
stockMovementSchema.index({ rfidCodes: 1 });
```

### Movement rules (one `postMovement()` service, inside a Mongo transaction)

| Type | `from` must be | `to` must be | Balance effect |
|------|----------------|--------------|----------------|
| RECEIPT | SOURCE | `holdsStock` node | `to += q` |
| TRANSFER | `holdsStock` | `holdsStock`, ≠ from | `from -= q`, `to += q` |
| SALE | `holdsStock` | CHANNEL (may be the counter itself) | `from -= q` |
| RETURN | CHANNEL | `holdsStock` | `to += q` |
| ADJUSTMENT | `holdsStock` (one of from/to) | — | `± q`, `reason` required |

Movements are **immutable**. Mistakes are fixed with a reversing movement, so the history
always reconciles with balances (`Σ movements == balance` is a checkable invariant).

Examples:
- Vendor delivery: `RECEIPT  from=VENDOR:ABC-GOLD  to=BOX-G-014  qty=5  ref={PURCHASE_INVOICE, "INV-2231"}`
- Send to Mall 1: `TRANSFER from=BOX-G-014 to=MALL1-C1 qty=2`
- Mall 1 bill:     `SALE     from=MALL1-C1  to=MALL1-C1 qty=1 ref={SALE_BILL, "M1-00045"}`
- Website order:   `SALE     from=BOX-G-014 to=WEBSITE  qty=1 ref={ORDER, id, orderNo}`

## 4. Piece-level location (RFID)

Jewellery pieces already get one `RfidTag` each. Add:

```js
currentNode: { type: ObjectId, ref: "InventoryNode", default: null }, // index: { currentNode: 1, status: 1 }
```

When a movement carries `rfidCodes`, the same transaction sets each tag's `currentNode`
(and `status: SOLD` on SALE). Scanning a tag → box + `pathLabel` immediately.
Untagged products still work via `StockBalance` (quantity only).

## 5. Lookups the admin panel needs

| Screen | Query |
|--------|-------|
| Sources / Channels / Warehouse tree | `InventoryNode.find({ role })` → build tree from `parent` |
| Box detail ("what's in this box") | `StockBalance.find({ node, quantity: {$gt:0} }).populate("product variant")` |
| Find product (by SKU / title) | resolve product → `StockBalance.find({ product, quantity:{$gt:0} }).populate("node", "code pathLabel")` → "BOX-G-014 · Main Warehouse / Locker Room A / Rack 1" |
| Find piece (by RFID scan) | `RfidTag.findOne({ rfidCode }).populate("currentNode", "code pathLabel")` |
| Box / product history | `StockMovement.find({ $or: [{from: box}, {to: box}] })` or `{ product }` |
| Channel sales report | `StockMovement.aggregate` on `{ type: SALE, to: channel }` grouped by day |

## 6. How this fits the existing code

| Existing | Change |
|----------|--------|
| `models/inventory.model.js` (one row per product, string location, embedded `movements[]` that grows forever) | **Replaced** by `StockBalance` + `StockMovement`. Migrate each row → a `RECEIPT`/`ADJUSTMENT` into a default box. Note: it refs `"Product_Varient"`, but the real model is `"ProductVarient"` — its variant populate is already broken. |
| `ProductVarient.stock` (website availability) | Becomes **derived**: `Σ (quantity − reserved)` over balances where `node.sellableOnline`. Recomputed in `postMovement()`, so existing website/cart code keeps reading `stock` unchanged. |
| Order placement / cancel / ship | Reserve on place (`reserved += q`), `SALE` movement on ship, release on cancel. Needs a rule for *which* box to pick from — see open question 3. |
| SKU = `{categoryCode}BOX{boxNumber}{n}` (`ProductSequence`) | Unchanged. The box number in an SKU is where the piece was **first catalogued**, not where it is now — current location always comes from `StockBalance`/`RfidTag.currentNode`. |
| `dashboard-analytics.controller.js`, `inventory.controller.js` | Re-point low-stock / summary aggregations at `StockBalance`. |

Mongo transactions are available (Atlas; already used in `product.controller.js`).

## 7. Open questions for the client

1. **Box IDs vs SKU box numbers** — should a box's `code` be the same number used in SKUs
   (`BOX1`, `BOX2`…), so creating a product in box 1 also places its stock in node `BOX1`?
   (Recommended: yes — keeps one numbering scheme.)
2. **Do shops/mall counters sell online stock?** Default here: only warehouse boxes are
   `sellableOnline`; shop and counter stock is offline-only.
3. **Website order fulfilment** — staff picks the box when shipping (simple, recommended), or
   the system auto-picks a box?
4. **Production stages 1–3** — just labels on the source, or do they need WIP stock tracked per
   stage? (Schema supports both: make stages `STORAGE` nodes with `holdsStock` if tracked.)
5. **Gold vs silver lockers / strong room** — modelled as `ZONE` nodes; confirm no extra rules
   (e.g. access restricted to certain managers).
