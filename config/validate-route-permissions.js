/**
 * Boot-time route permission validation (FEATURE_PLAN.md §4.1).
 *
 * Walks the Express router stack and verifies that every *declared*
 * permission key exists in PERMISSION_CATALOG, so a typo such as
 * `requireAdmin("orders.vew")` fails boot (and tests) immediately.
 *
 * A route declares its permission by exposing one of these properties
 * (a string or an array of strings) on the route object itself or on any
 * of its middleware/handlers:
 *   - permissionKey
 *   - requiredPermission
 *   - permission
 * e.g. a permission middleware should set `fn.permissionKey = key` when it
 * is created so the boot validator can see it.
 *
 * Legacy routes that declare nothing are reported but never rejected,
 * unless `strictUnmapped: true` is passed (use it when validating a
 * migrated subset of routes).
 */

const { isValidPermissionKey } = require("./permissions");
const SUPER_ADMIN_ONLY = "SUPER_ADMIN_ONLY";

const PERMISSION_PROPS = ["permissionKey", "requiredPermission", "permission"];

/**
 * Collect declared permission keys from a route object or a handler fn.
 * @returns {string[]} de-duplicated keys, in declaration order
 */
function extractPermissionKeys(target) {
  const keys = [];
  if (!target) return keys;

  for (const prop of PERMISSION_PROPS) {
    const value = target[prop];
    if (typeof value === "string" && value.trim()) {
      keys.push(value.trim());
    } else if (Array.isArray(value)) {
      for (const item of value) {
        if (typeof item === "string" && item.trim()) keys.push(item.trim());
      }
    }
  }
  return Array.from(new Set(keys));
}

/**
 * Recover the mount prefix of a router layer. Express compiles a mount path
 * like "/api/admin" to the source `^\/api\/admin\/?(?=\/|$)`; anything that
 * does not match that standard form falls back to "" (relative paths only).
 */
function getMountPath(layer) {
  const regexp = layer && layer.regexp;
  if (!regexp || regexp.fast_slash) return "";

  // Express compiles "/api/admin" to the source `^\/api\/admin\/?(?=\/|$)`
  // (path-to-regexp 0.1.x, end: false). Strip an optional trailing anchor and
  // only accept that standard form; anything else falls back to "".
  const source = regexp.source.replace(/\$$/, "");
  const match = /^\^\\\/(.*?)\\\/\?\(\?=\\\/\|\$\)$/.exec(source);
  if (!match) return "";
  return "/" + match[1].replace(/\\/g, "");
}

function getRouteMethods(route) {
  const methods = Object.keys(route.methods || {}).filter((m) => route.methods[m]);
  if (methods.includes("_all")) return "ALL";
  if (methods.length === 0) return "?";
  return methods.map((m) => m.toUpperCase()).join(",");
}

function getRoutePaths(prefix, routePath) {
  const paths = Array.isArray(routePath) ? routePath : [routePath];
  return paths.map((p) => {
    const path = typeof p === "string" ? p : String(p == null ? "" : p);
    if (path === "/") return prefix || "/";
    return prefix + path;
  });
}

/**
 * Recursively collect routes from an Express router stack.
 * @returns {{method: string, path: string, permissionKeys: string[]}[]}
 */
function walkStack(stack, prefix, out) {
  if (!Array.isArray(stack)) return out;

  for (const layer of stack) {
    // Defensive: one exotic layer must never break boot validation.
    try {
      if (layer.route) {
        const route = layer.route;
        const handlers = Array.isArray(route.stack)
          ? route.stack.map((l) => l && l.handle)
          : [];
        const keys = extractPermissionKeys(route);
        for (const handler of handlers) {
          for (const key of extractPermissionKeys(handler)) keys.push(key);
        }
        const permissionKeys = Array.from(new Set(keys));
        const method = getRouteMethods(route);

        for (const path of getRoutePaths(prefix, route.path)) {
          out.push({ method, path, permissionKeys });
        }
      } else if (layer.handle && Array.isArray(layer.handle.stack)) {
        // Mounted sub-router.
        walkStack(layer.handle.stack, prefix + getMountPath(layer), out);
      }
    } catch (err) {
      console.error("[validate-route-permissions] Skipped malformed layer:", err.message);
    }
  }
  return out;
}

function collectRoutes(app) {
  const stack =
    (app && app._router && app._router.stack) ||
    (app && app.router && app.router.stack) ||
    (app && app.stack) ||
    null;

  if (!stack) return []; // no routes registered yet
  return walkStack(stack, "", []);
}

/**
 * Validate every declared route permission key against PERMISSION_CATALOG.
 *
 * @param {import("express").Express | Function} app express app or router
 * @param {object} [options]
 * @param {boolean} [options.strictUnmapped=false] also fail when a route
 *   declares no permission key at all (for validating migrated subsets)
 * @throws {Error} when an unknown permission key is declared, or when
 *   `strictUnmapped` is set and unmapped routes exist
 * @returns {{checked: number, declared: number, unmapped: number,
 *   routes: {method: string, path: string, permissionKeys: string[]}[]}}
 */
function validateRoutePermissions(app, options = {}) {
  const { strictUnmapped = false } = options;
  const routes = collectRoutes(app);

  const unknown = [];
  const unmapped = [];

  for (const entry of routes) {
    if (entry.permissionKeys.length === 0) {
      unmapped.push(entry);
      continue;
    }
    for (const key of entry.permissionKeys) {
      if (key !== SUPER_ADMIN_ONLY && !isValidPermissionKey(key)) {
        unknown.push({ method: entry.method, path: entry.path, key });
      }
    }
  }

  if (unknown.length > 0) {
    const details = unknown
      .map((u) => `${u.method} ${u.path} -> "${u.key}"`)
      .join("; ");
    throw new Error(
      `Unknown permission key(s) not in PERMISSION_CATALOG: ${details}`
    );
  }

  if (strictUnmapped && unmapped.length > 0) {
    const shown = unmapped
      .slice(0, 20)
      .map((r) => `${r.method} ${r.path}`)
      .join(", ");
    const more = unmapped.length > 20 ? ` (+${unmapped.length - 20} more)` : "";
    throw new Error(
      `strictUnmapped: ${unmapped.length} route(s) declare no permission key: ${shown}${more}`
    );
  }

  return {
    checked: routes.length,
    declared: routes.length - unmapped.length,
    unmapped: unmapped.length,
    routes,
  };
}

module.exports = { validateRoutePermissions };
