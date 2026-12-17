const crypto = require('crypto');
const OtpChallenge = require('../models/otp-challenge.model');
const ApiError = require('../utility/ApiError');
const digest = (code, salt) => crypto.createHash('sha256').update(`${salt}:${code}`).digest('hex');
async function create({ subject, purpose }) {
  const recent = await OtpChallenge.findOne({ subject, purpose, createdAt: { $gt: new Date(Date.now() - 60000) } }).lean();
  if (recent) throw new ApiError(429, 'OTP_RESEND_COOLDOWN');
  const code = String(crypto.randomInt(0, 1000000)).padStart(6, '0');
  const salt = crypto.randomBytes(16).toString('hex');
  const row = await OtpChallenge.create({ subject, purpose, codeHash: `${salt}:${digest(code, salt)}`, expiresAt: new Date(Date.now() + 10 * 60000) });
  return { challenge: row, code };
}
async function verify({ challengeId, subject, purpose, code }) {
  const row = await OtpChallenge.findOne({ _id: challengeId, subject, purpose });
  if (!row || row.consumedAt || row.expiresAt <= new Date()) throw new ApiError(400, 'OTP_EXPIRED_OR_USED');
  if (row.attempts >= 5) throw new ApiError(429, 'OTP_ATTEMPTS_EXCEEDED');
  const [salt, hash] = row.codeHash.split(':');
  const candidate = Buffer.from(digest(String(code), salt));
  if (candidate.length !== Buffer.from(hash).length || !crypto.timingSafeEqual(candidate, Buffer.from(hash))) {
    row.attempts += 1; await row.save(); throw new ApiError(400, 'INVALID_OTP');
  }
  row.consumedAt = new Date(); await row.save(); return row;
}
module.exports = { create, verify };
