const Approval = require('../models/approval-request.model');
const otp = require('./otp.service');
const ApiError = require('../utility/ApiError');
const movement = require('./stock-movement.service');
async function create({ kind, maker, authorizer, receiver, payload }) {
  if (!authorizer || !receiver) throw new ApiError(400, 'APPROVER_AND_RECEIVER_REQUIRED');
  if (String(authorizer) === String(maker) || String(receiver) === String(maker)) throw new ApiError(400, 'SELF_APPROVAL_FORBIDDEN');
  if (String(receiver) === String(maker)) throw new ApiError(400, 'SELF_APPROVAL_FORBIDDEN');
  const row = await Approval.create({ kind, maker, receiver, payload: JSON.parse(JSON.stringify(payload)), expiresAt: new Date(Date.now() + 15 * 60000) });
  const authOtp = await otp.create({ subject: authorizer, purpose: `approval:${row._id}:authorizer` });
  const receiveOtp = await otp.create({ subject: receiver, purpose: `approval:${row._id}:receiver` });
  row.authorizerChallenge = authOtp.challenge._id; row.receiverChallenge = receiveOtp.challenge._id; await row.save();
  return { approval: row, otp: { authorizer: authOtp.code, receiver: receiveOtp.code } };
}
async function authorize({ id, actor, challengeId, code }) {
  const row = await Approval.findById(id); if (!row) throw new ApiError(404, 'APPROVAL_NOT_FOUND');
  if (row.status !== 'PENDING_AUTHORIZER' || row.expiresAt <= new Date()) { row.status='EXPIRED'; await row.save(); throw new ApiError(409,'APPROVAL_EXPIRED'); }
  if (String(actor) === String(row.maker)) throw new ApiError(403,'SELF_APPROVAL_FORBIDDEN');
  await otp.verify({ challengeId: challengeId || row.authorizerChallenge, subject: actor, purpose: `approval:${row._id}:authorizer`, code });
  row.authorizer = actor; row.status='PENDING_RECEIVER'; await row.save(); return row;
}
async function receive({ id, actor, code }) {
  const row = await Approval.findById(id); if (!row) throw new ApiError(404,'APPROVAL_NOT_FOUND');
  if (row.status !== 'PENDING_RECEIVER' || row.expiresAt <= new Date()) { row.status='EXPIRED'; await row.save(); throw new ApiError(409,'APPROVAL_EXPIRED'); }
  if (String(actor) === String(row.maker)) throw new ApiError(403,'SELF_APPROVAL_FORBIDDEN');
  if (String(actor) !== String(row.receiver)) throw new ApiError(403,'WRONG_RECEIVER');
  await otp.verify({ challengeId: row.receiverChallenge, subject: actor, purpose: `approval:${row._id}:receiver`, code });
  const posted = await movement.postMovement({ ...row.payload, performedBy: row.maker, approvalId: row._id });
  row.status='APPROVED'; row.movement=posted._id; await row.save(); return { approval: row, movement: posted };
}
async function cancel({ id, actor, reason }) { const row = await Approval.findById(id); if (!row) throw new ApiError(404,'APPROVAL_NOT_FOUND'); if (String(row.maker)!==String(actor)) throw new ApiError(403,'FORBIDDEN'); if (!['PENDING_AUTHORIZER','PENDING_RECEIVER'].includes(row.status)) throw new ApiError(409,'APPROVAL_NOT_PENDING'); row.status='REJECTED'; row.rejectionReason=reason||''; await row.save(); return row; }
module.exports = { create, authorize, receive, cancel };
