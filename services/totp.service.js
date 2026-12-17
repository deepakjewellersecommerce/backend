const crypto = require("crypto");
const bcrypt = require("bcrypt");
const { authenticator } = require("otplib");
const QRCode = require("qrcode");

const ALGORITHM = "aes-256-gcm";
const DEV_FALLBACK_KEY = "dj-admin-dev-totp-encryption-key-change-me";
const ISSUER = "DJ Admin";
const TOTP_WINDOW = 1;

const totp = authenticator.clone({ window: TOTP_WINDOW });

/**
 * Derive the AES key from TOTP_ENCRYPTION_KEY. A 64-char hex string is used
 * directly (32 bytes); anything else is hashed with SHA-256. A clear dev
 * fallback keeps local/test runs working without provisioning a key.
 */
function getKey() {
  const raw = process.env.TOTP_ENCRYPTION_KEY || DEV_FALLBACK_KEY;
  if (/^[0-9a-fA-F]{64}$/.test(raw)) {
    return Buffer.from(raw, "hex");
  }
  return crypto.createHash("sha256").update(raw).digest();
}

function getKeyId() {
  return process.env.TOTP_KEY_ID || crypto.createHash("sha256").update(getKey()).digest("hex").slice(0, 12);
}

/**
 * Encrypt a TOTP secret with AES-256-GCM.
 * @param {string} secret base32 TOTP secret
 * @returns {string} JSON envelope {keyId, iv, tag, ciphertext}
 */
function encryptSecret(secret) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv(ALGORITHM, getKey(), iv);
  const ciphertext = Buffer.concat([
    cipher.update(String(secret), "utf8"),
    cipher.final(),
  ]);
  const tag = cipher.getAuthTag();
  return JSON.stringify({
    keyId: getKeyId(),
    iv: iv.toString("hex"),
    tag: tag.toString("hex"),
    ciphertext: ciphertext.toString("hex"),
  });
}

/**
 * Decrypt a stored TOTP secret.
 * @param {string|object} envelope JSON string or parsed object
 * @returns {string} base32 secret
 */
function decryptSecret(envelope) {
  if (!envelope) throw new Error("Missing TOTP secret.");
  const parsed = typeof envelope === "string" ? JSON.parse(envelope) : envelope;
  const iv = Buffer.from(parsed.iv, "hex");
  const tag = Buffer.from(parsed.tag, "hex");
  const ciphertext = Buffer.from(parsed.ciphertext, "hex");
  const decipher = crypto.createDecipheriv(ALGORITHM, getKey(), iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([
    decipher.update(ciphertext),
    decipher.final(),
  ]).toString("utf8");
}

function generateSecret() {
  return authenticator.generateSecret();
}

function keyUri(secret, label) {
  return authenticator.keyuri(label || "admin", ISSUER, secret);
}

async function qrDataUrl(uri) {
  return QRCode.toDataURL(uri, {
    errorCorrectionLevel: "M",
    margin: 1,
    width: 256,
  });
}

/**
 * Verify a 6-digit TOTP code and return the matched time step so callers can
 * reject replays.
 * @returns {{valid: boolean, step?: number}}
 */
function verifyTotp(secret, token) {
  if (!secret || !token) return { valid: false };
  const clean = String(token).replace(/\s+/g, "");
  const delta = totp.checkDelta(clean, secret);
  if (delta === null) return { valid: false };
  const currentStep = Math.floor(Date.now() / 1000 / 30);
  return { valid: true, step: currentStep + delta };
}

const RECOVERY_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

function randomRecoveryCode() {
  const bytes = crypto.randomBytes(8);
  let out = "";
  for (let i = 0; i < 8; i += 1) {
    out += RECOVERY_ALPHABET[bytes[i] % RECOVERY_ALPHABET.length];
  }
  return `${out.slice(0, 4)}-${out.slice(4)}`;
}

/**
 * Generate one-time recovery codes and their bcrypt hashes.
 * @param {number} count
 * @returns {Promise<{codes: string[], hashes: string[]}>}
 */
async function generateRecoveryCodes(count = 10) {
  const codes = [];
  for (let i = 0; i < count; i += 1) {
    codes.push(randomRecoveryCode());
  }
  const hashes = await Promise.all(codes.map((code) => bcrypt.hash(code, 10)));
  return { codes, hashes };
}

/**
 * Check a submitted recovery code against a list of hashes.
 * @returns {Promise<number>} index of the matching hash, or -1
 */
async function matchRecoveryCode(code, hashes = []) {
  if (!code) return -1;
  const value = String(code).trim().toUpperCase();
  for (let i = 0; i < hashes.length; i += 1) {
    try {
      // Stored hashes are lowercase bcrypt strings; codes are uppercase.
      if (await bcrypt.compare(value, hashes[i])) return i;
    } catch (_err) {
      // Ignore malformed hashes and keep checking the rest.
    }
  }
  return -1;
}

module.exports = {
  ISSUER,
  encryptSecret,
  decryptSecret,
  generateSecret,
  keyUri,
  qrDataUrl,
  verifyTotp,
  generateRecoveryCodes,
  matchRecoveryCode,
};
