import { isValidStateCode } from '../rules/stateCodes.js';

const GSTIN_ALPHABET = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ';
// Standard 15-char GSTIN structure:
// 2 digits state + 5 alpha PAN + 4 digits PAN + 1 alpha PAN + 1 entity (1-9A-Z) + Z (default) + 1 check char
// TODO: CA verification — Confirm whether specialized registrations (e.g. UN bodies / UIN) can differ in pos 13-14.
const GSTIN_REGEX = /^([0-9]{2})([A-Z]{5}[0-9]{4}[A-Z]{1})([1-9A-Z]{1})(Z)([0-9A-Z]{1})$/;

/**
 * Computes the 15th Mod-36 checksum character for a 14-character GSTIN prefix.
 */
export function computeGstinCheckDigit(prefix14) {
  if (typeof prefix14 !== 'string' || prefix14.length !== 14) {
    return null;
  }
  const upper = prefix14.toUpperCase();
  let sum = 0;

  for (let i = 0; i < 14; i += 1) {
    const charValue = GSTIN_ALPHABET.indexOf(upper[i]);
    if (charValue === -1) {
      return null;
    }
    const factor = i % 2 === 0 ? 1 : 2;
    const product = charValue * factor;
    const quotient = Math.floor(product / 36);
    const remainder = product % 36;
    sum += quotient + remainder;
  }

  const checkCodePoint = (36 - (sum % 36)) % 36;
  return GSTIN_ALPHABET[checkCodePoint];
}

/**
 * Validates a 15-character Indian GSTIN (format, valid state code, and Mod-36 checksum).
 * Returns { valid, normalized, stateCode, pan, reason }.
 */
export function validateGstin(gstin) {
  if (gstin === null || gstin === undefined || String(gstin).trim() === '') {
    return {
      valid: false,
      normalized: null,
      stateCode: null,
      pan: null,
      reason: 'GSTIN is empty'
    };
  }

  const normalized = String(gstin).trim().toUpperCase();
  const match = normalized.match(GSTIN_REGEX);

  if (!match) {
    return {
      valid: false,
      normalized,
      stateCode: null,
      pan: null,
      reason: 'GSTIN does not match the 15-character alphanumeric structure'
    };
  }

  const stateCode = match[1];
  const pan = match[2];

  if (!isValidStateCode(stateCode)) {
    return {
      valid: false,
      normalized,
      stateCode,
      pan,
      reason: `Invalid GST state code "${stateCode}" in GSTIN`
    };
  }

  const expectedCheckDigit = computeGstinCheckDigit(normalized.slice(0, 14));
  const actualCheckDigit = normalized[14];

  if (expectedCheckDigit !== actualCheckDigit) {
    return {
      valid: false,
      normalized,
      stateCode,
      pan,
      reason: 'GSTIN checksum verification failed'
    };
  }

  return {
    valid: true,
    normalized,
    stateCode,
    pan,
    reason: null
  };
}
