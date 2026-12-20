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
