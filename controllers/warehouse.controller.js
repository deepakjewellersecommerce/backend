const { escapeRegex } = require("../utility/escape-regex");
const mongoose = require("mongoose");
const catchAsync = require("../utility/catch-async");
const { successRes } = require("../utility");
const ApiError = require("../utility/ApiError");
const warehouseService = require("../services/warehouse.service");
const { InventoryNode } = require("../models/inventory-node.model");

function assertObjectId(id, message = "Invalid id") {
  if (!mongoose.isValidObjectId(id)) throw new ApiError(400, message);
}

module.exports.listNodes = catchAsync(async (req, res) => {
  const filter = {};
  const { role, type, parent, isActive, boxNumber, q } = req.query;

  if (role) filter.role = role;
  if (type) filter.type = type;
  if (parent) {
    assertObjectId(parent);
    filter.parent = parent;
  }
  if (isActive !== undefined) filter.isActive = String(isActive) !== "false";
  if (boxNumber !== undefined) filter.boxNumber = Number(boxNumber);
  if (q) {
    filter.$or = [
      { name: { $regex: escapeRegex(q), $options: "i" } },
      { code: { $regex: escapeRegex(q), $options: "i" } },
      { pathLabel: { $regex: escapeRegex(q), $options: "i" } },
    ];
  }

  const page = Math.max(1, Number(req.query.page) || 1);
  const limit = Math.min(500, Math.max(1, Number(req.query.limit) || 100));

  const [nodes, total] = await Promise.all([
    InventoryNode.find(filter)
      .sort({ pathLabel: 1 })
      .skip((page - 1) * limit)
      .limit(limit)
      .lean(),
    InventoryNode.countDocuments(filter),
  ]);

  successRes(res, {
    nodes,
    pagination: { total, page, limit, totalPages: Math.ceil(total / limit) },
  });
});

module.exports.getTree = catchAsync(async (req, res) => {
  const filter = {};
  if (req.query.role) filter.role = req.query.role;
  if (req.query.type) filter.type = req.query.type;
  if (req.query.isActive !== undefined) {
    filter.isActive = String(req.query.isActive) !== "false";
  }

  const tree = await warehouseService.getTree(filter);
  successRes(res, { tree });
});

module.exports.createNode = catchAsync(async (req, res) => {
  const node = await warehouseService.createNode({
    ...req.body,
    createdBy: req.admin ? req.admin._id : null,
  });
  res.status(201);
  successRes(res, { node });
});

module.exports.getNode = catchAsync(async (req, res) => {
  assertObjectId(req.params.id);
  const { InventoryNode } = require("../models/inventory-node.model");
  const node = await InventoryNode.findById(req.params.id)
    .populate("parent", "name code pathLabel role type")
    .lean();
  if (!node) throw new ApiError(404, "NODE_NOT_FOUND");
  successRes(res, { node });
});

module.exports.updateNode = catchAsync(async (req, res) => {
  assertObjectId(req.params.id);
  const node = await warehouseService.updateNode(req.params.id, req.body);
  successRes(res, { node });
});

module.exports.deleteNode = catchAsync(async (req, res) => {
  assertObjectId(req.params.id);
  const result = await warehouseService.deleteNode(req.params.id);
  successRes(res, result);
});

module.exports.moveNode = catchAsync(async (req, res) => {
  assertObjectId(req.params.id);
  const parent = req.body.parent || req.body.newParent || req.body.parentId || null;
  if (parent) assertObjectId(parent, "Invalid parent id");
  const node = await warehouseService.moveNode(req.params.id, parent);
  successRes(res, { node });
});

module.exports.boxContents = catchAsync(async (req, res) => {
  assertObjectId(req.params.id);
  const contents = await warehouseService.boxContents(req.params.id);
  successRes(res, contents);
});

module.exports.openBox = catchAsync(async (req, res) => {
  assertObjectId(req.params.id);
  const result = await warehouseService.openBox(req.params.id, {
    reason: req.body.reason,
    actorId: req.admin ? req.admin._id : null,
  });
  successRes(res, result);
});

module.exports.resealBox = catchAsync(async (req, res) => {
  assertObjectId(req.params.id);
  const result = await warehouseService.resealBox(req.params.id, {
    sealId: req.body.sealId,
    actorId: req.admin ? req.admin._id : null,
  });
  successRes(res, result);
});
