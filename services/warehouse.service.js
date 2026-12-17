const crypto = require("crypto");
const mongoose = require("mongoose");
const ApiError = require("../utility/ApiError");
const {
  InventoryNode,
  NODE_ROLES,
  NODE_TYPES,
  METAL_SCOPES,
  AUDIT_STATES,
} = require("../models/inventory-node.model");
const { StockBalance } = require("../models/stock-balance.model");
const { StockMovement, MOVEMENT_TYPES } = require("../models/stock-movement.model");
const { RfidTag } = require("../models/rfid-tag.model");
const { postMovement } = require("./stock-movement.service");

/**
 * Warehouse tree, SKU-matched boxes and box custody (FEATURE_PLAN.md §2.2 B1/B2).
 */

function fail(status, code) {
  return new ApiError(status, code);
}

function normalizeBoxNumber(value) {
  if (value === null || value === undefined || value === "") return null;
  if (typeof value === "number" && Number.isInteger(value) && value > 0) {
    return value;
  }
  const match = String(value).trim().toUpperCase().match(/(\d+)\s*$/);
  if (!match) return null;
  const parsed = Number(match[1]);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : null;
}

function buildPathLabel(parent, name) {
  if (!parent) return name;
  const parentLabel = parent.pathLabel || parent.name;
  return `${parentLabel} / ${name}`;
}

async function nearestZoneScope(parent, session) {
  if (!parent) return null;
  const chain = [...(parent.ancestors || []), parent._id];
  const zones = await InventoryNode.find({
    _id: { $in: chain },
    type: NODE_TYPES.ZONE,
  })
    .select("_id metalScope")
    .session(session || null);

  let best = null;
  let bestIndex = -1;
  for (const zone of zones) {
    const index = chain.findIndex((id) => String(id) === String(zone._id));
    if (index > bestIndex) {
      bestIndex = index;
      best = zone;
    }
  }
  return best ? best.metalScope : null;
}

async function hasStock(nodeId) {
  const found = await StockBalance.exists({
    node: nodeId,
    $or: [{ quantity: { $gt: 0 } }, { reserved: { $gt: 0 } }],
  });
  return Boolean(found);
}

async function hasChildren(nodeId) {
  const found = await InventoryNode.exists({ parent: nodeId });
  return Boolean(found);
}

async function referencedBySku(node) {
  if (!node.boxNumber) return false;
  const Product = mongoose.model("Product");
  const ProductSequence = mongoose.model("ProductSequence");
  const [product, sequence] = await Promise.all([
    Product.exists({
      $or: [{ homeBox: node._id }, { homeBoxNumber: node.boxNumber }],
    }),
    ProductSequence.exists({ boxNumber: node.boxNumber }),
  ]);
  return Boolean(product || sequence);
}

async function createNode(data = {}) {
  const type = data.type;
  if (!type) throw fail(400, "NODE_TYPE_REQUIRED");

  let parent = null;
  if (data.parent) {
    parent = await InventoryNode.findById(data.parent);
    if (!parent) throw fail(404, "PARENT_NOT_FOUND");
    if (parent.type === NODE_TYPES.BOX) throw fail(400, "BOX_HAS_NO_CHILDREN");
    if (parent.isActive === false) throw fail(400, "PARENT_INACTIVE");
  }

  const role = data.role || (parent && parent.role);
  if (!role) throw fail(400, "ROLE_REQUIRED");

  if (parent && parent.role !== role) {
    throw fail(400, "ROLE_MISMATCH");
  }

  let metalScope = data.metalScope || null;
  if (parent) {
    const zoneScope = await nearestZoneScope(parent);
    if (zoneScope && zoneScope !== METAL_SCOPES.MIXED) {
      if (metalScope && metalScope !== zoneScope) {
        throw fail(400, "METAL_SCOPE_MISMATCH");
      }
      metalScope = metalScope || zoneScope;
    }
  }
  if (!metalScope) metalScope = METAL_SCOPES.MIXED;

  let boxNumber = null;
  if (type === NODE_TYPES.BOX) {
    boxNumber = normalizeBoxNumber(data.boxNumber);
    if (!boxNumber) throw fail(400, "INVALID_BOX_NUMBER");
  }

  const ancestors = parent ? [...(parent.ancestors || []), parent._id] : [];
  const pathLabel = buildPathLabel(parent, data.name || `Node ${data.code || ""}`);

  const payload = {
    role,
    type,
    name: data.name,
    code: type === NODE_TYPES.BOX ? `BOX${boxNumber}` : data.code,
    legacyCodes: data.legacyCodes || [],
    parent: parent ? parent._id : null,
    ancestors,
    pathLabel,
    metalScope,
    categoryId: data.categoryId || null,
    subCategoryIds: data.subCategoryIds || [],
    sellableOnline: data.sellableOnline === true,
    capacity: data.capacity,
    position: data.position,
    boxKind: data.boxKind,
    notes: data.notes,
    isActive: data.isActive !== false,
    createdBy: data.createdBy || null,
  };

  if (type === NODE_TYPES.BOX) {
    payload.boxNumber = boxNumber;
    if (data.holdsStock !== undefined) payload.holdsStock = data.holdsStock;
  } else {
    payload.holdsStock = data.holdsStock === true;
  }

  try {
    const node = new InventoryNode(payload);
    await node.save();
    return node;
  } catch (err) {
    if (err && err.code === 11000) {
      if (err.keyPattern && err.keyPattern.boxNumber) {
        throw fail(409, "BOX_NUMBER_EXISTS");
      }
      throw fail(409, "NODE_CODE_EXISTS");
    }
    throw err;
  }
}

async function updateNode(id, data = {}) {
  const node = await InventoryNode.findById(id);
  if (!node) throw fail(404, "NODE_NOT_FOUND");

  if (node.type === NODE_TYPES.BOX) {
    if (data.code && String(data.code).toUpperCase() !== node.code) {
      throw fail(409, "BOX_CODE_IMMUTABLE");
    }
    if (data.boxNumber !== undefined) {
      const next = normalizeBoxNumber(data.boxNumber);
      if (next && next !== node.boxNumber) {
        if ((await hasStock(node._id)) || (await referencedBySku(node))) {
          throw fail(409, "BOX_NUMBER_IMMUTABLE");
        }
        node.boxNumber = next;
      }
    }
  } else if (data.boxNumber !== undefined) {
    throw fail(400, "BOX_NUMBER_NOT_ALLOWED");
  }

  if (data.isActive === false && node.isActive !== false) {
    if (await hasStock(node._id)) throw fail(409, "NON_ZERO_BALANCE");
    if (await hasChildren(node._id)) throw fail(409, "NODE_HAS_CHILDREN");
  }

  const oldPath = node.pathLabel;
  const nameChanged = data.name !== undefined && data.name !== node.name;

  const allowed = [
    "name",
    "categoryId",
    "subCategoryIds",
    "sellableOnline",
    "boxKind",
    "notes",
    "position",
    "capacity",
    "legacyCodes",
    "isActive",
    "metalScope",
  ];
  for (const key of allowed) {
    if (data[key] !== undefined) node[key] = data[key];
  }

  if (data.metalScope && node.parent) {
    const parent = await InventoryNode.findById(node.parent);
    const zoneScope = await nearestZoneScope(parent);
    if (
      zoneScope &&
      zoneScope !== METAL_SCOPES.MIXED &&
      data.metalScope !== zoneScope
    ) {
      throw fail(400, "METAL_SCOPE_MISMATCH");
    }
  }

  if (nameChanged) {
    node.pathLabel = buildPathLabel(
      node.parent ? await InventoryNode.findById(node.parent) : null,
      node.name
    );
  }

  try {
    await node.save();
  } catch (err) {
    if (err && err.code === 11000) {
      if (err.keyPattern && err.keyPattern.boxNumber) {
        throw fail(409, "BOX_NUMBER_EXISTS");
      }
      throw fail(409, "NODE_CODE_EXISTS");
    }
    throw err;
  }

  if (nameChanged && oldPath) {
    await rewriteDescendantPaths(node, oldPath);
  }

  return node;
}

async function rewriteDescendantPaths(node, oldPath) {
  const descendants = await InventoryNode.find({ ancestors: node._id });
  const operations = descendants.map((descendant) => ({
    updateOne: {
      filter: { _id: descendant._id },
      update: {
        $set: {
          pathLabel: `${node.pathLabel}${descendant.pathLabel.slice(oldPath.length)}`,
        },
      },
    },
  }));
  if (operations.length) {
    await InventoryNode.bulkWrite(operations);
  }
}

async function moveNode(id, newParentId) {
  const session = await mongoose.startSession();
  try {
    let moved;
    await session.withTransaction(async () => {
      const node = await InventoryNode.findById(id).session(session);
      if (!node) throw fail(404, "NODE_NOT_FOUND");

      let newParent = null;
      if (newParentId) {
        newParent = await InventoryNode.findById(newParentId).session(session);
        if (!newParent) throw fail(404, "PARENT_NOT_FOUND");
        if (String(newParent._id) === String(node._id)) {
          throw fail(400, "CANNOT_PARENT_TO_SELF");
        }
        if (
          (newParent.ancestors || []).some(
            (ancestor) => String(ancestor) === String(node._id)
          )
        ) {
          throw fail(400, "CANNOT_MOVE_INTO_DESCENDANT");
        }
        if (newParent.type === NODE_TYPES.BOX) {
          throw fail(400, "BOX_HAS_NO_CHILDREN");
        }
        if (newParent.role !== node.role) {
          throw fail(400, "ROLE_MISMATCH");
        }
        const zoneScope = await nearestZoneScope(newParent, session);
        if (
          zoneScope &&
          zoneScope !== METAL_SCOPES.MIXED &&
          node.metalScope &&
          node.metalScope !== zoneScope &&
          node.metalScope !== METAL_SCOPES.MIXED
        ) {
          throw fail(400, "METAL_SCOPE_MISMATCH");
        }
      }

      const oldPath = node.pathLabel;
      const newAncestors = newParent
        ? [...(newParent.ancestors || []), newParent._id]
        : [];
      const newPath = buildPathLabel(newParent, node.name);

      node.parent = newParent ? newParent._id : null;
      node.ancestors = newAncestors;
      node.pathLabel = newPath;
      await node.save({ session });

      const descendants = await InventoryNode.find({
        ancestors: node._id,
      }).session(session);

      if (descendants.length) {
        const operations = [];
        for (const descendant of descendants) {
          const ancestors = descendant.ancestors || [];
          const index = ancestors.findIndex(
            (ancestor) => String(ancestor) === String(node._id)
          );
          if (index === -1) continue;

          const tail = ancestors.slice(index + 1);
          const nextAncestors = [...newAncestors, node._id, ...tail];
          const nextPath = oldPath
            ? `${newPath}${descendant.pathLabel.slice(oldPath.length)}`
            : `${newPath} / ${descendant.name}`;

          operations.push({
            updateOne: {
              filter: { _id: descendant._id },
              update: {
                $set: { ancestors: nextAncestors, pathLabel: nextPath },
              },
            },
          });
        }
        if (operations.length) {
          await InventoryNode.bulkWrite(operations, { session });
        }
      }

      moved = node;
    });
    return moved;
  } finally {
    await session.endSession();
  }
}

async function deleteNode(id) {
  const node = await InventoryNode.findById(id);
  if (!node) throw fail(404, "NODE_NOT_FOUND");
  if (await hasChildren(node._id)) throw fail(409, "NODE_HAS_CHILDREN");
  if (await hasStock(node._id)) throw fail(409, "NON_ZERO_BALANCE");

  await InventoryNode.deleteOne({ _id: node._id });
  return { deleted: true, id: node._id };
}

async function getTree(filter = {}) {
  const nodes = await InventoryNode.find(filter).sort({ pathLabel: 1 }).lean();
  const map = new Map();
  for (const node of nodes) {
    map.set(String(node._id), { ...node, children: [] });
  }

  const roots = [];
  for (const node of map.values()) {
    if (node.parent && map.has(String(node.parent))) {
      map.get(String(node.parent)).children.push(node);
    } else {
      roots.push(node);
    }
  }
  return roots;
}

async function resolveNodeByAlias(alias) {
  if (!alias) return null;
  const clean = String(alias).trim().toUpperCase();
  const boxNumber = normalizeBoxNumber(clean);

  if (boxNumber && /^BOX[\s\-_]*0*\d+$/.test(clean)) {
    return InventoryNode.findOne({
      $or: [
        { boxNumber },
        { code: `BOX${boxNumber}` },
        { legacyCodes: clean },
      ],
    });
  }

  return InventoryNode.findOne({
    $or: [{ code: clean }, { legacyCodes: clean }],
  });
}

async function ensureDefaultParent() {
  let warehouse = await InventoryNode.findOne({ code: "MAIN_WAREHOUSE" });
  if (warehouse) return warehouse;

  try {
    warehouse = await createNode({
      role: NODE_ROLES.STORAGE,
      type: NODE_TYPES.WAREHOUSE,
      code: "MAIN_WAREHOUSE",
      name: "Main Warehouse",
      metalScope: METAL_SCOPES.MIXED,
      holdsStock: false,
    });
  } catch (err) {
    // Lost a race; another writer created it.
    if (err.statusCode === 409) {
      warehouse = await InventoryNode.findOne({ code: "MAIN_WAREHOUSE" });
    } else {
      throw err;
    }
  }
  return warehouse;
}

async function resolveOrCreateBox(boxNumber, options = {}) {
  const normalized = normalizeBoxNumber(boxNumber);
  if (!normalized) throw fail(400, "INVALID_BOX_NUMBER");

  let box = await InventoryNode.findOne({
    type: NODE_TYPES.BOX,
    boxNumber: normalized,
  });
  if (box) return box;

  let parent = null;
  if (options.parent) {
    parent = await InventoryNode.findById(options.parent);
    if (!parent) throw fail(404, "PARENT_NOT_FOUND");
  }
  if (!parent) parent = await ensureDefaultParent();

  const zoneScope = await nearestZoneScope(parent);
  let metalScope = options.metalScope || zoneScope || METAL_SCOPES.MIXED;
  if (
    zoneScope &&
    zoneScope !== METAL_SCOPES.MIXED &&
    metalScope !== zoneScope
  ) {
    throw fail(400, "METAL_SCOPE_MISMATCH");
  }

  try {
    box = await createNode({
      role: parent.role || NODE_ROLES.STORAGE,
      type: NODE_TYPES.BOX,
      name: options.name || `Box ${normalized}`,
      boxNumber: normalized,
      parent: parent._id,
      metalScope,
      categoryId: options.categoryId,
      capacity: options.capacity,
      position: options.position,
      boxKind: options.boxKind,
      legacyCodes: options.legacyCodes,
      sellableOnline:
        options.sellableOnline !== undefined ? options.sellableOnline : true,
      createdBy: options.actorId,
    });
  } catch (err) {
    if (err.statusCode === 409) {
      box = await InventoryNode.findOne({
        type: NODE_TYPES.BOX,
        boxNumber: normalized,
      });
    } else {
      throw err;
    }
  }

  return box;
}

/**
 * Q13 — resolve/create BOX{n}, store the product home box and post an
 * INITIAL_PLACEMENT movement.
 */
async function assignCatalogHomeBox({
  product,
  boxNumber,
  quantity = 1,
  actorId = null,
  sellableOnline = true,
  parent = null,
}) {
  const box = await resolveOrCreateBox(boxNumber, {
    actorId,
    sellableOnline,
    parent,
  });

  product.homeBox = box._id;
  product.homeBoxNumber = box.boxNumber;
  product.homeBoxCode = box.code;
  await product.save();

  if (quantity > 0) {
    await postMovement({
      type: MOVEMENT_TYPES.INITIAL_PLACEMENT,
      to: box._id,
      product: product._id,
      variant: null,
      quantity,
      reason: "Initial catalogue placement",
      reference: { kind: "CATALOG_PLACEMENT" },
      performedBy: actorId,
      unitNetWeight: product.netWeight,
      unitGrossWeight: product.grossWeight,
    });
  }

  return box;
}

async function assignVariantHomeBox({
  product,
  variant,
  boxNumber,
  quantity = 1,
  actorId = null,
  sellableOnline = true,
  parent = null,
}) {
  const box = await resolveOrCreateBox(boxNumber, {
    actorId,
    sellableOnline,
    parent,
  });

  variant.homeBox = box._id;
  variant.homeBoxNumber = box.boxNumber;
  variant.homeBoxCode = box.code;
  await variant.save();

  if (quantity > 0) {
    await postMovement({
      type: MOVEMENT_TYPES.INITIAL_PLACEMENT,
      to: box._id,
      product: product._id,
      variant: variant._id,
      quantity,
      reason: "Initial catalogue placement",
      reference: { kind: "CATALOG_PLACEMENT" },
      performedBy: actorId,
      unitNetWeight: variant.netWeight || product.netWeight,
      unitGrossWeight: variant.grossWeight || product.grossWeight,
    });
  }

  return box;
}

async function boxContents(boxId) {
  const box = await InventoryNode.findById(boxId);
  if (!box) throw fail(404, "NODE_NOT_FOUND");
  if (box.type !== NODE_TYPES.BOX) throw fail(400, "NOT_A_BOX");

  const [balances, tags] = await Promise.all([
    StockBalance.find({ node: box._id, quantity: { $gt: 0 } })
      .populate("product", "productTitle skuNo metalType")
      .populate("variant", "size stock")
      .lean(),
    RfidTag.find({ currentNode: box._id })
      .select("rfidCode product skuNo boxNumber tagKind status")
      .lean(),
  ]);

  const totalQuantity = balances.reduce((sum, b) => sum + b.quantity, 0);
  const totalNetWeight = balances.reduce(
    (sum, b) => sum + (b.totalNetWeight || 0),
    0
  );
  const totalGrossWeight = balances.reduce(
    (sum, b) => sum + (b.totalGrossWeight || 0),
    0
  );

  return {
    box,
    balances,
    tags,
    totals: { totalQuantity, totalNetWeight, totalGrossWeight },
  };
}

async function openBox(boxId, { reason, actorId } = {}) {
  const box = await InventoryNode.findById(boxId);
  if (!box) throw fail(404, "NODE_NOT_FOUND");
  if (box.type !== NODE_TYPES.BOX) throw fail(400, "NOT_A_BOX");
  if (!reason) throw fail(400, "OPEN_REASON_REQUIRED");
  if (box.lock && box.lock.isLocked) throw fail(409, "BOX_LOCKED");

  box.auditState = AUDIT_STATES.OPEN;
  box.seal = box.seal || {};
  box.seal.movementWatermark = new Date();
  await box.save();

  return { box, reason, openedBy: actorId || null, openedAt: new Date() };
}

async function resealBox(boxId, { sealId, actorId } = {}) {
  const box = await InventoryNode.findById(boxId);
  if (!box) throw fail(404, "NODE_NOT_FOUND");
  if (box.type !== NODE_TYPES.BOX) throw fail(400, "NOT_A_BOX");
  if (box.lock && box.lock.isLocked) throw fail(409, "BOX_LOCKED");

  const now = new Date();
  box.auditState = AUDIT_STATES.SEALED;
  box.seal = {
    sealId: sealId || box.seal?.sealId || `SEAL-${crypto.randomBytes(4).toString("hex").toUpperCase()}`,
    epcHash: box.seal?.epcHash || null,
    sealedAt: now,
    sealedBy: actorId || null,
    lastVerifiedAt: now,
    movementWatermark: now,
  };
  await box.save();

  return { box };
}

/**
 * Record a movement's effect on the ledger; exposed for completeness/tests.
 */
async function boxHistory(boxId) {
  return StockMovement.find({ $or: [{ from: boxId }, { to: boxId }] })
    .sort({ createdAt: -1 })
    .lean();
}

module.exports = {
  normalizeBoxNumber,
  createNode,
  updateNode,
  moveNode,
  deleteNode,
  getTree,
  resolveNodeByAlias,
  resolveOrCreateBox,
  ensureDefaultParent,
  assignCatalogHomeBox,
  assignVariantHomeBox,
  boxContents,
  openBox,
  resealBox,
  boxHistory,
  hasStock,
  hasChildren,
};
