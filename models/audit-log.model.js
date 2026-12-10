const mongoose = require("mongoose");

const AUDIT_ACTIONS = {
  // Legacy entity actions (pricing / catalog / RFID flows)
  CREATE: "CREATE",
  UPDATE: "UPDATE",
  DELETE: "DELETE",
  PRICE_CHANGE: "PRICE_CHANGE",
  BULK_RECALCULATE: "BULK_RECALCULATE",
  STATUS_CHANGE: "STATUS_CHANGE",
  RFID_GENERATE: "RFID_GENERATE",
  RFID_DEACTIVATE: "RFID_DEACTIVATE",
  FREEZE: "FREEZE",
  UNFREEZE: "UNFREEZE",
  // Phase 0 — auth, RBAC, settings, inventory, hardware, KYC
  AUTH_LOGIN: "AUTH_LOGIN",
  AUTH_LOGOUT: "AUTH_LOGOUT",
  ROLE_CREATE: "ROLE_CREATE",
  ROLE_UPDATE: "ROLE_UPDATE",
  ROLE_DELETE: "ROLE_DELETE",
  ADMIN_CREATE: "ADMIN_CREATE",
  ADMIN_UPDATE: "ADMIN_UPDATE",
  ADMIN_DISABLE: "ADMIN_DISABLE",
  ADMIN_ENABLE: "ADMIN_ENABLE",
  ADMIN_PASSWORD_RESET: "ADMIN_PASSWORD_RESET",
  ADMIN_RESET_TOTP: "ADMIN_RESET_TOTP",
  PERMISSION_CHANGE: "PERMISSION_CHANGE",
  ZONE_ACCESS_CHANGE: "ZONE_ACCESS_CHANGE",
  LOGIN: "LOGIN",
  LOGOUT: "LOGOUT",
  MFA_ENABLE: "MFA_ENABLE",
  MFA_DISABLE: "MFA_DISABLE",
  SETTING_UPDATE: "SETTING_UPDATE",
  MOVEMENT_POST: "MOVEMENT_POST",
  APPROVAL_GRANT: "APPROVAL_GRANT",
  APPROVAL_REJECT: "APPROVAL_REJECT",
  AUDIT_LOCK: "AUDIT_LOCK",
  AUDIT_UNLOCK: "AUDIT_UNLOCK",
  HARDWARE_OVERRIDE: "HARDWARE_OVERRIDE",
  KYC_ACCESS: "KYC_ACCESS",
  KYC_PURGE: "KYC_PURGE",
};

const AUDIT_ENTITIES = {
  PRODUCT: "Product",
  PRODUCT_VARIANT: "ProductVariant",
  CATEGORY: "Category",
  SUBCATEGORY: "Subcategory",
  MATERIAL: "Material",
  GENDER: "Gender",
  ITEM: "Item",
  METAL_PRICE: "MetalPrice",
  PRICING_CONFIG: "PricingConfig",
  RFID_TAG: "RfidTag",
  BATCH_JOB: "BatchJob",
  // Phase 1 access & employee entities.
  ROLE: "ROLE",
  PERMISSION: "PERMISSION",
  EMPLOYEE: "EMPLOYEE",
  ADMIN: "ADMIN",
  SYSTEM_SETTING: "SYSTEM_SETTING",
  INVENTORY_NODE: "INVENTORY_NODE",
  STOCK_MOVEMENT: "STOCK_MOVEMENT",
  BOX_AUDIT: "BOX_AUDIT",
  GATE_PASS: "GATE_PASS",
  TAX_INVOICE: "TAX_INVOICE",
  KYC_DOCUMENT: "KYC_DOCUMENT",
  HARDWARE_DEVICE: "HARDWARE_DEVICE",
  APPROVAL: "APPROVAL",
  LIFECYCLE: "LIFECYCLE"
};

const auditLogSchema = new mongoose.Schema(
  {
    // Legacy entity-audit shape (pricing / catalog / RFID callers). Optional:
    // Phase 0 admin entries carry no catalog entity and use targetType/targetId.
    entityType: {
      type: String,
      enum: Object.values(AUDIT_ENTITIES),
      index: true
    },
    entityId: {
      type: mongoose.Schema.Types.ObjectId,
      index: true
    },
    action: {
      type: String,
      required: true,
      enum: Object.values(AUDIT_ACTIONS),
      index: true
    },
    actorId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      default: null
    },
    actorName: {
      type: String,
      default: "System"
    },
    summary: {
      type: String,
      default: ""
    },
    changes: {
      before: { type: mongoose.Schema.Types.Mixed, default: null },
      after: { type: mongoose.Schema.Types.Mixed, default: null }
    },
    metadata: {
      type: mongoose.Schema.Types.Mixed,
      default: {}
    },

    // Phase 0 — admin/security audit shape
    actor: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Admin",
      default: null
    },
    actorEmail: {
      type: String,
      default: null
    },
    targetType: {
      type: String,
      default: null,
      index: true
    },
    targetId: {
      type: mongoose.Schema.Types.ObjectId,
      default: null
    },
    before: {
      type: mongoose.Schema.Types.Mixed,
      default: null
    },
    after: {
      type: mongoose.Schema.Types.Mixed,
      default: null
    },
    reason: {
      type: String,
      default: null
    },
    ip: {
      type: String,
      default: null
    },
    userAgent: {
      type: String,
      default: null
    }
  },
  { timestamps: true }
);

auditLogSchema.index({ entityType: 1, entityId: 1, createdAt: -1 });
auditLogSchema.index({ actorId: 1, createdAt: -1 });
auditLogSchema.index({ action: 1, createdAt: -1 });
auditLogSchema.index({ actor: 1, createdAt: -1 });
auditLogSchema.index({ targetType: 1, targetId: 1, createdAt: -1 });
auditLogSchema.index({ createdAt: -1 });

// Audit entries are write-once. Block in-place edits and deletes at the
// schema level; a new entry must be recorded instead of rewriting history.
auditLogSchema.pre("save", function (next) {
  if (!this.isNew) {
    return next(new Error("AuditLog entries are immutable."));
  }
  return next();
});

auditLogSchema.pre(
  /^(update|updateOne|updateMany|delete|deleteOne|deleteMany|findOneAndUpdate|findOneAndDelete|findOneAndRemove|replaceOne)$/,
  function (next) {
    return next(new Error("AuditLog entries are immutable."));
  }
);

const AuditLog = mongoose.model("AuditLog", auditLogSchema);

/**
 * Log an audit event (fire-and-forget, never blocks caller)
 */
async function logAudit({
  entityType,
  entityId,
  action,
  actorId = null,
  actorName = "System",
  summary,
  changes = {},
  metadata = {}
}) {
  try {
    await AuditLog.create({
      entityType,
      entityId,
      action,
      actorId,
      actorName,
      summary,
      changes,
      metadata
    });
  } catch (err) {
    console.error("Audit log write failed (non-blocking):", err.message);
  }
}

module.exports = { AuditLog, logAudit, AUDIT_ACTIONS, AUDIT_ENTITIES };
