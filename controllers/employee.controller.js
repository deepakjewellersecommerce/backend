const { escapeRegex } = require("../utility/escape-regex");
const crypto = require("crypto");
const mongoose = require("mongoose");
const bcrypt = require("bcrypt");
const Admin = require("../models/admin.model");
const Role = require("../models/role.model");
const InventoryNode = require("../models/inventory-node.model");
const { recordAudit } = require("../services/audit-log.service");
const { revokeAllSessions } = require("../services/admin-session.service");
const { successRes, errorRes } = require("../utility");
const catchAsync = require("../utility/catch-async");

function httpError(statusCode, message) {
  const error = new Error(message);
  error.statusCode = statusCode;
  return error;
}

function generateTempPassword() {
  return crypto.randomBytes(9).toString("base64url");
}

function sanitizeAdmin(admin) {
  if (!admin) return null;
  const role = admin.role && admin.role.name ? admin.role : null;
  return {
    _id: admin._id,
    name: admin.name,
    email: admin.email,
    phone: admin.phone || null,
    employeeCode: admin.employeeCode || null,
    role: role
      ? { _id: role._id, name: role.name, isActive: role.isActive !== false }
      : null,
    locations: admin.locations || [],
    workLocations: admin.workLocations || [],
    isSuperAdmin: admin.isSuperAdmin === true,
    status: Admin.isDisabled(admin) ? "DISABLED" : "ACTIVE",
    isActive: admin.isActive !== false,
    totpEnabled: Boolean(admin.totp && admin.totp.enabled),
    mustChangePassword: Boolean(admin.mustChangePassword),
    lastLoginAt: admin.lastLoginAt || null,
    createdAt: admin.createdAt,
    updatedAt: admin.updatedAt,
  };
}

async function resolveRole(roleId) {
  if (roleId === undefined) return undefined;
  if (roleId === null || roleId === "") return null;
  if (!mongoose.Types.ObjectId.isValid(String(roleId))) {
    throw httpError(400, "Invalid role id.");
  }
  const role = await Role.findById(roleId)
    .select("_id name isActive")
    .lean();
  if (!role) throw httpError(400, "Role not found.");
  return role._id;
}

async function resolveLocations(input) {
  if (input === undefined) return undefined;
  if (!Array.isArray(input)) throw httpError(400, "Locations must be an array.");

  const ids = [];
  for (const raw of input) {
    const id = raw && raw._id ? raw._id : raw;
    if (!id || !mongoose.Types.ObjectId.isValid(String(id))) {
      throw httpError(400, "Invalid location id.");
    }
    if (!ids.some((existing) => String(existing) === String(id))) {
      ids.push(id);
    }
  }

  if (ids.length > 0) {
    const count = await InventoryNode.countDocuments({ _id: { $in: ids } });
    if (count !== ids.length) {
      throw httpError(400, "One or more locations do not exist.");
    }
  }
  return ids;
}

async function countOtherActiveSuperAdmins(excludeId) {
  return Admin.countDocuments({
    _id: { $ne: excludeId },
    isSuperAdmin: true,
    isActive: { $ne: false },
    status: { $ne: "DISABLED" },
  });
}

function isActiveSuperAdmin(admin) {
  return (
    admin &&
    admin.isSuperAdmin === true &&
    admin.isActive !== false &&
    admin.status !== "DISABLED"
  );
}

module.exports.listEmployees = catchAsync(async (req, res) => {
  const page = Math.max(1, parseInt(req.query.page, 10) || 1);
  const limit = Math.min(100, Math.max(1, parseInt(req.query.limit, 10) || 20));
  const filter = {};

  if (req.query.role) {
    if (!mongoose.Types.ObjectId.isValid(String(req.query.role))) {
      return errorRes(res, 400, "Invalid role filter.");
    }
    filter.role = req.query.role;
  }
  if (req.query.status) {
    if (req.query.status === "DISABLED") {
      filter.$or = [{ status: "DISABLED" }, { isActive: false }];
    } else if (req.query.status === "ACTIVE") {
      filter.status = "ACTIVE";
      filter.isActive = true;
    }
  }
  if (req.query.location) {
    if (!mongoose.Types.ObjectId.isValid(String(req.query.location))) {
      return errorRes(res, 400, "Invalid location filter.");
    }
    filter.$and = [
      ...(filter.$and || []),
      {
        $or: [
          { locations: req.query.location },
          { workLocations: req.query.location },
        ],
      },
    ];
  }
  if (req.query.search) {
    const term = String(req.query.search).trim();
    if (term) {
      filter.$and = [
        ...(filter.$and || []),
        {
          $or: [
            { name: { $regex: escapeRegex(term), $options: "i" } },
            { email: { $regex: escapeRegex(term), $options: "i" } },
            { employeeCode: { $regex: escapeRegex(term), $options: "i" } },
          ],
        },
      ];
    }
  }

  const [total, employees] = await Promise.all([
    Admin.countDocuments(filter),
    Admin.find(filter)
      .select("-password -totp.secretEnc -totp.recoveryCodesHash")
      .populate({ path: "role", select: "name isActive" })
      .sort({ createdAt: -1 })
      .skip((page - 1) * limit)
      .limit(limit)
      .lean(),
  ]);

  return successRes(res, {
    items: employees.map(sanitizeAdmin),
    page,
    limit,
    total,
    totalPages: Math.ceil(total / limit) || 0,
  });
});

module.exports.createEmployee = catchAsync(async (req, res) => {
  const body = req.body || {};
  if (!body.name || !body.email) {
    return errorRes(res, 400, "Name and email are required.");
  }

  const existing = await Admin.findOne({ email: String(body.email).toLowerCase() });
  if (existing) return errorRes(res, 409, "An account with that email already exists.");

  const roleId = await resolveRole(body.role);
  const locationsInput =
    body.locations !== undefined ? body.locations : body.workLocations;
  const locations = await resolveLocations(locationsInput);

  const providedPassword = body.password ? String(body.password) : null;
  if (providedPassword && providedPassword.length < 8) {
    return errorRes(res, 400, "The password must be at least 8 characters.");
  }
  const tempPassword = providedPassword ? null : generateTempPassword();
  const hashed = await bcrypt.hash(providedPassword || tempPassword, 10);

  const disabled = body.status === "DISABLED" || body.isActive === false;

  let employee;
  try {
    employee = await Admin.create({
      name: String(body.name).trim(),
      email: String(body.email).toLowerCase().trim(),
      password: hashed,
      phone: body.phone,
      employeeCode: body.employeeCode || undefined,
      role: roleId === undefined ? null : roleId,
      locations: locations || [],
      workLocations: locations || [],
      isSuperAdmin: Boolean(body.isSuperAdmin),
      status: disabled ? "DISABLED" : "ACTIVE",
      isActive: !disabled,
      mustChangePassword: body.mustChangePassword === undefined
        ? !providedPassword
        : Boolean(body.mustChangePassword),
      createdBy: req.admin._id,
    });
  } catch (err) {
    if (err && err.code === 11000) {
      return errorRes(res, 409, "An account with that email or employee code already exists.");
    }
    throw err;
  }

  await employee.populate({ path: "role", select: "name isActive" });

  await recordAudit({
    action: "ADMIN_CREATE",
    entityType: "EMPLOYEE",
    entityId: employee._id,
    actor: req.admin._id,
    actorEmail: req.admin.email,
    targetType: "Admin",
    targetId: employee._id,
    after: sanitizeAdmin(employee),
    ip: req.ip,
    userAgent: req.headers["user-agent"],
  });

  return successRes(res, {
    employee: sanitizeAdmin(employee),
    tempPassword: tempPassword || undefined,
  });
});

module.exports.getEmployee = catchAsync(async (req, res) => {
  if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
    return errorRes(res, 404, "Employee not found.");
  }

  const employee = await Admin.findById(req.params.id)
    .select("-password -totp.secretEnc -totp.recoveryCodesHash")
    .populate({ path: "role", select: "name isActive" })
    .lean();

  if (!employee) return errorRes(res, 404, "Employee not found.");
  return successRes(res, { employee: sanitizeAdmin(employee) });
});

module.exports.updateEmployee = catchAsync(async (req, res) => {
  if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
    return errorRes(res, 404, "Employee not found.");
  }

  const employee = await Admin.findById(req.params.id);
  if (!employee) return errorRes(res, 404, "Employee not found.");

  const body = req.body || {};
  const before = sanitizeAdmin(employee);
  const wasDisabled = Admin.isDisabled(employee);

  const nextIsSuperAdmin =
    body.isSuperAdmin !== undefined
      ? Boolean(body.isSuperAdmin)
      : employee.isSuperAdmin === true;

  let nextDisabled = Admin.isDisabled(employee);
  if (body.status !== undefined) {
    nextDisabled = body.status === "DISABLED";
  } else if (body.isActive !== undefined) {
    nextDisabled = body.isActive === false;
  }

  // Last-super-admin guard: never allow demotion or disable of the final one.
  if (
    isActiveSuperAdmin(employee) &&
    (!nextIsSuperAdmin || nextDisabled)
  ) {
    const others = await countOtherActiveSuperAdmins(employee._id);
    if (others === 0) {
      return errorRes(
        res,
        409,
        "Cannot disable or demote the last active super admin."
      );
    }
  }

  if (body.name !== undefined) employee.name = String(body.name).trim();
  if (body.email !== undefined) {
    employee.email = String(body.email).toLowerCase().trim();
  }
  if (body.phone !== undefined) employee.phone = body.phone;
  if (body.employeeCode !== undefined) {
    employee.employeeCode = body.employeeCode || undefined;
  }
  if (body.role !== undefined) employee.role = await resolveRole(body.role);
  if (body.locations !== undefined || body.workLocations !== undefined) {
    const locations = await resolveLocations(
      body.locations !== undefined ? body.locations : body.workLocations
    );
    employee.locations = locations;
    employee.workLocations = locations;
  }
  if (body.isSuperAdmin !== undefined) {
    employee.isSuperAdmin = nextIsSuperAdmin;
  }
  if (body.mustChangePassword !== undefined) {
    employee.mustChangePassword = Boolean(body.mustChangePassword);
  }

  employee.status = nextDisabled ? "DISABLED" : "ACTIVE";
  employee.isActive = !nextDisabled;

  if (nextDisabled && !wasDisabled) {
    employee.tokenVersion = (employee.tokenVersion || 0) + 1;
    await revokeAllSessions(employee._id);
  }

  try {
    await employee.save();
  } catch (err) {
    if (err && err.code === 11000) {
      return errorRes(res, 409, "An account with that email or employee code already exists.");
    }
    throw err;
  }

  await employee.populate({ path: "role", select: "name isActive" });

  let action = "ADMIN_UPDATE";
  if (wasDisabled && !nextDisabled) action = "ADMIN_ENABLE";
  else if (!wasDisabled && nextDisabled) action = "ADMIN_DISABLE";
  await recordAudit({
    action,
    entityType: "EMPLOYEE",
    entityId: employee._id,
    actor: req.admin._id,
    actorEmail: req.admin.email,
    targetType: "Admin",
    targetId: employee._id,
    before,
    after: sanitizeAdmin(employee),
    ip: req.ip,
    userAgent: req.headers["user-agent"],
  });

  return successRes(res, { employee: sanitizeAdmin(employee) });
});

module.exports.resetEmployeePassword = catchAsync(async (req, res) => {
  if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
    return errorRes(res, 404, "Employee not found.");
  }

  const employee = await Admin.findById(req.params.id);
  if (!employee) return errorRes(res, 404, "Employee not found.");

  const provided = req.body && req.body.newPassword;
  if (provided && String(provided).length < 8) {
    return errorRes(res, 400, "The new password must be at least 8 characters.");
  }
  const tempPassword = provided ? String(provided) : generateTempPassword();
  const hashed = await bcrypt.hash(tempPassword, 10);

  await Admin.updateOne(
    { _id: employee._id },
    {
      $set: {
        password: hashed,
        mustChangePassword: true,
      },
      $inc: { tokenVersion: 1 },
    }
  );
  await revokeAllSessions(employee._id);

  await recordAudit({
    action: "ADMIN_PASSWORD_RESET",
    entityType: "EMPLOYEE",
    entityId: employee._id,
    actor: req.admin._id,
    actorEmail: req.admin.email,
    targetType: "Admin",
    targetId: employee._id,
    ip: req.ip,
    userAgent: req.headers["user-agent"],
  });

  return successRes(res, {
    employeeId: employee._id,
    tempPassword: provided ? undefined : tempPassword,
    message: "Password reset. The employee must sign in again.",
  });
});

module.exports.resetEmployeeTotp = catchAsync(async (req, res) => {
  if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
    return errorRes(res, 404, "Employee not found.");
  }

  const employee = await Admin.findById(req.params.id);
  if (!employee) return errorRes(res, 404, "Employee not found.");

  await Admin.updateOne(
    { _id: employee._id },
    {
      $set: {
        "totp.enabled": false,
        "totp.secretEnc": null,
        "totp.recoveryCodesHash": [],
        "totp.confirmedAt": null,
        "totp.lastUsedStep": 0,
        "totp.failedAttempts": 0,
        "totp.lockedUntil": null,
      },
      $inc: { tokenVersion: 1 },
    }
  );
  await revokeAllSessions(employee._id);

  await recordAudit({
    action: "ADMIN_RESET_TOTP",
    entityType: "EMPLOYEE",
    entityId: employee._id,
    actor: req.admin._id,
    actorEmail: req.admin.email,
    targetType: "Admin",
    targetId: employee._id,
    ip: req.ip,
    userAgent: req.headers["user-agent"],
  });

  return successRes(res, {
    employeeId: employee._id,
    message: "TOTP reset. The employee must enrol again.",
  });
});

module.exports.disableEmployee = catchAsync(async (req, res) => {
  if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
    return errorRes(res, 404, "Employee not found.");
  }

  const employee = await Admin.findById(req.params.id);
  if (!employee) return errorRes(res, 404, "Employee not found.");

  if (isActiveSuperAdmin(employee)) {
    const others = await countOtherActiveSuperAdmins(employee._id);
    if (others === 0) {
      return errorRes(
        res,
        409,
        "Cannot disable the last active super admin."
      );
    }
  }

  if (!Admin.isDisabled(employee)) {
    await Admin.updateOne(
      { _id: employee._id },
      {
        $set: { status: "DISABLED", isActive: false },
        $inc: { tokenVersion: 1 },
      }
    );
    await revokeAllSessions(employee._id);
  }

  await recordAudit({
    action: "ADMIN_DISABLE",
    entityType: "EMPLOYEE",
    entityId: employee._id,
    actor: req.admin._id,
    actorEmail: req.admin.email,
    targetType: "Admin",
    targetId: employee._id,
    ip: req.ip,
    userAgent: req.headers["user-agent"],
  });

  return successRes(res, {
    employeeId: employee._id,
    status: "DISABLED",
    message: "Employee disabled.",
  });
});

module.exports.enableEmployee = catchAsync(async (req, res) => {
  if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
    return errorRes(res, 404, "Employee not found.");
  }

  const employee = await Admin.findById(req.params.id);
  if (!employee) return errorRes(res, 404, "Employee not found.");

  await Admin.updateOne(
    { _id: employee._id },
    { $set: { status: "ACTIVE", isActive: true } }
  );

  await recordAudit({
    action: "ADMIN_ENABLE",
    entityType: "EMPLOYEE",
    entityId: employee._id,
    actor: req.admin._id,
    actorEmail: req.admin.email,
    targetType: "Admin",
    targetId: employee._id,
    ip: req.ip,
    userAgent: req.headers["user-agent"],
  });

  return successRes(res, {
    employeeId: employee._id,
    status: "ACTIVE",
    message: "Employee enabled.",
  });
});
