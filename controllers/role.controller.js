const mongoose = require("mongoose");
const Role = require("../models/role.model");
const Admin = require("../models/admin.model");
const InventoryNode = require("../models/inventory-node.model");
const {
  PERMISSION_CATALOG,
  isValidPermissionKey,
} = require("../config/permissions");
const { recordAudit } = require("../services/audit-log.service");
const { successRes, errorRes } = require("../utility");
const catchAsync = require("../utility/catch-async");

const CATALOG_BY_KEY = new Map(PERMISSION_CATALOG.map((entry) => [entry.key, entry]));

function httpError(statusCode, message) {
  const error = new Error(message);
  error.statusCode = statusCode;
  return error;
}

/**
 * Normalize incoming permissions:
 *   - reject unknown keys
 *   - auto-add `module.view` when any action in that module is selected
 *   - assign a scope only to location-based keys (ASSIGNED by default)
 *   - drop duplicates
 */
function normalizePermissions(input) {
  if (input === undefined || input === null) return [];
  if (!Array.isArray(input)) {
    throw httpError(400, "permissions must be an array.");
  }

  const result = [];
  const seen = new Set();

  const add = (key, requestedScope) => {
    if (!isValidPermissionKey(key)) {
      throw httpError(400, `Unknown permission key: ${key}`);
    }
    if (seen.has(key)) return;

    const entry = CATALOG_BY_KEY.get(key);
    if (entry && entry.locationBased) {
      const scope = requestedScope === "ALL" ? "ALL" : "ASSIGNED";
      result.push({ key, scope });
    } else {
      result.push({ key });
    }
    seen.add(key);
  };

  for (const raw of input) {
    const key = typeof raw === "string" ? raw : raw && raw.key;
    if (!key) throw httpError(400, "Every permission needs a key.");

    const requestedScope = typeof raw === "object" ? raw.scope : undefined;
    add(String(key), requestedScope);

    // Ticking any action auto-adds that module's `view`.
    const moduleName = String(key).split(".")[0];
    const viewKey = `${moduleName}.view`;
    if (isValidPermissionKey(viewKey)) {
      add(viewKey, requestedScope);
    }
  }

  return result;
}

async function normalizeZoneGrants(input) {
  if (input === undefined || input === null) return [];
  if (!Array.isArray(input)) {
    throw httpError(400, "zoneGrants must be an array.");
  }

  const strongest = new Map();
  for (const raw of input) {
    const zoneId = raw && (raw.zone && raw.zone._id ? raw.zone._id : raw.zone);
    const level = raw && raw.level === "WRITE" ? "WRITE" : "READ";

    if (!zoneId || !mongoose.Types.ObjectId.isValid(String(zoneId))) {
      throw httpError(400, "Every zone grant needs a valid zone id.");
    }

    const node = await InventoryNode.findOne({
      _id: zoneId,
      type: "ZONE",
    })
      .select("_id")
      .lean();

    if (!node) {
      throw httpError(400, `Zone not found: ${zoneId}`);
    }

    const key = String(zoneId);
    const existing = strongest.get(key);
    // WRITE implies READ, so the strongest grant wins and no duplicate is kept.
    strongest.set(key, existing === "WRITE" || level === "WRITE" ? "WRITE" : "READ");
  }

  return Array.from(strongest.entries()).map(([zone, level]) => ({
    zone,
    level,
  }));
}

function roleEmployeeCounts(roleIds) {
  return Admin.aggregate([
    { $match: { role: { $in: roleIds } } },
    { $group: { _id: "$role", count: { $sum: 1 } } },
  ]);
}

module.exports.getPermissionCatalog = (req, res) => {
  return successRes(res, {
    catalog: PERMISSION_CATALOG,
  });
};

module.exports.listRoles = catchAsync(async (req, res) => {
  const roles = await Role.find({}).sort({ name: 1 }).lean();
  const counts = await roleEmployeeCounts(roles.map((role) => role._id));
  const countByRole = new Map(counts.map((row) => [String(row._id), row.count]));

  return successRes(res, {
    items: roles.map((role) => ({
      ...role,
      employeeCount: countByRole.get(String(role._id)) || 0,
    })),
  });
});

module.exports.createRole = catchAsync(async (req, res) => {
  const body = req.body || {};
  if (!body.name || !String(body.name).trim()) {
    return errorRes(res, 400, "Role name is required.");
  }

  const permissions = normalizePermissions(body.permissions);
  const zoneGrants = await normalizeZoneGrants(body.zoneGrants);
  const zoneAccessMode =
    body.zoneAccessMode === "ALL" ? "ALL" : "GRANTED";

  let role;
  try {
    role = await Role.create({
      name: String(body.name).trim(),
      description: body.description,
      permissions,
      requireTotp: Boolean(body.requireTotp),
      zoneAccessMode,
      zoneGrants,
      isActive: body.isActive === undefined ? true : Boolean(body.isActive),
      createdBy: req.admin._id,
      updatedBy: req.admin._id,
    });
  } catch (err) {
    if (err && err.code === 11000) {
      return errorRes(res, 409, "A role with that name already exists.");
    }
    throw err;
  }

  await recordAudit({
    action: "ROLE_CREATE",
    entityType: "ROLE",
    entityId: role._id,
    actor: req.admin._id,
    actorEmail: req.admin.email,
    targetType: "Role",
    targetId: role._id,
    after: role.toObject(),
    ip: req.ip,
    userAgent: req.headers["user-agent"],
  });
  if (permissions.length > 0) {
    await recordAudit({
      action: "PERMISSION_CHANGE",
      entityType: "PERMISSION",
      entityId: role._id,
      actor: req.admin._id,
      actorEmail: req.admin.email,
      targetType: "Role",
      targetId: role._id,
      after: permissions,
      ip: req.ip,
      userAgent: req.headers["user-agent"],
    });
  }

  return successRes(res, { role });
});

module.exports.getRole = catchAsync(async (req, res) => {
  if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
    return errorRes(res, 404, "Role not found.");
  }

  const role = await Role.findById(req.params.id).lean();
  if (!role) return errorRes(res, 404, "Role not found.");

  const employeeCount = await Admin.countDocuments({ role: role._id });
  return successRes(res, { role: { ...role, employeeCount } });
});

module.exports.updateRole = catchAsync(async (req, res) => {
  if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
    return errorRes(res, 404, "Role not found.");
  }

  const role = await Role.findById(req.params.id);
  if (!role) return errorRes(res, 404, "Role not found.");

  const body = req.body || {};
  const before = role.toObject();
  const beforePermissions = JSON.stringify(role.permissions || []);

  if (body.name !== undefined) {
    if (!String(body.name).trim()) {
      return errorRes(res, 400, "Role name cannot be empty.");
    }
    role.name = String(body.name).trim();
  }
  if (body.description !== undefined) role.description = body.description;
  if (body.permissions !== undefined) {
    role.permissions = normalizePermissions(body.permissions);
  }
  if (body.zoneGrants !== undefined) {
    role.zoneGrants = await normalizeZoneGrants(body.zoneGrants);
  }
  if (body.zoneAccessMode !== undefined) {
    if (!["ALL", "GRANTED"].includes(body.zoneAccessMode)) {
      return errorRes(res, 400, "zoneAccessMode must be ALL or GRANTED.");
    }
    role.zoneAccessMode = body.zoneAccessMode;
  }
  if (body.requireTotp !== undefined) {
    role.requireTotp = Boolean(body.requireTotp);
  }
  if (body.isActive !== undefined) role.isActive = Boolean(body.isActive);
  role.updatedBy = req.admin._id;

  try {
    await role.save();
  } catch (err) {
    if (err && err.code === 11000) {
      return errorRes(res, 409, "A role with that name already exists.");
    }
    throw err;
  }

  await recordAudit({
    action: "ROLE_UPDATE",
    entityType: "ROLE",
    entityId: role._id,
    actor: req.admin._id,
    actorEmail: req.admin.email,
    targetType: "Role",
    targetId: role._id,
    before,
    after: role.toObject(),
    ip: req.ip,
    userAgent: req.headers["user-agent"],
  });

  const permissionsChanged =
    JSON.stringify(role.permissions || []) !== beforePermissions;
  if (permissionsChanged) {
    await recordAudit({
      action: "PERMISSION_CHANGE",
      entityType: "PERMISSION",
      entityId: role._id,
      actor: req.admin._id,
      actorEmail: req.admin.email,
      targetType: "Role",
      targetId: role._id,
      before: JSON.parse(beforePermissions),
      after: role.permissions,
      ip: req.ip,
      userAgent: req.headers["user-agent"],
    });
  }
  if (body.zoneGrants !== undefined || body.zoneAccessMode !== undefined) {
    await recordAudit({
      action: "ZONE_ACCESS_CHANGE",
      entityType: "ROLE",
      entityId: role._id,
      actor: req.admin._id,
      actorEmail: req.admin.email,
      targetType: "Role",
      targetId: role._id,
      after: {
        zoneAccessMode: role.zoneAccessMode,
        zoneGrants: role.zoneGrants,
      },
      ip: req.ip,
      userAgent: req.headers["user-agent"],
    });
  }

  return successRes(res, { role });
});

module.exports.deleteRole = catchAsync(async (req, res) => {
  if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
    return errorRes(res, 404, "Role not found.");
  }

  const role = await Role.findById(req.params.id);
  if (!role) return errorRes(res, 404, "Role not found.");

  const assigned = await Admin.countDocuments({ role: role._id });
  if (assigned > 0) {
    return errorRes(
      res,
      409,
      "This role still has assigned employees. Reassign them before deleting."
    );
  }

  const before = role.toObject();
  await Role.deleteOne({ _id: role._id });

  await recordAudit({
    action: "ROLE_DELETE",
    entityType: "ROLE",
    entityId: role._id,
    actor: req.admin._id,
    actorEmail: req.admin.email,
    targetType: "Role",
    targetId: role._id,
    before,
    ip: req.ip,
    userAgent: req.headers["user-agent"],
  });

  return successRes(res, { message: "Role deleted." });
});
