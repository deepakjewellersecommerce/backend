const mongoose = require("mongoose");
const Role = require("../models/role.model");
const { InventoryNode } = require("../models/inventory-node.model");
const Admin = require("../models/admin.model");
const { SystemSetting, getSetting } = require("../models/system-setting.model");
const { recordAudit } = require("../services/audit-log.service");
const { invalidateRateLimitSettingsCache } = require("../middlewares/rateLimiter");
const { successRes, errorRes } = require("../utility");
const catchAsync = require("../utility/catch-async");

async function writeSetting(key, value, admin) {
  await SystemSetting.findOneAndUpdate(
    { key },
    {
      $set: {
        value,
        category: String(key).split(".")[0],
        updatedBy: admin._id,
      },
    },
    { upsert: true, new: true, setDefaultsOnInsert: true }
  );
}

function asPositiveInt(value, fallback) {
  const number = Number(value);
  if (!Number.isFinite(number) || number <= 0) return fallback;
  return Math.floor(number);
}

async function readSecuritySettings() {
  const [
    idleMinutes,
    absoluteHours,
    enabled,
    perIpPerMinute,
    perUserPerMinute,
    authPer15Minutes,
  ] = await Promise.all([
    getSetting("session.idleMinutes", 15),
    getSetting("session.absoluteHours", 12),
    getSetting("security.rateLimit.enabled", true),
    getSetting("security.rateLimit.perIpPerMinute", 300),
    getSetting("security.rateLimit.perUserPerMinute", 120),
    getSetting("security.rateLimit.authPer15Minutes", 5),
  ]);

  return {
    session: {
      idleMinutes: Number(idleMinutes) || 15,
      absoluteHours: Number(absoluteHours) || 12,
    },
    rateLimit: {
      enabled: enabled !== false,
      perIpPerMinute: Number(perIpPerMinute) || 300,
      perUserPerMinute: Number(perUserPerMinute) || 120,
      authPer15Minutes: Number(authPer15Minutes) || 5,
    },
  };
}

module.exports.getSecuritySettings = catchAsync(async (req, res) => {
  return successRes(res, await readSecuritySettings());
});

module.exports.updateSecuritySettings = catchAsync(async (req, res) => {
  const body = req.body || {};
  const before = await readSecuritySettings();

  const session = body.session || {};
  const rateLimit = body.rateLimit || {};

  if (session.idleMinutes !== undefined) {
    await writeSetting(
      "session.idleMinutes",
      asPositiveInt(session.idleMinutes, before.session.idleMinutes),
      req.admin
    );
  }
  if (session.absoluteHours !== undefined) {
    await writeSetting(
      "session.absoluteHours",
      asPositiveInt(session.absoluteHours, before.session.absoluteHours),
      req.admin
    );
  }
  if (rateLimit.enabled !== undefined) {
    await writeSetting(
      "security.rateLimit.enabled",
      Boolean(rateLimit.enabled),
      req.admin
    );
  }
  if (rateLimit.perIpPerMinute !== undefined) {
    await writeSetting(
      "security.rateLimit.perIpPerMinute",
      asPositiveInt(rateLimit.perIpPerMinute, before.rateLimit.perIpPerMinute),
      req.admin
    );
  }
  if (rateLimit.perUserPerMinute !== undefined) {
    await writeSetting(
      "security.rateLimit.perUserPerMinute",
      asPositiveInt(rateLimit.perUserPerMinute, before.rateLimit.perUserPerMinute),
      req.admin
    );
  }
  if (rateLimit.authPer15Minutes !== undefined) {
    await writeSetting(
      "security.rateLimit.authPer15Minutes",
      asPositiveInt(rateLimit.authPer15Minutes, before.rateLimit.authPer15Minutes),
      req.admin
    );
  }

  invalidateRateLimitSettingsCache();
  const after = await readSecuritySettings();

  await recordAudit({
    action: "SETTING_UPDATE",
    entityType: "SYSTEM_SETTING",
    actor: req.admin._id,
    actorEmail: req.admin.email,
    targetType: "SystemSetting",
    before,
    after,
    ip: req.ip,
    userAgent: req.headers["user-agent"],
  });

  return successRes(res, after);
});

module.exports.getAccessSettings = catchAsync(async (req, res) => {
  const [zones, locations, roles] = await Promise.all([
    InventoryNode.find({ type: "ZONE", isActive: { $ne: false } })
      .select("_id name code metalScope")
      .sort({ name: 1 })
      .lean(),
    InventoryNode.find({
      type: { $in: ["WAREHOUSE", "ZONE"] },
      isActive: { $ne: false },
    })
      .select("_id name code type")
      .sort({ name: 1 })
      .lean(),
    Role.find({ isActive: { $ne: false } })
      .select("_id name permissions zoneAccessMode zoneGrants")
      .lean(),
  ]);

  const rolesWithInventoryButNoZones = roles
    .filter((role) => {
      const hasInventory = (role.permissions || []).some((permission) =>
        String(permission.key).startsWith("inventory.")
      );
      const hasZones =
        role.zoneAccessMode === "ALL" ||
        (Array.isArray(role.zoneGrants) && role.zoneGrants.length > 0);
      return hasInventory && !hasZones;
    })
    .map((role) => ({ _id: role._id, name: role.name }));

  const employeeCount = await Admin.countDocuments({});

  // Unassigned = active, non-super employee with no role, or a role that grants
  // no zone access (not ALL and no zoneGrants). Super admins bypass zone checks.
  const noZoneRoleIds = roles
    .filter(
      (role) =>
        role.zoneAccessMode !== "ALL" &&
        !(Array.isArray(role.zoneGrants) && role.zoneGrants.length > 0)
    )
    .map((role) => role._id);
  const unassignedEmployees = await Admin.countDocuments({
    status: { $ne: "DISABLED" },
    isActive: { $ne: false },
    isSuperAdmin: { $ne: true },
    $or: [{ role: null }, { role: { $in: noZoneRoleIds } }],
  });

  return successRes(res, {
    locations,
    zones,
    employeeCount,
    unassignedEmployees,
    roles: roles.map((role) => ({
      _id: role._id,
      name: role.name,
      zoneAccessMode: role.zoneAccessMode,
      zoneGrants: role.zoneGrants || [],
    })),
    warnings: {
      rolesWithInventoryButNoZones,
    },
  });
});

module.exports.updateAccessSettings = catchAsync(async (req, res) => {
  const body = req.body || {};
  const roleId = body.roleId;

  if (!roleId || !mongoose.Types.ObjectId.isValid(String(roleId))) {
    return errorRes(res, 400, "A valid roleId is required.");
  }

  const role = await Role.findById(roleId);
  if (!role) return errorRes(res, 404, "Role not found.");

  const before = {
    zoneAccessMode: role.zoneAccessMode,
    zoneGrants: role.zoneGrants,
  };

  if (body.zoneAccessMode !== undefined) {
    if (!["ALL", "GRANTED"].includes(body.zoneAccessMode)) {
      return errorRes(res, 400, "zoneAccessMode must be ALL or GRANTED.");
    }
    role.zoneAccessMode = body.zoneAccessMode;
  }

  if (body.zoneGrants !== undefined) {
    if (!Array.isArray(body.zoneGrants)) {
      return errorRes(res, 400, "zoneGrants must be an array.");
    }

    const strongest = new Map();
    for (const raw of body.zoneGrants) {
      const zoneId = raw && (raw.zone && raw.zone._id ? raw.zone._id : raw.zone);
      const level = raw && raw.level === "WRITE" ? "WRITE" : "READ";
      if (!zoneId || !mongoose.Types.ObjectId.isValid(String(zoneId))) {
        return errorRes(res, 400, "Every zone grant needs a valid zone id.");
      }
      const node = await InventoryNode.findOne({
        _id: zoneId,
        type: "ZONE",
      })
        .select("_id")
        .lean();
      if (!node) return errorRes(res, 400, `Zone not found: ${zoneId}`);
      const key = String(zoneId);
      const existing = strongest.get(key);
      strongest.set(
        key,
        existing === "WRITE" || level === "WRITE" ? "WRITE" : "READ"
      );
    }
    role.zoneGrants = Array.from(strongest.entries()).map(([zone, level]) => ({
      zone,
      level,
    }));
  }

  role.updatedBy = req.admin._id;
  await role.save();

  await recordAudit({
    action: "ZONE_ACCESS_CHANGE",
    entityType: "ROLE",
    entityId: role._id,
    actor: req.admin._id,
    actorEmail: req.admin.email,
    targetType: "Role",
    targetId: role._id,
    before,
    after: {
      zoneAccessMode: role.zoneAccessMode,
      zoneGrants: role.zoneGrants,
    },
    ip: req.ip,
    userAgent: req.headers["user-agent"],
  });

  return successRes(res, {
    role: {
      _id: role._id,
      name: role.name,
      zoneAccessMode: role.zoneAccessMode,
      zoneGrants: role.zoneGrants,
    },
  });
});

async function readCompanySettings() {
  const [legalName, gstin, address] = await Promise.all([
    getSetting("company.legalName", ""),
    getSetting("company.gstin", ""),
    getSetting("company.address", ""),
  ]);
  return {
    legalName: legalName || "",
    gstin: gstin || "",
    address: address || "",
  };
}

module.exports.getCompanySettings = catchAsync(async (req, res) => {
  return successRes(res, await readCompanySettings());
});

module.exports.updateCompanySettings = catchAsync(async (req, res) => {
  const body = req.body || {};
  const before = await readCompanySettings();

  if (body.legalName !== undefined) {
    await writeSetting("company.legalName", String(body.legalName), req.admin);
  }
  if (body.gstin !== undefined) {
    await writeSetting("company.gstin", String(body.gstin), req.admin);
  }
  if (body.address !== undefined) {
    await writeSetting("company.address", String(body.address), req.admin);
  }

  const after = await readCompanySettings();

  await recordAudit({
    action: "SETTING_UPDATE",
    entityType: "SYSTEM_SETTING",
    actor: req.admin._id,
    actorEmail: req.admin.email,
    targetType: "SystemSetting",
    before,
    after,
    ip: req.ip,
    userAgent: req.headers["user-agent"],
  });

  return successRes(res, after);
});
