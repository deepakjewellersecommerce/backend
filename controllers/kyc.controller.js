const mongoose = require("mongoose");
const catchAsync = require("../utility/catch-async");
const { successRes, errorRes } = require("../utility");
const S = require("../services/kyc.service");
const context = (req) => ({ actor: req.admin, ip: req.ip, userAgent: req.get("user-agent") });
const validId = (id) => mongoose.Types.ObjectId.isValid(id);
const fail = (res, err) => errorRes(res, err.statusCode || 500, err.message || "KYC operation failed.");

exports.listCustomer = catchAsync(async (req, res) => {
  if (!validId(req.params.id)) return errorRes(res, 400, "Invalid customer ID.");
  const docs = await S.KycDocument.find({ customer: req.params.id }).sort({ createdAt: -1 });
  await Promise.all(docs.map((d) => S.logAccess({ document: d, ...context(req), action: "VIEW", purpose: "CUSTOMER_KYC_LIST" })));
  return successRes(res, docs.map(S.safeView));
});
exports.create = catchAsync(async (req, res) => {
  if (!validId(req.params.id)) return errorRes(res, 400, "Invalid customer ID.");
  try { return res.status(201).json({ status: "success", data: await S.createDocument({ ...req.body, customer: req.params.id }, context(req)) }); } catch (e) { return fail(res, e); }
});
exports.detail = catchAsync(async (req, res) => {
  const doc = await S.KycDocument.findById(req.params.id);
  if (!doc) return errorRes(res, 404, "KYC document not found.");
  await S.logAccess({ document: doc, ...context(req), action: "VIEW", purpose: "KYC_DETAIL" });
  return successRes(res, S.safeView(doc));
});
exports.reveal = catchAsync(async (req, res) => {
  const doc = await S.KycDocument.findById(req.params.id);
  if (!doc || doc.status === "PURGED") return errorRes(res, 404, "KYC document not found.");
  try {
    const number = S.decrypt(doc.documentNumberEnc).toString("utf8");
    await S.logAccess({ document: doc, ...context(req), action: "REVEAL", purpose: req.body.purpose || "AUTHORIZED_REVIEW" });
    return successRes(res, { documentNumber: number, expiresAt: new Date(Date.now() + 60_000) });
  } catch (_err) { return errorRes(res, 500, "KYC data could not be decrypted with the configured key."); }
});
exports.verify = catchAsync(async (req, res) => {
  const doc = await S.KycDocument.findById(req.params.id); if (!doc) return errorRes(res, 404, "KYC document not found.");
  doc.status = "VERIFIED"; doc.verifiedBy = req.admin._id; doc.verifiedAt = new Date(); await doc.save();
  await S.logAccess({ document: doc, ...context(req), action: "VERIFY", purpose: req.body.purpose || "VERIFICATION" }); return successRes(res, S.safeView(doc));
});
exports.reject = catchAsync(async (req, res) => {
  const doc = await S.KycDocument.findById(req.params.id); if (!doc) return errorRes(res, 404, "KYC document not found.");
  if (!req.body.reason) return errorRes(res, 400, "Rejection reason is required.");
  doc.status = "REJECTED"; doc.rejectionReason = req.body.reason; await doc.save();
  await S.logAccess({ document: doc, ...context(req), action: "REJECT", purpose: req.body.purpose || "REJECTION" }); return successRes(res, S.safeView(doc));
});
exports.legalHold = catchAsync(async (req, res) => {
  const doc = await S.KycDocument.findById(req.params.id); if (!doc) return errorRes(res, 404, "KYC document not found.");
  const held = req.body.legalHold !== false;
  if (held && !req.body.reason) return errorRes(res, 400, "Legal hold reason is required.");
  doc.retention.legalHold = held; doc.retention.legalHoldReason = held ? req.body.reason : null; doc.retention.legalHoldBy = held ? req.admin._id : null; doc.retention.legalHoldAt = held ? new Date() : null; await doc.save();
  await S.logAccess({ document: doc, ...context(req), action: "LEGAL_HOLD", purpose: held ? "HOLD" : "RELEASE" }); return successRes(res, S.safeView(doc));
});
exports.purgeOne = catchAsync(async (req, res) => {
  const doc = await S.KycDocument.findById(req.params.id); if (!doc) return errorRes(res, 404, "KYC document not found.");
  if (doc.retention?.legalHold) return errorRes(res, 409, "Legal hold blocks purge.");
  if (!doc.retention?.retainUntil || doc.retention.retainUntil > new Date()) return errorRes(res, 409, "Document is not eligible for purge.");
  const result = await S.purge({ dryRun: false, documentId: doc._id, ...context(req) }); return successRes(res, result);
});
// Returns the integer query value clamped to [min, max], the fallback when absent, or null when not an integer.
const intQuery = (raw, fallback, min, max) => {
  if (raw === undefined) return fallback;
  if (!/^\d+$/.test(String(raw))) return null;
  return Math.min(Math.max(Number(raw), min), max);
};
exports.expiring = catchAsync(async (req, res) => {
  const withinDays = intQuery(req.query.withinDays, 30, 1, 3650);
  const limit = intQuery(req.query.limit, 50, 1, 200);
  if (withinDays === null || limit === null) return errorRes(res, 400, "withinDays and limit must be positive integers.");
  const until = new Date(Date.now() + withinDays * 86400000);
  const docs = await S.KycDocument.find({ status: { $ne: "PURGED" }, "retention.retainUntil": { $lte: until, $ne: null } }).sort({ "retention.retainUntil": 1 }).limit(limit);
  await Promise.all(docs.map((d) => S.logAccess({ document: d, ...context(req), action: "VIEW", purpose: "RETENTION_QUEUE" })));
  return successRes(res, docs.map(S.safeView));
});
exports.accessLogs = catchAsync(async (req, res) => {
  const limit = intQuery(req.query.limit, 50, 1, 500);
  if (limit === null) return errorRes(res, 400, "limit must be a positive integer.");
  const filter = {};
  if (req.query.customerId !== undefined) {
    if (!mongoose.isValidObjectId(req.query.customerId)) return errorRes(res, 400, "Invalid customer ID.");
    filter.customer = req.query.customerId;
  }
  return successRes(res, await S.KycAccessLog.find(filter).sort({ createdAt: -1 }).limit(limit).lean());
});
exports.getRetention = catchAsync(async (_req, res) => successRes(res, await S.getPolicy()));
exports.updateRetention = catchAsync(async (req, res) => {
  const { retentionMonths, purgeMode, graceDays } = req.body;
  if (retentionMonths != null && (!Number.isInteger(retentionMonths) || retentionMonths < 1)) return errorRes(res, 400, "retentionMonths must be null or a positive integer.");
  if (purgeMode && !["HARD_DELETE", "ANONYMIZE"].includes(purgeMode)) return errorRes(res, 400, "Invalid purgeMode.");
  const policy = await S.getPolicy();
  policy.retentionMonths = retentionMonths ?? null; policy.purgeMode = purgeMode || policy.purgeMode; policy.graceDays = Number.isInteger(graceDays) && graceDays >= 0 ? graceDays : policy.graceDays;
  policy.isConfigured = policy.retentionMonths != null; policy.confirmedBy = req.admin._id; policy.confirmedAt = new Date(); policy.effectiveFrom = new Date(); policy.version += 1; await policy.save();
  if (policy.isConfigured) await S.KycDocument.updateMany({ status: { $ne: "PURGED" }, "retention.legalHold": { $ne: true }, "retention.retainUntil": null }, { $set: { "retention.policyId": policy._id, "retention.retainUntil": new Date(Date.now() + policy.retentionMonths * 30.4375 * 86400000 + policy.graceDays * 86400000) } });
  return successRes(res, policy);
});
exports.cronPurge = catchAsync(async (req, res) => {
  if (!process.env.KYC_CRON_SECRET || req.get("x-cron-secret") !== process.env.KYC_CRON_SECRET) return errorRes(res, 401, "Unauthorized cron request.");
  return successRes(res, await S.purge({ dryRun: req.body?.dryRun !== false }));
});
