/**
 * Central permission catalog (FEATURE_PLAN.md §4.1).
 *
 * Keys are `module.action`. The role editor is served from this file — the
 * UI never hard-codes permission keys. Scope flags:
 *   - locationBased: the role editor asks for a scope (ASSIGNED default)
 *   - zoneBased:     zone grants further constrain the permission
 *
 * Rules enforced elsewhere:
 *   - a route's declared key must exist here (see validate-route-permissions)
 *   - ticking an action auto-adds `module.view`
 */

function perm(moduleName, group, action, label, description, flags) {
  return Object.assign(
    {
      key: `${moduleName}.${action}`,
      module: moduleName,
      group,
      label,
      description,
    },
    flags || {}
  );
}

const PERMISSION_CATALOG = [
  // --- Dashboard & analytics ---
  perm("dashboard", "Dashboard & Analytics", "view", "View dashboard",
    "Open the dashboard landing page and its widgets.", { locationBased: true }),
  perm("dashboard", "Dashboard & Analytics", "view_financial", "View financials",
    "See revenue, margin, and valuation figures.", { locationBased: true }),

  // --- Customers & KYC records ---
  perm("customers", "Customers", "view", "View customers",
    "Browse customer profiles and contact details."),
  perm("customers", "Customers", "edit", "Edit customers",
    "Update customer records and notes."),
  perm("customers", "Customers", "export", "Export customers",
    "Download customer lists as CSV/Excel."),
  perm("customers", "Customers", "kyc_view", "View KYC documents",
    "Open a customer's KYC documents."),
  perm("customers", "Customers", "kyc_manage", "Manage KYC",
    "Upload, replace, and verify KYC documents."),
  perm("customers", "Customers", "kyc_purge", "Purge KYC data",
    "Permanently delete KYC documents under the retention policy."),

  // --- Orders & sales bills ---
  perm("orders", "Orders & Sales Bills", "view", "View orders",
    "Browse orders and sales bills.", { locationBased: true }),
  perm("orders", "Orders & Sales Bills", "update_status", "Update order status",
    "Move an order through its status workflow.", { locationBased: true }),
  perm("orders", "Orders & Sales Bills", "cancel", "Cancel orders",
    "Cancel an order before fulfilment.", { locationBased: true }),
  perm("orders", "Orders & Sales Bills", "refund", "Issue refunds",
    "Record refunds against paid orders.", { locationBased: true }),
  perm("orders", "Orders & Sales Bills", "export", "Export orders",
    "Download order and sales-bill reports.", { locationBased: true }),
  perm("orders", "Orders & Sales Bills", "invoice_generate", "Generate invoices",
    "Create GST invoices for orders.", { locationBased: true }),

  // --- Products ---
  perm("products", "Products", "view", "View products",
    "Browse the product catalog."),
  perm("products", "Products", "create", "Create products",
    "Add new products."),
  perm("products", "Products", "edit", "Edit products",
    "Update product details and media."),
  perm("products", "Products", "delete", "Delete products",
    "Remove products from the catalog."),
  perm("products", "Products", "bulk_upload", "Bulk upload products",
    "Import products in bulk from a spreadsheet."),

  // --- RFID tags ---
  perm("rfid", "RFID Tags", "view", "View RFID tags",
    "Inspect tag status and bindings.", { locationBased: true }),
  perm("rfid", "RFID Tags", "generate", "Generate RFID tags",
    "Issue new tag IDs/EPCs.", { locationBased: true }),
  perm("rfid", "RFID Tags", "bind", "Bind RFID tags",
    "Attach an EPC/TID to a piece or pouch.", { locationBased: true }),
  perm("rfid", "RFID Tags", "edit", "Edit RFID tags",
    "Correct tag metadata.", { locationBased: true }),
  perm("rfid", "RFID Tags", "wipe", "Wipe RFID tags",
    "Sanitize tags back to IDLE_CLEAN.", { locationBased: true }),

  // --- Catalog & taxonomy ---
  perm("catalog", "Catalog & Taxonomy", "view", "View catalog",
    "Browse categories, subcategories, and attributes."),
  perm("catalog", "Catalog & Taxonomy", "create", "Create catalog entries",
    "Add categories and taxonomy nodes."),
  perm("catalog", "Catalog & Taxonomy", "edit", "Edit catalog entries",
    "Rename, re-parent, or reorder taxonomy nodes."),
  perm("catalog", "Catalog & Taxonomy", "delete", "Delete catalog entries",
    "Remove unused taxonomy nodes."),

  // --- Metal & pricing ---
  perm("pricing", "Metal & Pricing", "view", "View pricing",
    "See metal rates and price components."),
  perm("pricing", "Metal & Pricing", "edit_rates", "Edit metal rates",
    "Update metal rates and price holds."),
  perm("pricing", "Metal & Pricing", "edit_components", "Edit price components",
    "Maintain making charges, VA, and other components."),
  perm("pricing", "Metal & Pricing", "freeze", "Freeze pricing",
    "Freeze pricing config against automatic changes."),
  perm("pricing", "Metal & Pricing", "edit_weight_bands", "Edit weight bands",
    "Maintain weight-based rate bands."),
  perm("pricing", "Metal & Pricing", "edit_fixed_mrp", "Edit fixed MRP",
    "Set fixed MRP values."),

  // --- Warehouse & inventory ---
  perm("inventory", "Warehouse & Inventory", "view", "View inventory",
    "See nodes, balances, and movement ledgers.", { locationBased: true, zoneBased: true }),
  perm("inventory", "Warehouse & Inventory", "manage_locations", "Manage locations",
    "Create, edit, move, or delete warehouse nodes.", { locationBased: true, zoneBased: true }),
  perm("inventory", "Warehouse & Inventory", "receive", "Receive stock",
    "Receive goods into a box or location.", { locationBased: true, zoneBased: true }),
  perm("inventory", "Warehouse & Inventory", "transfer", "Transfer stock",
    "Create internal transfers between locations.", { locationBased: true, zoneBased: true }),
  perm("inventory", "Warehouse & Inventory", "sell", "Sell stock",
    "Record counter sales from inventory.", { locationBased: true, zoneBased: true }),
  perm("inventory", "Warehouse & Inventory", "adjust", "Adjust stock",
    "Post quantity or weight corrections.", { locationBased: true, zoneBased: true }),
  perm("inventory", "Warehouse & Inventory", "authorize", "Authorize movements",
    "Approve dual-control movements (OTP).", { locationBased: true, zoneBased: true }),
  perm("inventory", "Warehouse & Inventory", "receive_transfer", "Receive transfers",
    "Confirm and post incoming transfers.", { locationBased: true, zoneBased: true }),
  perm("inventory", "Warehouse & Inventory", "open_box", "Open boxes",
    "Open sealed boxes with a recorded reason.", { locationBased: true, zoneBased: true }),
  perm("inventory", "Warehouse & Inventory", "audit_run", "Run stock audits",
    "Execute verification audits and re-seal boxes.", { locationBased: true, zoneBased: true }),
  perm("inventory", "Warehouse & Inventory", "audit_configure", "Configure audits",
    "Set up audit runs and sampling rules.", { locationBased: true, zoneBased: true }),
  perm("inventory", "Warehouse & Inventory", "report", "Inventory reports",
    "Generate stock and valuation reports.", { locationBased: true, zoneBased: true }),

  // --- Boxes (SKU-matched boxes, Phase 3) ---
  perm("boxes", "Boxes", "view", "View boxes",
    "Inspect box contents, capacity, and seals."),
  perm("boxes", "Boxes", "open", "Open boxes",
    "Open a sealed box with a recorded reason."),
  perm("boxes", "Boxes", "reseal", "Reseal boxes",
    "Re-seal a box after verification."),

  // --- Gate passes ---
  perm("gatepass", "Gate Passes (RGP/NRGP)", "view", "View gate passes",
    "Browse gate passes and timelines.", { locationBased: true }),
  perm("gatepass", "Gate Passes (RGP/NRGP)", "issue", "Issue gate passes",
    "Create RGP/NRGP passes via the wizard.", { locationBased: true }),
  perm("gatepass", "Gate Passes (RGP/NRGP)", "approve", "Approve gate passes",
    "Complete the authorizer approval step.", { locationBased: true }),
  perm("gatepass", "Gate Passes (RGP/NRGP)", "receive", "Receive gate passes",
    "Confirm receipt of outgoing goods.", { locationBased: true }),
  perm("gatepass", "Gate Passes (RGP/NRGP)", "return", "Return gate passes",
    "Record return scans.", { locationBased: true }),
  perm("gatepass", "Gate Passes (RGP/NRGP)", "close", "Close gate passes",
    "Close a completed gate pass.", { locationBased: true }),
  perm("gatepass", "Gate Passes (RGP/NRGP)", "configure_sla", "Configure SLA",
    "Maintain gate-pass policies, SLA, and escalation recipients.", { locationBased: true }),
  perm("lifecycle", "Item Lifecycle", "view", "View lifecycle events", "Browse lifecycle configuration and event history."),
  perm("lifecycle", "Item Lifecycle", "manage", "Manage lifecycle", "Configure and publish item lifecycle transitions."),

  // --- Hardware & devices ---
  perm("hardware", "Hardware & Devices", "view", "View hardware",
    "See device status and health rollups.", { locationBased: true }),
  perm("hardware", "Hardware & Devices", "test", "Test devices",
    "Run hardware diagnostics and test captures.", { locationBased: true }),
  perm("hardware", "Hardware & Devices", "calibrate", "Calibrate devices",
    "Record scale and device calibrations.", { locationBased: true }),
  perm("hardware", "Hardware & Devices", "manage", "Manage devices",
    "Register, edit, pair, or disable devices.", { locationBased: true }),

  // --- GST invoices ---
  perm("invoices", "GST Invoices", "view", "View invoices",
    "Browse GST invoices.", { locationBased: true }),
  perm("invoices", "GST Invoices", "generate", "Generate invoices",
    "Create invoices from orders or sales.", { locationBased: true }),
  perm("invoices", "GST Invoices", "cancel", "Cancel invoices",
    "Cancel issued invoices with a reason.", { locationBased: true }),
  perm("invoices", "GST Invoices", "export", "Export invoices",
    "Download invoice registers.", { locationBased: true }),
  perm("invoices", "GST Invoices", "configure", "Configure invoices",
    "Maintain invoice branding and numbering.", { locationBased: true }),
  perm("invoice", "GST Invoices", "view", "View invoices",
    "Browse GST invoices.", { locationBased: true }),
  perm("invoice", "GST Invoices", "generate", "Generate invoices",
    "Create invoices from orders or sales.", { locationBased: true }),
  perm("invoice", "GST Invoices", "cancel", "Cancel invoices",
    "Cancel issued invoices with a reason.", { locationBased: true }),
  perm("invoice", "GST Invoices", "export", "Export invoices",
    "Download invoice registers.", { locationBased: true }),
  perm("invoice", "GST Invoices", "configure", "Configure invoices",
    "Maintain invoice branding and numbering.", { locationBased: true }),

  // --- Reports ---
  perm("reports", "Reports", "gst", "GST reports",
    "Generate GST returns and summaries.", { locationBased: true }),
  perm("reports", "Reports", "inventory", "Inventory reports",
    "Generate inventory reports.", { locationBased: true }),
  perm("reports", "Reports", "sales", "Sales reports",
    "Generate sales reports.", { locationBased: true }),
  perm("reports", "Reports", "audit_export", "Export audit logs",
    "Download audit trail exports.", { locationBased: true }),

  // --- Settings ---
  perm("settings", "Settings", "view", "View settings",
    "Read security, access, and company settings."),
  perm("settings", "Settings", "edit", "Edit settings",
    "Update general settings."),
  perm("settings", "Settings", "edit_security", "Edit security settings",
    "Update session, rate-limit, and TOTP policy."),
  perm("settings", "Settings", "edit_company", "Edit company settings",
    "Update legal name, GSTIN, and address."),

  // --- Audit log ---
  perm("audit", "Audit Log", "view", "View audit log",
    "Browse the audit trail."),
  perm("audit", "Audit Log", "export", "Export audit log",
    "Download audit trail exports."),

  // --- Employees (super-admin managed) ---
  perm("employees", "Employees", "view", "View employees",
    "List employees and their roles."),
  perm("employees", "Employees", "create", "Create employees",
    "Add employees with a temporary password."),
  perm("employees", "Employees", "edit", "Edit employees",
    "Change roles, locations, and status."),
  perm("employees", "Employees", "reset_password", "Reset passwords",
    "Issue a temporary password and bump sessions."),
  perm("employees", "Employees", "reset_totp", "Reset TOTP",
    "Clear an employee's authenticator enrolment."),
  perm("employees", "Employees", "disable", "Disable employees",
    "Deactivate an employee account."),
  perm("employees", "Employees", "enable", "Enable employees",
    "Re-activate an employee account."),

  // --- Roles & permissions (super-admin managed) ---
  perm("roles", "Roles & Permissions", "view", "View roles",
    "List roles and their permission grants."),
  perm("roles", "Roles & Permissions", "create", "Create roles",
    "Define a new role."),
  perm("roles", "Roles & Permissions", "edit", "Edit roles",
    "Change a role's name, permissions, TOTP, and zones."),
  perm("roles", "Roles & Permissions", "delete", "Delete roles",
    "Delete a role that has no employees."),

  // --- KYC (standalone module) ---
  perm("kyc", "KYC", "view", "View KYC",
    "Open customer KYC documents."),
  perm("kyc", "KYC", "manage", "Manage KYC",
    "Verify, replace, or update KYC documents."),
  perm("kyc", "KYC", "purge", "Purge KYC",
    "Delete KYC data under the retention policy."),
];

// Fail fast on authoring mistakes: keys are `module.action`, so a duplicate
// means the same grant would be offered twice in the role editor.
const PERMISSION_KEYS = new Set();
for (const permission of PERMISSION_CATALOG) {
  if (PERMISSION_KEYS.has(permission.key)) {
    throw new Error(`Duplicate permission key in catalog: ${permission.key}`);
  }
  PERMISSION_KEYS.add(permission.key);
}

/**
 * @param {string} key e.g. "inventory.transfer"
 * @returns {boolean} true when the key exists in PERMISSION_CATALOG
 */
function isValidPermissionKey(key) {
  return typeof key === "string" && PERMISSION_KEYS.has(key);
}

/**
 * @returns {string[]} every valid permission key, in catalog order
 */
function getAllPermissionKeys() {
  return Array.from(PERMISSION_KEYS);
}

module.exports = { PERMISSION_CATALOG, isValidPermissionKey, getAllPermissionKeys };
