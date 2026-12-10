const crypto = require("crypto");
const mongoose = require("mongoose");
const ApiError = require("../utility/ApiError");
const { InventoryNode, AUDIT_STATES, NODE_TYPES } = require("../models/inventory-node.model");
const { StockBalance } = require("../models/stock-balance.model");
const { StockMovement, MOVEMENT_TYPES } = require("../models/stock-movement.model");
const ProductVariant = require("../models/product_varient");
const { RfidTag, RFID_STATUS } = require("../models/rfid-tag.model");

/**
 * The StockBalance / StockMovement engine (FEATURE_PLAN.md §2.2 B3).
 *
 * Every balance change must go through `postMovement()`. The service opens a
 * Mongo transaction, writes the immutable movement, applies a guarded
 * `$inc` to the balance(s), recomputes the derived variant stock and commits.
 */

const DECREMENT_SOURCE_TYPES = new Set([
  MOVEMENT_TYPES.TRANSFER,
  MOVEMENT_TYPES.SALE,
  MOVEMENT_TYPES.GATE_PASS_OUT,
]);

const INCREMENT_DEST_TYPES = new Set([
  MOVEMENT_TYPES.RECEIPT,
  MOVEMENT_TYPES.INITIAL_PLACEMENT,
  MOVEMENT_TYPES.TRANSFER,
  MOVEMENT_TYPES.RETURN,
  MOVEMENT_TYPES.GATE_PASS_IN,
]);

function toId(value) {
  if (!value) return null;
  if (value instanceof mongoose.Types.ObjectId) return value;
  if (typeof value === "object" && value._id) return value._id;
  return new mongoose.Types.ObjectId(String(value));
}

function fail(status, code) {
  return new ApiError(status, code);
}

function computeHash(fields, hashPrev) {
  const canonical = JSON.stringify({
    type: fields.type,
    from: fields.from ? String(fields.from) : null,
    to: fields.to ? String(fields.to) : null,
    product: fields.product ? String(fields.product) : null,
    variant: fields.variant ? String(fields.variant) : null,
    quantity: fields.quantity,
    rfidCodes: fields.rfidCodes || [],
    reference: fields.reference || null,
    reverses: fields.reverses ? String(fields.reverses) : null,
    hashPrev: hashPrev || null,
    at: fields.at,
  });
  return crypto.createHash("sha256").update(canonical).digest("hex");
}

function assertMovable(node, role) {
  if (!node) return;
  if (node.lock && node.lock.isLocked) {
    throw fail(409, "BOX_LOCKED");
  }
  if (node.auditState === AUDIT_STATES.LOCKED) {
    throw fail(409, "BOX_LOCKED");
  }
  if (node.auditState === AUDIT_STATES.SEALED) {
    throw fail(409, "BOX_SEALED");
  }
}

async function loadNode(id, session) {
  if (!id) return null;
  const node = await InventoryNode.findById(id).session(session);
  if (!node) throw fail(404, "NODE_NOT_FOUND");
  return node;
}

function unitWeightFields(payload) {
  return {
    net: Number(payload.unitNetWeight) || 0,
    gross: Number(payload.unitGrossWeight) || 0,
  };
}

async function applyDecrement(nodeId, product, variant, quantity, payload, session) {
  const weights = unitWeightFields(payload);
  const inc = { quantity: -quantity, version: 1 };
  if (weights.net) inc.totalNetWeight = -(weights.net * quantity);
  if (weights.gross) inc.totalGrossWeight = -(weights.gross * quantity);

  const balance = await StockBalance.findOneAndUpdate(
    {
      node: nodeId,
      product,
      variant,
      quantity: { $gte: quantity },
    },
    { $inc: inc },
    { new: true, session, setDefaultsOnInsert: false }
  );

  if (!balance) throw fail(409, "INSUFFICIENT_STOCK");
  return balance;
}

async function applyIncrement(nodeId, product, variant, quantity, payload, session) {
  const weights = unitWeightFields(payload);
  const inc = { quantity, version: 1 };
  if (weights.net) inc.totalNetWeight = weights.net * quantity;
  if (weights.gross) inc.totalGrossWeight = weights.gross * quantity;

  const balance = await StockBalance.findOneAndUpdate(
    { node: nodeId, product, variant },
    {
      $inc: inc,
      $setOnInsert: { reserved: 0 },
    },
    { new: true, upsert: true, session, setDefaultsOnInsert: false }
  );

  return balance;
}

async function recomputeVariantStock(productId, variantId, session) {
  if (!variantId) return;

  const sellableNodes = await InventoryNode.find({
    sellableOnline: true,
    isActive: true,
  })
    .select("_id")
    .session(session)
    .lean();

  const nodeIds = sellableNodes.map((n) => n._id);

  let total = 0;
  if (nodeIds.length > 0) {
    const rows = await StockBalance.aggregate([
      {
        $match: {
          product: toId(productId),
          variant: toId(variantId),
          node: { $in: nodeIds },
        },
      },
      {
        $group: {
          _id: null,
          total: {
            $sum: { $subtract: ["$quantity", { $ifNull: ["$reserved", 0] }] },
          },
        },
      },
    ]).session(session);
    total = rows[0] ? rows[0].total : 0;
  }

  await ProductVariant.updateOne(
    { _id: toId(variantId) },
    { $set: { stock: Math.max(0, total) } },
    { session }
  );
}

async function recomputeProductVariants(productId, session) {
  const variants = await ProductVariant.find({ productId: toId(productId) })
    .select("_id")
    .session(session)
    .lean();
  for (const variant of variants) {
    await recomputeVariantStock(productId, variant._id, session);
  }
}

async function updateTags(payload, fromNode, toNode, session) {
  const codes = payload.rfidCodes || [];
  if (!codes.length) return;

  const set = {};
  if (payload.type === MOVEMENT_TYPES.SALE) {
    set.status = RFID_STATUS.SOLD;
    set.soldAt = new Date();
    if (toNode) {
      set.currentNode = toNode._id;
      set.boxNumber = toNode.boxNumber || null;
    }
  } else if (toNode) {
    set.currentNode = toNode._id;
    set.boxNumber = toNode.boxNumber || null;
    set.status = RFID_STATUS.ACTIVE;
  }

  if (Object.keys(set).length) {
    await RfidTag.updateMany(
      { rfidCode: { $in: codes.map((c) => String(c).toUpperCase()) } },
      { $set: set },
      { session }
    );
  }
}

async function postMovementInSession(payload, session) {
  const type = payload.type;
  if (!Object.values(MOVEMENT_TYPES).includes(type)) {
    throw fail(400, "INVALID_MOVEMENT_TYPE");
  }

  const quantity = Number(payload.quantity);
  if (!Number.isFinite(quantity) || quantity < 0) {
    throw fail(400, "INVALID_QUANTITY");
  }

  const product = toId(payload.product);
  if (!product) throw fail(400, "PRODUCT_REQUIRED");
  const variant = toId(payload.variant);

  const from = toId(payload.from);
  const to = toId(payload.to);

  if (payload.rfidCodes && payload.rfidCodes.length > 0) {
    if (payload.rfidCodes.length !== quantity) {
      throw fail(400, "RFID_QUANTITY_MISMATCH");
    }
  }

  const fromNode = await loadNode(from, session);
  const toNode = await loadNode(to, session);

  assertMovable(fromNode, "from");
  assertMovable(toNode, "to");

  let decrement = DECREMENT_SOURCE_TYPES.has(type) || type === MOVEMENT_TYPES.AUDIT_CORRECTION;
  let increment = INCREMENT_DEST_TYPES.has(type);

  if (type === MOVEMENT_TYPES.ADJUSTMENT) {
    if (from) decrement = true;
    if (to) increment = true;
    if (!from && !to) throw fail(400, "ADJUSTMENT_TARGET_REQUIRED");
  }

  if (decrement && !from) throw fail(400, "SOURCE_REQUIRED");
  if (increment && !to) throw fail(400, "DESTINATION_REQUIRED");

  if (decrement && quantity <= 0) throw fail(400, "INVALID_QUANTITY");

  let fromBalance = null;
  let toBalance = null;

  // Guarded decrement first: never allow a negative balance.
  if (decrement && from) {
    fromBalance = await applyDecrement(from, product, variant, quantity, payload, session);
  }
  if (increment && to) {
    toBalance = await applyIncrement(to, product, variant, quantity, payload, session);
  }

  await updateTags(payload, fromNode, toNode, session);

  const last = await StockMovement.findOne({})
    .sort({ createdAt: -1, _id: -1 })
    .select("hash")
    .session(session)
    .lean();

  const hashPrev = last ? last.hash : null;
  const at = new Date();
  const hash = computeHash(
    {
      type,
      from,
      to,
      product,
      variant,
      quantity,
      rfidCodes: payload.rfidCodes,
      reference: payload.reference,
      reverses: payload.reverses,
      at,
    },
    hashPrev
  );

  const direction =
    payload.direction ||
    (decrement && from ? "OUT" : increment ? "IN" : "IN");

  const [movement] = await StockMovement.create(
    [
      {
        type,
        direction,
        from,
        to,
        product,
        variant,
        quantity,
        rfidCodes: (payload.rfidCodes || []).map((c) => String(c).toUpperCase()),
        pouches: payload.pouches || [],
        reference: payload.reference || null,
        unitCost: payload.unitCost != null ? payload.unitCost : null,
        reason: payload.reason || "",
        performedBy: payload.performedBy || null,
        approvalId: payload.approvalId || null,
        reverses: payload.reverses || null,
        weightCaptureId: payload.weightCaptureId || null,
        weightSource: payload.weightSource || null,
        hashPrev,
        hash,
      },
    ],
    { session }
  );

  // Derived storefront stock: Σ(quantity - reserved) over sellableOnline nodes.
  if (variant) {
    await recomputeVariantStock(product, variant, session);
  } else if (type !== MOVEMENT_TYPES.INITIAL_PLACEMENT) {
    await recomputeProductVariants(product, session);
  }

  return { movement, fromBalance, toBalance };
}

/**
 * Post a movement. Opens its own transaction unless a session is supplied.
 */
async function postMovement(payload, options = {}) {
  if (options.session) {
    const { movement } = await postMovementInSession(payload, options.session);
    return movement;
  }

  const session = await mongoose.startSession();
  try {
    let movement;
    await session.withTransaction(async () => {
      const result = await postMovementInSession(payload, session);
      movement = result.movement;
    });
    return movement;
  } finally {
    await session.endSession();
  }
}

/**
 * Reverse a movement with a new, linked opposite movement.
 */
async function reverseMovement(movementId, options = {}) {
  const session = options.session || (await mongoose.startSession());
  const ownSession = !options.session;

  try {
    let reversal;
    const run = async () => {
      const original = await StockMovement.findById(movementId).session(session);
      if (!original) throw fail(404, "MOVEMENT_NOT_FOUND");
      if (original.reverses) throw fail(409, "MOVEMENT_ALREADY_REVERSAL");

      const existing = await StockMovement.findOne({ reverses: original._id })
        .session(session)
        .lean();
      if (existing) throw fail(409, "MOVEMENT_ALREADY_REVERSED");

      let type = MOVEMENT_TYPES.TRANSFER;
      let from = original.to;
      let to = original.from;

      switch (original.type) {
        case MOVEMENT_TYPES.SALE:
          type = MOVEMENT_TYPES.RETURN;
          from = original.to;
          to = original.from;
          break;
        case MOVEMENT_TYPES.RETURN:
          type = MOVEMENT_TYPES.SALE;
          from = original.to;
          to = original.from;
          break;
        case MOVEMENT_TYPES.GATE_PASS_OUT:
          type = MOVEMENT_TYPES.GATE_PASS_IN;
          break;
        case MOVEMENT_TYPES.GATE_PASS_IN:
          type = MOVEMENT_TYPES.GATE_PASS_OUT;
          break;
        case MOVEMENT_TYPES.INITIAL_PLACEMENT:
        case MOVEMENT_TYPES.RECEIPT:
          // Removing an inbound movement is an outbound adjustment from the box.
          type = MOVEMENT_TYPES.ADJUSTMENT;
          from = original.to;
          to = null;
          break;
        case MOVEMENT_TYPES.ADJUSTMENT:
          type = MOVEMENT_TYPES.ADJUSTMENT;
          from = original.from;
          to = original.to;
          // Swap: if it was an increase, reverse is a decrease and vice versa.
          if (original.from && !original.to) {
            from = null;
            to = original.from;
          } else if (original.to && !original.from) {
            from = original.to;
            to = null;
          } else {
            from = original.to;
            to = original.from;
          }
          break;
        default:
          break;
      }

      const result = await postMovementInSession(
        {
          type,
          from,
          to,
          product: original.product,
          variant: original.variant,
          quantity: original.quantity,
          reason: options.reason || `Reversal of ${original._id}`,
          performedBy: options.performedBy || null,
          reference: { kind: "REVERSAL", original: original._id },
          reverses: original._id,
        },
        session
      );
      reversal = result.movement;
    };

    if (ownSession) {
      await session.withTransaction(run);
    } else {
      await run();
    }

    return reversal;
  } finally {
    if (ownSession) await session.endSession();
  }
}

/**
 * Signed sum of movements for a (node, product, variant) tuple.
 */
async function getSignedBalance(nodeId, productId, variantId) {
  const node = toId(nodeId);
  const rows = await StockMovement.aggregate([
    {
      $match: {
        product: toId(productId),
        variant: toId(variantId),
        $or: [{ from: node }, { to: node }],
      },
    },
    {
      $project: {
        signed: {
          $add: [
            { $cond: [{ $eq: ["$to", node] }, "$quantity", 0] },
            {
              $cond: [
                { $eq: ["$from", node] },
                { $multiply: ["$quantity", -1] },
                0,
              ],
            },
          ],
        },
      },
    },
    { $group: { _id: null, total: { $sum: "$signed" } } },
  ]);

  return rows[0] ? rows[0].total : 0;
}

/**
 * Verify `Σ movements === balance.quantity` for every balance.
 */
async function reconcile(filter = {}) {
  const match = {};
  if (filter.product) match.product = toId(filter.product);
  if (filter.variant) match.variant = toId(filter.variant);
  if (filter.node) match.node = toId(filter.node);

  const balances = await StockBalance.find(match).lean();
  const mismatches = [];
  let checked = 0;

  for (const balance of balances) {
    checked += 1;
    const signed = await getSignedBalance(balance.node, balance.product, balance.variant);
    if (signed !== balance.quantity) {
      mismatches.push({
        node: balance.node,
        product: balance.product,
        variant: balance.variant,
        balanceQuantity: balance.quantity,
        movementSum: signed,
        difference: balance.quantity - signed,
      });
    }
  }

  return {
    ok: mismatches.length === 0,
    checked,
    mismatches,
    generatedAt: new Date(),
  };
}

module.exports = {
  MOVEMENT_TYPES,
  postMovement,
  reverseMovement,
  recomputeVariantStock,
  recomputeProductVariants,
  getSignedBalance,
  reconcile,
};
