# Employee Management & Role-Based Permissions — Plan & Design

## Goal

- The super admin adds employees and assigns each one a role.
- The super admin creates roles and ticks which permissions each role has.
- An employee sees only the dashboard features their role allows. The backend refuses anything else.
- No roles or role→permission mappings are hard-coded. They are all data, managed from the admin panel.
- The super admin assigns each employee to one or more inventory locations (warehouse, shop, mall…).
  For location-based permissions, each role chooses **Assigned locations** or **All locations**.
- Location-based access is a setting the super admin can switch on or off for the whole business.

## What exists today (and what's wrong with it)

| Today | Problem |
|-------|---------|
| `Admin` model: `name`, `email`, `password`, `accountType: "admin"` (string, unused) | No roles, no permissions. Every admin can do everything. |
| `POST /api/admin/signup` is **public** | **Anyone on the internet can create an admin account and get full access.** Fix first, independently of this feature. |
| `requireAdminLogin` calls `next()` even when `Admin.findById` returns `null` | A token for a deleted admin still passes with `req.admin = null`. |
| Admin JWT has no `expiresIn`, and logout only clears the cookie | A copied token works forever. A disabled employee can't be locked out. |
| `create-admin.js` seeds `admin@example.com` / `admin123` | Known default credentials. |
| Sidebar (`sidebar.tsx`) and routes (`routes/index.tsx`) are static lists | Shows everything to everyone. |
| 244 `requireAdminLogin` uses across 32 route files | Each needs a permission. |

## Key decisions

### 1. Where the list of permissions lives

There are three kinds of data:

| Data | Lives in | Who changes it |
|------|----------|----------------|
| **Permission catalog**: every action the system can check (`orders.view`, `inventory.transfer`…) | **Code**, in one registry file, served to the UI by an API | Developers, when they ship a feature |
| **Roles**: name and the set of permissions ticked | **DB** (`Role`) | Super admin, from the panel |
| **Employees**: who they are and which role they have | **DB** (`Admin`, extended) | Super admin, from the panel |

The catalog stays in code because a permission only means something if code checks it. A
permission typed into the DB that no route checks would look like access control while doing
nothing. The UI never hard-codes the catalog either: it fetches it and draws the role editor
from it. A new feature then shows up as new checkboxes, and no role gains access until the super
admin ticks the box.

Nothing role-specific is hard-coded: no "Manager" or "Billing" role in code or in seeds.

### 2. Super admin is a flag, not a role

`isSuperAdmin: true` on the employee bypasses every permission check and is the only account
that can manage employees and roles. It is not an editable role, so nobody can accidentally untick
"manage roles" and lock everyone out.
- At least one active super admin must always exist. Disabling or demoting the last one is refused.
- A super admin can't disable or demote themselves.

### 3. Fail closed

Every admin route must name the permission it needs. A route with no permission is
**super-admin-only**. When a new route is added and someone forgets to declare a permission,
employees are denied, not allowed.

### 4. One role per employee

This matches "assign them role". If someone needs extra access, the super admin creates a role
for that combination. Multiple roles per employee is easy to add later (union of permissions) if
that becomes painful.

### 5. Changes take effect immediately

`requireAdminLogin` already loads the admin from the DB on every request. It now also loads the
role, so a permission change or a disabled account applies on the employee's next click. There is
no re-login and no stale token data. Permissions are never stored in the JWT.

## Data model

### `Role` (new)

```js
const roleSchema = new mongoose.Schema({
  name:        { type: String, required: true, trim: true, maxlength: 50 },
  description: { type: String, trim: true, maxlength: 300 },
  permissions: [{
    _id:   false,
    key:   { type: String, required: true },            // from the catalog, validated on save
    scope: { type: String, enum: ["ASSIGNED", "ALL"], default: undefined }, // only for location-based keys
  }],
  isActive:    { type: Boolean, default: true },
  createdBy:   { type: ObjectId, ref: "Admin" },
  updatedBy:   { type: ObjectId, ref: "Admin" },
}, { timestamps: true });

roleSchema.index({ name: 1 }, { unique: true, collation: { locale: "en", strength: 2 } }); // case-insensitive unique
```

Rules on save:
- Every key must exist in the catalog. Unknown keys are rejected with a 400 that names them.
- Location-based keys must have a `scope` (default `ASSIGNED`); other keys must not.
- Keys are unique within a role.
- Ticking any action in a module auto-adds that module's `view` (you can't edit orders you can't see).
- A role with employees assigned can't be deleted. It can be deactivated, which removes all its permissions until it is reactivated.

### `Admin` → employee (extend the existing collection; no rename, no data move)

```js
// new fields
phone:          { type: String, trim: true },
employeeCode:   { type: String, trim: true, uppercase: true },   // optional, unique when present
role:           { type: ObjectId, ref: "Role", default: null },
locations:      [{ type: ObjectId, ref: "InventoryNode" }],  // assigned work locations (see Location-based access)
isSuperAdmin:   { type: Boolean, default: false },
status:         { type: String, enum: ["ACTIVE", "DISABLED"], default: "ACTIVE" },
tokenVersion:   { type: Number, default: 0 },          // bump to log the employee out everywhere
mustChangePassword: { type: Boolean, default: true },  // super admin sets a temp password
lastLoginAt:    Date,
createdBy:      { type: ObjectId, ref: "Admin" },

// indexes
{ email: 1 } unique                                   // missing today
{ employeeCode: 1 } unique, partialFilterExpression: { employeeCode: { $type: "string" } }
{ role: 1 }
{ locations: 1 }                                      // "who works at Mall 1?"
```

`accountType` stays for compatibility but is no longer used.

A non-super-admin with `role: null` or an inactive role can log in but has no permissions. They
see an empty dashboard that says to contact the administrator.

## Permission catalog (code: `backend/config/permissions.js`)

Format is `module.action`. Grouped by module so the UI can draw a matrix of modules × actions.
Modules marked `locationBased: true` hold data that belongs to a location. Their permissions get
a scope in the role editor; the others don't.

```js
module.exports = [
  { module: "analytics",  label: "Dashboard & Analytics", locationBased: true, actions: ["view", "view_financial"] },
  { module: "customers",  label: "Customers",             actions: ["view", "edit", "export"] },
  { module: "orders",     label: "Orders & Sales Bills",  locationBased: true, actions: ["view", "update_status", "cancel", "refund", "export"] },
  { module: "products",   label: "Products",              actions: ["view", "create", "edit", "delete", "bulk_upload"] },
  { module: "rfid",       label: "RFID Tags",             actions: ["view", "generate", "edit"] },
  { module: "categories", label: "Categories",            actions: ["view", "create", "edit", "delete"] },
  { module: "colors",     label: "Colors",                actions: ["view", "create", "edit", "delete"] },
  { module: "banners",    label: "Banners",               actions: ["view", "create", "edit", "delete"] },
  { module: "coupons",    label: "Coupons",               actions: ["view", "create", "edit", "delete"] },
  { module: "pricing",    label: "Metal & Pricing",       actions: ["view", "edit_rates", "edit_components", "freeze"] },
  { module: "blog",       label: "Blog",                  actions: ["view", "create", "edit", "delete"] },
  { module: "settings",   label: "Website Settings",      actions: ["view", "edit"] },
  { module: "reports",    label: "Reports",               locationBased: true, actions: ["gst"] },
  { module: "inventory",  label: "Warehouse & Inventory", locationBased: true, actions: ["view", "manage_locations", "receive", "transfer", "sell", "adjust"] },
  { module: "audit",      label: "Audit Log",             actions: ["view"] },
];
// Employees & roles: super admin only. Deliberately not in the catalog.
```

The exact list is finalised during Phase 2, by walking all 244 admin routes. Every route maps to
exactly one key.

## Backend enforcement

```js
// middlewares/requireLogin.js
requireAdminLogin              // verify JWT → load admin + role → reject if missing/DISABLED/tokenVersion mismatch
                               // sets req.admin and req.permissions (a Set)
requirePermission("orders.cancel")   // 403 unless isSuperAdmin or req.permissions.has(key)
requireSuperAdmin              // employees/roles routes
```

Route usage:

```js
router.patch("/orders/:id/cancel", requireAdminLogin, requirePermission("orders.cancel"), ctrl.cancel);
```

Fail-closed rollout. `requireAdminLogin` on its own becomes super-admin-only for anyone who isn't
a super admin, **unless** the route also has `requirePermission`. This is implemented by having
`requirePermission` mark the request, and having a final check in `requireAdminLogin`'s chain. The
simpler option is to make `requireAdminLogin` take the key directly (`requireAdmin("orders.cancel")`),
so a bare call with no key means super admin only. **Recommended: `requireAdmin(key)`**. It is one
middleware, and forgetting the key can't open access.

The key is validated against the catalog at server start, so a typo crashes boot instead of
silently denying.

Also enforced:
- JWT gets `expiresIn` (e.g. 12h, matching the cookie) and carries `tokenVersion`.
- Disabling an employee, changing their password, or "log out everywhere" bumps `tokenVersion`.
- Every employee/role change is written to the existing `AuditLog` (add `EMPLOYEE` and `ROLE` entity types).
- Login rate limiting already exists in `rateLimiter.js`. Apply it to admin sign-in if it isn't already.

## API (super admin only, except `/me`)

| Method | Path | Purpose |
|--------|------|---------|
| GET | `/api/admin/me` | Current employee + `isSuperAdmin` + effective permission list (replaces `/user/current` for the admin app) |
| GET | `/api/admin/permissions/catalog` | Catalog for the role editor |
| GET/POST | `/api/admin/roles` | List / create |
| GET/PATCH/DELETE | `/api/admin/roles/:id` | View / edit / delete (blocked while assigned) |
| GET/POST | `/api/admin/employees` | List (filter by role, status) / create with temp password |
| GET/PATCH | `/api/admin/employees/:id` | View / edit details, role, status |
| POST | `/api/admin/employees/:id/reset-password` | New temp password, bumps `tokenVersion` |
| POST | `/api/admin/me/change-password` | Required when `mustChangePassword` |

`POST /api/admin/signup` is **removed**. The first super admin is created by a seed script that
reads email and password from env or a prompt, never from defaults.

## Admin frontend

- After login, fetch `/api/admin/me` once (React Query, already used) and expose `can(key)` via a hook.
- **Sidebar**: each item declares `permission: "orders.view"`. Items the employee can't use are hidden, and empty groups disappear.
- **Routes**: wrap each page in `<RequirePermission perm="orders.view">`. Direct URL access shows a "You don't have access" page.
- **Buttons/actions** (Delete, Cancel order, Adjust stock…): hidden or disabled with `can()`.
- **Landing page**: the first page the employee is allowed to see, not always the analytics overview.
- New super-admin pages:
  - **Employees**: table with name, role, status and last login; add/edit drawer; reset password; enable/disable.
  - **Roles**: list with employee counts. The editor is a matrix of modules (rows) × actions (columns) built from the catalog, with "select all" per module.

Hiding in the UI is only for convenience. The backend check is what actually protects data.

## Migration (one script, idempotent)

1. Add `unique` index on `Admin.email` (check for duplicates first; the script stops and lists them if any).
2. Set existing admins to `isSuperAdmin: true, status: "ACTIVE", mustChangePassword: false`. This keeps today's full access. See open question 1.
3. Create **no** roles. The super admin creates them in the panel.

Rollback: new fields are additive. Removing the `requireAdmin(key)` calls restores today's behaviour.

## Delivery plan

| Phase | Work | Ships |
|-------|------|-------|
| **0. Security fixes (now, independent)** | Remove public `/admin/signup`; reject when admin is `null`; JWT expiry; replace the hard-coded seed credentials | Closes the open-signup hole immediately |
| **1. Model & API** | `Role`, `Admin` fields, catalog file, `requireAdmin(key)`, `requireSuperAdmin`, employees/roles/me APIs, migration, audit entries, tests | Backend ready; everything still super-admin |
| **2. Route mapping** | Go through all 32 route files / 244 admin routes, assign one key each; boot-time catalog check | Backend enforces permissions |
| **3. Admin UI** | `can()` hook, permission-aware sidebar/routes/buttons, Employees and Roles pages, change-password flow | Employees see only their features |
| **4. Location-based access (with the warehouse build)** | Employee locations, permission scopes, the on/off setting, location filters on inventory, orders, analytics and reports | Shop, mall and warehouse staff see only their own location's data |

Tests (TDD per rules): middleware unit tests (super admin bypass, missing permission → 403,
disabled → 401, tokenVersion mismatch → 401, unknown key at boot → throws); role validation
(unknown key, auto-add view, delete blocked while assigned, last super admin guard); one
integration test per sensitive route group.

## Location-based access

Roles answer **what** an employee can do. Locations answer **where**. A shop employee sees the
shop's stock and bills; a Mall 1 employee sees Mall 1; a warehouse employee sees their warehouse.
A second warehouse added later is just another location: nothing in this design changes.

### The three settings

| Setting | Set by | Where |
|---------|--------|-------|
| **Location-based access** on/off | Super admin | Settings → Access control |
| **Permission scope** per location-based permission: *Assigned locations* or *All locations* | Super admin | Role editor |
| **Work locations** of each employee: one or more warehouses, rooms, shops, malls or counters | Super admin | Employee form |

The super admin assigns each employee two things: their **role** (their work, meaning which
permissions) and their **work locations** (which warehouses, shops or malls).

### 1. On/off setting

Stored in the existing `Constant` collection as `LOCATION_BASED_ACCESS` = `"true"` / `"false"`
(default `"false"`). It is changed **only** through a super-admin endpoint, because the existing
`POST /user/constants` route lets any admin change any constant.

| Setting | Effect |
|---------|--------|
| **Off** | Every scope is treated as *All locations*. Employees see all locations' data their role allows. Location assignments are kept but unused. Suits a business with one location. |
| **On** | Scopes apply. *Assigned locations* permissions show only data from the employee's work locations. |

Before switching it on, the panel lists employees who have *Assigned locations* permissions but
no work locations, because they would see no location data. The super admin can fix them first or
switch it on anyway. The change is written to the audit log.

### 2. Permission scope

In the role editor, every permission of a location-based module gets a scope selector:

- **Assigned locations**: only data from the employee's work locations, and everything inside them. This is the default.
- **All locations**: data from every location.

The scope is set per permission, so one role can mix them. For example, an Area Manager role:

| Permission | Scope |
|------------|-------|
| Inventory: view | All locations |
| Inventory: transfer | Assigned locations |
| Inventory: adjust | Assigned locations |
| Orders & Sales Bills: view | All locations |
| Dashboard & Analytics: view | All locations |

Location-based modules: **Warehouse & Inventory, Orders & Sales Bills, Dashboard & Analytics,
Reports.** Products, categories, pricing, banners, coupons, blog and settings are the same
everywhere, so their permissions have no scope.

### 3. Work locations

The employee form has a location picker built from the `InventoryNode` tree. Assigning a parent
covers everything inside it, including boxes added later: assigning *Main Warehouse* covers its
rooms, racks and boxes.

| Employee | Role (work) | Work locations | With access on, sees |
|----------|-------------|----------------|----------------------|
| Shop staff | Billing Staff (*Assigned*) | Shop | Shop stock and bills only |
| Mall staff | Billing Staff (*Assigned*) | Mall 1 | Mall 1 counters only |
| Warehouse staff | Inventory Manager (*Assigned*) | Main Warehouse | All boxes in Main Warehouse, nothing else |
| Store head | Inventory Manager (*Assigned*) | Shop, Mall 1, Mall 2 | Those three |
| Accounts | Accounts (*All*) | none | Every location's bills and reports |
| Owner | Super admin | n/a | Everything |

Shop and mall staff share one Billing Staff role. Roles are not duplicated per location.

### What each location-based module filters

| Module | Filtered by |
|--------|-------------|
| Warehouse & Inventory | Balances and boxes at the allowed locations; movements whose `from` **or** `to` is allowed |
| Orders & Sales Bills | The sales channel: shop or mall bills by that location; website orders by the *Website* channel location |
| Dashboard & Analytics | Totals calculated over allowed locations only |
| Reports (GST) | Bills from allowed locations |

### Rules

- **Writes need the scope on the source.** Transfer, sell and adjust require the `from` location
  to be in scope for that permission. Shop staff can't pull stock out of the warehouse; the
  warehouse sends it.
- **Super admin** always has all locations.
- **No work locations + Assigned scope + access on** → no location data (fail closed).
- Disabling or deleting a location removes it from employees' work locations, and the change is logged.

### Enforcement

`requireAdmin("inventory.view")` resolves the permission's effective scope once per request:

```js
req.access = { scope: "ALL" }                                   // super admin, scope ALL, or setting off
req.access = { scope: "ASSIGNED", locationIds: [...] }          // employee locations + all descendants
```

Descendants come from `InventoryNode.ancestors` in one query (`{ $or: [{ _id: { $in: locs } }, { ancestors: { $in: locs } }] }`).

Two shared helpers, so controllers don't write their own location logic:
- `locationFilter(req, field)` returns the query filter to add to reads (or `{}` for ALL).
- `assertLocation(req, nodeId)` throws 403 on writes outside scope.

Tests: for every location-based route, an *Assigned* employee gets only their location's rows and a
403 on another location's write; the setting off → all rows; parent assignment covers a box created
afterwards; no locations → empty results.

## Open questions

1. **Existing admin accounts.** How many are there, and should all become super admins? (Default in the plan: yes, preserving today's access. The super admin can then demote them.)
2. **Who is the super admin?** One owner account, or should the client have two (owner + backup)?
3. **Employee login.** Email + password only, or also phone/OTP for shop staff without email?
4. **Should incoming transfers need confirming?** For example, the warehouse sends 2 pieces to Mall 1 and Mall 1 staff confirm they arrived. This guards against loss but adds a step.
5. **Should Customers be location-based?** That is, shop or mall staff see only customers who bought at their location (the meeting mentioned employee-specific customers). Currently planned as not location-based.
6. **Who handles website orders:** warehouse staff (assign them the *Website* location) or office staff with *All locations*?
7. **Session length** for employees. 12 hours is suggested; shop staff on shared counters may want shorter.
