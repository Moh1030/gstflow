import crypto from 'node:crypto';

/**
 * Generates an unguessable 256-bit URL-safe share token.
 * Only its SHA-256 hex digest (`token_hash`) is persisted.
 */
export function generateShareToken() {
  return crypto.randomBytes(32).toString('base64url');
}

export function hashShareToken(rawToken) {
  return crypto.createHash('sha256').update(String(rawToken || '')).digest('hex');
}

/**
 * Hashes an optional owner-set share link passcode with scrypt (per-link 16-byte salt).
 */
export function hashSharePasscode(passcode) {
  if (!passcode) return null;
  const clean = String(passcode);
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(clean, salt, 64).toString('hex');
  return `scrypt$${salt}$${derived}`;
}

export function verifySharePasscode(candidate, storedHash) {
  if (!storedHash) return true;
  if (!candidate) return false;
  const parts = String(storedHash).split('$');
  if (parts.length !== 3 || parts[0] !== 'scrypt') return false;
  const [, salt, expectedHex] = parts;
  const derived = crypto.scryptSync(String(candidate), salt, 64);
  const expected = Buffer.from(expectedHex, 'hex');
  if (derived.length !== expected.length) return false;
  return crypto.timingSafeEqual(derived, expected);
}

/**
 * One-way SHA-256 hash of client IP / User-Agent for privacy-safe audit trail correlation.
 */
export function hashClientAttribute(value) {
  if (!value) return null;
  const salt = process.env.LOG_HASH_SALT || 'gstflow-share-telemetry';
  return crypto
    .createHash('sha256')
    .update(`${salt}|${String(value)}`)
    .digest('hex');
}
