import crypto from 'node:crypto';
import { getEnvConfig } from '../../config/env.js';

function parseSymmetricKey(rawKey) {
  const clean = String(rawKey || '').trim();
  if (!clean) return null;
  if (/^[0-9a-f]{64}$/i.test(clean)) {
    return Buffer.from(clean, 'hex');
  }
  const b64 = Buffer.from(clean, 'base64');
  if (b64.length === 32) {
    return b64;
  }
  return crypto.createHash('sha256').update(clean).digest();
}

export function resolvePiiCryptoConfig(override = {}) {
  const env = override.env || getEnvConfig();
  const activeKeyId = override.keyId || env.piiEncryptionKeyId || 'pii-v1';
  const rawActiveKey = override.encryptionKey || env.piiEncryptionKey || '';
  const rawHmacKey = override.hmacKey || env.piiSearchHmacKey || '';

  const keyRing = {};
  if (env.piiEncryptionKeys && typeof env.piiEncryptionKeys === 'object') {
    for (const [kId, rawK] of Object.entries(env.piiEncryptionKeys)) {
      const parsed = parseSymmetricKey(rawK);
      if (parsed) keyRing[kId] = parsed;
    }
  }
  if (override.keyRing && typeof override.keyRing === 'object') {
    for (const [kId, rawK] of Object.entries(override.keyRing)) {
      const parsed = Buffer.isBuffer(rawK) ? rawK : parseSymmetricKey(rawK);
      if (parsed) keyRing[kId] = parsed;
    }
  }

  const activeKeyBuf = parseSymmetricKey(rawActiveKey);
  if (activeKeyBuf) {
    keyRing[activeKeyId] = activeKeyBuf;
  }

  return {
    enabled: Boolean(activeKeyBuf),
    activeKeyId,
    activeKey: activeKeyBuf,
    keyRing,
    hmacKey: rawHmacKey || rawActiveKey || ''
  };
}

export function encryptPiiValue(plaintext, cryptoCfg = resolvePiiCryptoConfig()) {
  if (plaintext === null || plaintext === undefined || plaintext === '') return null;
  if (!cryptoCfg.enabled || !cryptoCfg.activeKey) return String(plaintext);

  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', cryptoCfg.activeKey, iv);
  const encrypted = Buffer.concat([
    cipher.update(String(plaintext), 'utf8'),
    cipher.final()
  ]);
  const authTag = cipher.getAuthTag();
  return `enc:${cryptoCfg.activeKeyId}:${iv.toString('base64url')}:${authTag.toString('base64url')}:${encrypted.toString('base64url')}`;
}

export function decryptPiiValue(ciphertext, cryptoCfg = resolvePiiCryptoConfig()) {
  if (ciphertext === null || ciphertext === undefined || ciphertext === '') return null;
  const str = String(ciphertext);
  if (!str.startsWith('enc:')) {
    return str;
  }

  const parts = str.split(':');
  if (parts.length !== 5) {
    throw new Error('Malformed encrypted PII payload.');
  }
  const [, keyVersion, ivB64, tagB64, dataB64] = parts;
  const keyBuf = cryptoCfg.keyRing?.[keyVersion] || cryptoCfg.activeKey;
  if (!keyBuf) {
    throw new Error(`Missing PII decryption key for version "${keyVersion}".`);
  }

  const decipher = crypto.createDecipheriv(
    'aes-256-gcm',
    keyBuf,
    Buffer.from(ivB64, 'base64url')
  );
  decipher.setAuthTag(Buffer.from(tagB64, 'base64url'));
  const decrypted = Buffer.concat([
    decipher.update(Buffer.from(dataB64, 'base64url')),
    decipher.final()
  ]);
  return decrypted.toString('utf8');
}

export function computeBlindIndexHash(value, cryptoCfg = resolvePiiCryptoConfig()) {
  if (value === null || value === undefined) return null;
  const normalized = String(value).trim();
  if (!normalized || !cryptoCfg.hmacKey) return null;
  return crypto
    .createHmac('sha256', String(cryptoCfg.hmacKey))
    .update(normalized)
    .digest('hex');
}

function scrubJsonPii(jsonObj, encryptedActive) {
  if (!jsonObj || typeof jsonObj !== 'object' || !encryptedActive) return jsonObj;
  const clone = { ...jsonObj };
  if (clone.buyerName) clone.buyerName = '[ENCRYPTED]';
  if (clone.buyerGstin) clone.buyerGstin = null;
  return clone;
}

/**
 * Encrypts buyer_name and buyer_gstin on transaction persistence rows when PII encryption is configured,
 * computing separate keyed blind-index hashes for exact-match search.
 */
export function encryptTransactionRowPii(row, cryptoCfg = resolvePiiCryptoConfig()) {
  const buyerName = row?.source_row_json?.buyerName || row?.effective_json?.buyerName || null;
  const buyerGstin =
    row?.buyer_gstin || row?.effective_json?.buyerGstin || row?.source_row_json?.buyerGstin || null;

  const normalizedGstin = buyerGstin ? String(buyerGstin).trim().toUpperCase() : null;
  const normalizedName = buyerName ? String(buyerName).trim().toLowerCase() : null;

  const buyerGstinHash = computeBlindIndexHash(normalizedGstin, cryptoCfg);
  const buyerNameHash = computeBlindIndexHash(normalizedName, cryptoCfg);

  if (!cryptoCfg.enabled) {
    return {
      ...row,
      buyer_name_enc: null,
      buyer_gstin_enc: null,
      buyer_gstin_hash: buyerGstinHash,
      buyer_name_hash: buyerNameHash,
      pii_key_version: null
    };
  }

  return {
    ...row,
    buyer_gstin: null,
    buyer_name_enc: buyerName ? encryptPiiValue(buyerName, cryptoCfg) : null,
    buyer_gstin_enc: normalizedGstin ? encryptPiiValue(normalizedGstin, cryptoCfg) : null,
    buyer_gstin_hash: buyerGstinHash,
    buyer_name_hash: buyerNameHash,
    pii_key_version: cryptoCfg.activeKeyId,
    source_row_json: scrubJsonPii(row.source_row_json, true),
    effective_json: scrubJsonPii(row.effective_json, true)
  };
}

/**
 * Decrypts encrypted buyer_name_enc / buyer_gstin_enc fields in the service layer only.
 */
export function decryptTransactionRowPii(row, cryptoCfg = resolvePiiCryptoConfig()) {
  if (!row || typeof row !== 'object') return row;
  const hasEnc = Boolean(row.buyer_name_enc || row.buyer_gstin_enc);
  if (!hasEnc) return row;

  const decName = row.buyer_name_enc ? decryptPiiValue(row.buyer_name_enc, cryptoCfg) : null;
  const decGstin = row.buyer_gstin_enc ? decryptPiiValue(row.buyer_gstin_enc, cryptoCfg) : null;

  const restoreObj = (obj) => {
    if (!obj || typeof obj !== 'object') return obj;
    return {
      ...obj,
      ...(decName !== null ? { buyerName: decName } : {}),
      ...(decGstin !== null ? { buyerGstin: decGstin } : {})
    };
  };

  return {
    ...row,
    buyer_gstin: decGstin ?? row.buyer_gstin ?? null,
    source_row_json: restoreObj(row.source_row_json),
    effective_json: restoreObj(row.effective_json)
  };
}
