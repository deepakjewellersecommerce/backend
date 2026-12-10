const { InventoryNode } = require("../models/inventory-node.model");
const { PERMISSION_CATALOG } = require("../config/permissions");

const CATALOG_BY_KEY = new Map(PERMISSION_CATALOG.map((entry) => [entry.key, entry]));

function permissionKeys(role) {
  if (!role || role.isActive === false || !Array.isArray(role.permissions)) {
    return [];
  }
  return role.permissions.map((permission) => permission.key);
}

function normalizeIdList(values) {
  const ids = [];
  const seen = new Set();
  for (const value of values || []) {
    if (!value) continue;
    const id = String(value);
    if (seen.has(id)) continue;
    seen.add(id);
    ids.push(id);
  }
  return ids;
}

/**
 * Resolve `req.access` at authentication time.
 *
 * @param {object} admin
 * @param {object|null} role
 * @returns {Promise<{scope: string, locationIds: string[], zoneAccessMode: string,
 *   zoneIds: {READ: Set<string>, WRITE: Set<string>}, permissionKeys: string[]}>}
 */
async function buildAccess(admin, role) {
  const isSuper = admin && admin.isSuperAdmin === true;
  const roleActive = Boolean(role) && role.isActive !== false;
  const keys = isSuper ? ["*"] : permissionKeys(role);

  // ---- Location scope -----------------------------------------------------
  let scope = isSuper ? "ALL" : "ASSIGNED";
  if (!isSuper && roleActive) {
    const locationPermissions = (role.permissions || []).filter((permission) => {
      const entry = CATALOG_BY_KEY.get(permission.key);
      return entry && entry.locationBased;
    });
    if (locationPermissions.some((permission) => permission.scope === "ALL")) {
      scope = "ALL";
    }
  }

  let locationIds = [];
  if (scope === "ASSIGNED") {
    const assigned = normalizeIdList([
      ...((admin && admin.locations) || []),
      ...((admin && admin.workLocations) || []),
    ]);

    if (assigned.length > 0) {
      const descendantDocs = await InventoryNode.find({
        $or: [
          { _id: { $in: assigned } },
          { ancestors: { $in: assigned } },
        ],
      })
        .select("_id")
        .lean();
      locationIds = normalizeIdList([
        ...assigned,
        ...descendantDocs.map((doc) => doc._id),
      ]);
    }
  }

  // ---- Zone grants --------------------------------------------------------
  const zoneAccessMode = isSuper
    ? "ALL"
    : roleActive && role.zoneAccessMode === "ALL"
    ? "ALL"
    : "GRANTED";

  const zoneIds = { READ: new Set(), WRITE: new Set() };
  if (zoneAccessMode === "GRANTED" && roleActive) {
    for (const grant of role.zoneGrants || []) {
      if (!grant || !grant.zone) continue;
      const id = String(grant.zone);
      if (grant.level === "WRITE") {
        zoneIds.WRITE.add(id);
        // A WRITE grant implies READ.
        zoneIds.READ.add(id);
      } else {
        zoneIds.READ.add(id);
      }
    }
  }

  return { scope, locationIds, zoneAccessMode, zoneIds, permissionKeys: keys };
}

function accessForbidden(message = "Forbidden.") {
  const error = new Error(message);
  error.statusCode = 403;
  return error;
}

/**
 * Return a Mongo filter that limits a query to the caller's location scope.
 * Super admins / ALL-scope roles are not filtered.
 */
function locationFilter(req, field = "location") {
  const access = req && req.access;
  if (!access || access.scope === "ALL") return {};
  return { [field]: { $in: access.locationIds || [] } };
}

/**
 * Throw when a node is outside the caller's location scope.
 */
async function assertLocation(req, nodeId) {
  const access = req && req.access;
  if (!access || access.scope === "ALL" || !nodeId) return true;
  const allowed = (access.locationIds || []).map(String);
  if (allowed.includes(String(nodeId))) return true;
  throw accessForbidden("Location is outside your assigned scope.");
}

/**
 * Walk a node's ancestors to the nearest zone and verify the caller's grant.
 *
 * Fail closed: a GRANTED role with no matching zone grant is denied.
 *
 * @param {object} req authenticated request carrying req.access
 * @param {string|object} nodeId box/node id
 * @param {"READ"|"WRITE"} level
 * @returns {Promise<boolean>} true when allowed
 * @throws {Error} 403 when denied
 */
async function assertZone(req, nodeId, level = "READ") {
  const access = req && req.access;
  if (!access) throw accessForbidden();
  if (!["READ", "WRITE"].includes(level)) {
    const error = new Error("Invalid zone access level.");
    error.statusCode = 400;
    throw error;
  }

  // Super admins and ALL-mode roles bypass zone grants.
  if (access.zoneAccessMode === "ALL") return true;
  if (!nodeId) throw accessForbidden("Zone access denied.");

  const granted = access.zoneIds && access.zoneIds[level];
  const nodeIdString = String(nodeId);
  if (granted && granted.has(nodeIdString)) return true;

  let current = await InventoryNode.findById(nodeId)
    .select("_id type parent")
    .lean();

  if (!current) throw accessForbidden("Zone access denied.");

  const visited = new Set();
  while (current && !visited.has(String(current._id))) {
    visited.add(String(current._id));
    if (current.type === "ZONE") {
      if (granted && granted.has(String(current._id))) return true;
      throw accessForbidden("Zone access denied.");
    }
    if (!current.parent) break;
    current = await InventoryNode.findById(current.parent)
      .select("_id type parent")
      .lean();
  }

  // A node with no zone ancestor is fail-closed under GRANTED.
  throw accessForbidden("Zone access denied.");
}

/**
 * Express middleware factory around assertZone.
 * @param {"READ"|"WRITE"} level
 * @param {(req: object) => string|object} getNodeId
 */
function requireZone(level, getNodeId) {
  return (req, res, next) => {
    Promise.resolve()
      .then(() => getNodeId(req))
      .then((nodeId) => assertZone(req, nodeId, level))
      .then(() => next())
      .catch(next);
  };
}

module.exports = {
  buildAccess,
  locationFilter,
  assertLocation,
  assertZone,
  requireZone,
  accessForbidden,
};
