const { escapeRegex } = require("../utility/escape-regex");
const mongoose = require("mongoose");
const catchAsync = require("../utility/catch-async");
const { successRes } = require("../utility");
const ApiError = require("../utility/ApiError");
const { InventoryNode } = require("../models/inventory-node.model");
const { StockBalance } = require("../models/stock-balance.model");
const { StockMovement, MOVEMENT_TYPES } = require("../models/stock-movement.model");
const { Product } = require("../models/product.model");
const ProductVariant = require("../models/product_varient");
const { RfidTag } = require("../models/rfid-tag.model");
const stockMovementService = require("../services/stock-movement.service");
const warehouseService = require("../services/warehouse.service");

function assertObjectId(id, message = "Invalid id") {
  if (!mongoose.isValidObjectId(id)) throw new ApiError(400, message);
}

function pageParams(req) {
  const page = Math.max(1, Number(req.query.page) || 1);
  const limit = Math.min(500, Math.max(1, Number(req.query.limit) || 50));
  return { page, limit, skip: (page - 1) * limit };
}

module.exports.getBalances = catchAsync(async (req, res) => {
  const filter = {};
  if (req.query.node) {
    assertObjectId(req.query.node);
    filter.node = req.query.node;
  }
  if (req.query.product) {
    assertObjectId(req.query.product);
    filter.product = req.query.product;
  }
  if (req.query.variant) {
    assertObjectId(req.query.variant);
    filter.variant = req.query.variant;
  }
  if (String(req.query.includeZero) !== "true") {
    filter.quantity = { $gt: 0 };
  }

  const { page, limit, skip } = pageParams(req);
  const [balances, total] = await Promise.all([
    StockBalance.find(filter)
      .populate("node", "name code pathLabel type role metalScope sellableOnline")
      .populate("product", "productTitle skuNo metalType")
      .populate("variant", "size stock")
      .sort({ updatedAt: -1 })
      .skip(skip)
      .limit(limit)
      .lean(),
    StockBalance.countDocuments(filter),
  ]);

  successRes(res, {
    balances,
    pagination: { total, page, limit, totalPages: Math.ceil(total / limit) },
  });
});

module.exports.getMovements = catchAsync(async (req, res) => {
  const filter = {};
  if (req.query.type) filter.type = req.query.type;
  if (req.query.product) {
    assertObjectId(req.query.product);
    filter.product = req.query.product;
  }
  if (req.query.variant) {
    assertObjectId(req.query.variant);
    filter.variant = req.query.variant;
  }
  if (req.query.node) {
    assertObjectId(req.query.node);
    filter.$or = [{ from: req.query.node }, { to: req.query.node }];
  }
  if (req.query.from) {
    assertObjectId(req.query.from);
    filter.from = req.query.from;
  }
  if (req.query.to) {
    assertObjectId(req.query.to);
    filter.to = req.query.to;
  }
  if (req.query.since || req.query.until) {
    filter.createdAt = {};
    if (req.query.since) filter.createdAt.$gte = new Date(req.query.since);
    if (req.query.until) filter.createdAt.$lte = new Date(req.query.until);
  }

  const { page, limit, skip } = pageParams(req);
  const [movements, total] = await Promise.all([
    StockMovement.find(filter)
      .populate("from", "name code boxNumber")
      .populate("to", "name code boxNumber")
      .populate("product", "productTitle skuNo")
      .populate("variant", "size")
      .sort({ createdAt: -1, _id: -1 })
      .skip(skip)
      .limit(limit)
      .lean(),
    StockMovement.countDocuments(filter),
  ]);

  successRes(res, {
    movements,
    pagination: { total, page, limit, totalPages: Math.ceil(total / limit) },
  });
});

module.exports.getMovement = catchAsync(async (req, res) => {
  assertObjectId(req.params.id);
  const movement = await StockMovement.findById(req.params.id)
    .populate("from", "name code boxNumber pathLabel")
    .populate("to", "name code boxNumber pathLabel")
    .populate("product", "productTitle skuNo")
    .populate("variant", "size")
    .lean();
  if (!movement) throw new ApiError(404, "MOVEMENT_NOT_FOUND");

  const [reverses, reversedBy] = await Promise.all([
    movement.reverses
      ? StockMovement.findById(movement.reverses).lean()
      : null,
    StockMovement.findOne({ reverses: movement._id }).lean(),
  ]);

  successRes(res, { movement, reverses, reversedBy });
});

function movementPayload(req, overrides = {}) {
  const body = req.body || {};
  return {
    type: body.type,
    from: body.from || null,
    to: body.to || null,
    product: body.product || body.productId,
    variant: body.variant || body.variantId || null,
    quantity: body.quantity,
    rfidCodes: body.rfidCodes || [],
    pouches: body.pouches || [],
    reference: body.reference || null,
    unitCost: body.unitCost,
    reason: body.reason || "",
    performedBy: req.admin ? req.admin._id : null,
    unitNetWeight: body.unitNetWeight,
    unitGrossWeight: body.unitGrossWeight,
    weightCaptureId: body.weightCaptureId,
    ...overrides,
  };
}

module.exports.postReceipt = catchAsync(async (req, res) => {
  const payload = movementPayload(req, { type: MOVEMENT_TYPES.RECEIPT });
  if (!payload.to) throw new ApiError(400, "DESTINATION_REQUIRED");
  if (!payload.product) throw new ApiError(400, "PRODUCT_REQUIRED");
  if (payload.weightCaptureId || payload.unitNetWeight !== undefined || payload.unitGrossWeight !== undefined) {
    const capture = await require("../services/hardware.service").consumeWeightCapture({ weightCaptureId: payload.weightCaptureId, operatorId: req.admin?._id, entityType: "StockMovement" });
    payload.weightCaptureId = capture?._id || null;
    payload.weightSource = capture ? capture.manualOverride ? "MANUAL_OVERRIDE" : "SCALE" : null;
  }

  const movement = await stockMovementService.postMovement(payload);
  res.status(201);
  successRes(res, { movement });
});

module.exports.postTransfer = catchAsync(async (req, res) => {
  const payload = movementPayload(req, { type: MOVEMENT_TYPES.TRANSFER });
  if (!payload.from) throw new ApiError(400, "SOURCE_REQUIRED");
  if (!payload.to) throw new ApiError(400, "DESTINATION_REQUIRED");

  if (!req.body.receiverId) throw new ApiError(400, "RECEIVER_REQUIRED");
  const created = await require("../services/approval.service").create({ kind: "TRANSFER", maker: req.admin?._id, authorizer: req.body.authorizerId, receiver: req.body.receiverId, payload });
  res.status(201);
  successRes(res, created);
});

module.exports.postAdjustment = catchAsync(async (req, res) => {
  const body = req.body || {};
  let quantity = Number(body.quantity);
  let from = body.from || null;
  let to = body.to || null;
  const node = body.node || body.nodeId || null;
  const direction = String(body.direction || "").toUpperCase();

  if (Number.isFinite(quantity) && quantity < 0) {
    // A negative quantity is a decrease from the supplied node.
    quantity = Math.abs(quantity);
    from = from || node;
    to = null;
  } else if (!from && !to && node) {
    if (direction === "OUT" || direction === "DECREASE") from = node;
    else to = node;
  }

  const payload = {
    ...movementPayload(req, { type: MOVEMENT_TYPES.ADJUSTMENT }),
    quantity,
    from,
    to,
  };
  if (payload.weightCaptureId || payload.unitNetWeight !== undefined || payload.unitGrossWeight !== undefined) {
    const capture = await require("../services/hardware.service").consumeWeightCapture({ weightCaptureId: payload.weightCaptureId, operatorId: req.admin?._id, entityType: "StockMovement" });
    payload.weightCaptureId = capture?._id || null;
    payload.weightSource = capture ? capture.manualOverride ? "MANUAL_OVERRIDE" : "SCALE" : null;
  }
  if (!req.body.receiverId) throw new ApiError(400, "RECEIVER_REQUIRED");
  const created = await require("../services/approval.service").create({ kind: "ADJUSTMENT", maker: req.admin?._id, authorizer: req.body.authorizerId, receiver: req.body.receiverId, payload });
  res.status(201);
  successRes(res, created);
});

module.exports.postSale = catchAsync(async (req, res) => {
  const payload = movementPayload(req, { type: MOVEMENT_TYPES.SALE });
  if (!payload.from) throw new ApiError(400, "SOURCE_REQUIRED");

  const movement = await stockMovementService.postMovement(payload);
  res.status(201);
  successRes(res, { movement });
});

module.exports.reverseSale = catchAsync(async (req, res) => {
  assertObjectId(req.params.id);
  const original = await StockMovement.findById(req.params.id);
  if (!original) throw new ApiError(404, "MOVEMENT_NOT_FOUND");
  if (original.type !== MOVEMENT_TYPES.SALE) {
    throw new ApiError(400, "NOT_A_SALE");
  }

  const movement = await stockMovementService.reverseMovement(original._id, {
    reason: req.body.reason,
    performedBy: req.admin ? req.admin._id : null,
  });

  res.status(201);
  successRes(res, { movement });
});

module.exports.find = catchAsync(async (req, res) => {
  const q = req.query.q || req.query.code || req.query.query || req.query.sku;
  if (!q) throw new ApiError(400, "QUERY_REQUIRED");

  const query = String(q).trim();
  const result = { query, node: null, tag: null, products: [], balances: [] };

  // 1) RFID tag
  const tag = await RfidTag.findOne({ rfidCode: query.toUpperCase() })
    .populate("currentNode", "name code boxNumber pathLabel")
    .lean();
  if (tag) result.tag = tag;

  // 2) Box / node alias (BOX14, BOX-14, legacy codes)
  const node = await warehouseService.resolveNodeByAlias(query);
  if (node) {
    result.node = node;
    result.balances = await StockBalance.find({
      node: node._id,
      quantity: { $gt: 0 },
    })
      .populate("product", "productTitle skuNo metalType")
      .populate("variant", "size")
      .lean();
  }

  // 3) Product SKU / title
  const products = await Product.find({
    $or: [
      { skuNo: { $regex: escapeRegex(query), $options: "i" } },
      { productTitle: { $regex: escapeRegex(query), $options: "i" } },
    ],
  })
    .select("productTitle skuNo metalType homeBoxNumber homeBoxCode")
    .limit(20)
    .lean();

  if (products.length) {
    result.products = products;
    result.balances = await StockBalance.find({
      product: { $in: products.map((p) => p._id) },
      quantity: { $gt: 0 },
    })
      .populate("node", "name code boxNumber pathLabel")
      .populate("product", "productTitle skuNo")
      .populate("variant", "size")
      .lean();
  }

  successRes(res, result);
});

module.exports.getLowStock = catchAsync(async (req, res) => {
  const threshold = Number(req.query.threshold);
  const max = Number.isFinite(threshold) ? threshold : 5;

  const balances = await StockBalance.find({
    quantity: { $lte: max },
  })
    .populate("node", "name code boxNumber pathLabel")
    .populate("product", "productTitle skuNo")
    .populate("variant", "size")
    .sort({ quantity: 1 })
    .lean();

  successRes(res, { threshold: max, items: balances, count: balances.length });
});

module.exports.getReport = catchAsync(async (req, res) => {
  const balances = await StockBalance.find({})
    .populate("node", "name code boxNumber pathLabel type metalScope")
    .populate("product", "productTitle skuNo metalType")
    .lean();

  const byNode = new Map();
  let totalQuantity = 0;
  let totalReserved = 0;
  let totalNetWeight = 0;
  let totalGrossWeight = 0;

  for (const balance of balances) {
    totalQuantity += balance.quantity;
    totalReserved += balance.reserved || 0;
    totalNetWeight += balance.totalNetWeight || 0;
    totalGrossWeight += balance.totalGrossWeight || 0;

    const key = balance.node ? String(balance.node._id) : "unknown";
    if (!byNode.has(key)) {
      byNode.set(key, {
        node: balance.node || null,
        quantity: 0,
        reserved: 0,
        totalNetWeight: 0,
        totalGrossWeight: 0,
      });
    }
    const entry = byNode.get(key);
    entry.quantity += balance.quantity;
    entry.reserved += balance.reserved || 0;
    entry.totalNetWeight += balance.totalNetWeight || 0;
    entry.totalGrossWeight += balance.totalGrossWeight || 0;
  }

  successRes(res, {
    summary: {
      totalQuantity,
      totalReserved,
      totalAvailable: totalQuantity - totalReserved,
      totalNetWeight,
      totalGrossWeight,
      balanceCount: balances.length,
    },
    byNode: Array.from(byNode.values()),
    generatedAt: new Date(),
  });
});

module.exports.reconcile = catchAsync(async (req, res) => {
  const report = await stockMovementService.reconcile({
    product: req.body.product || req.query.product,
    variant: req.body.variant || req.query.variant,
    node: req.body.node || req.query.node,
  });
  successRes(res, report);
});
