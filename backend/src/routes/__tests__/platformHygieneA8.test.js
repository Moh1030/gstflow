import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import crypto from 'node:crypto';
import { Writable } from 'node:stream';
import { computeGstinCheckDigit } from '@gstflow/gst-engine';
import { createApp } from '../../app.js';
import { createInMemoryRlsStore } from '../../db/inMemoryRlsStore.js';
import { createLogger } from '../../middleware/observability.js';
import {
  encryptPiiValue,
  decryptPiiValue,
  resolvePiiCryptoConfig
} from '../../services/crypto/piiEncryptionService.js';

function makeSampleGstin(stateCode, pan, entity = '1') {
  const prefix14 = `${stateCode}${pan}${entity}Z`;
  return `${prefix14}${computeGstinCheckDigit(prefix14)}`;
}

const SAMPLE_SELLER_WB = makeSampleGstin('19', 'AABCS1429B', '1');
const SAMPLE_BUYER_KA = makeSampleGstin('29', 'AABCB1234C', '1');

const CSV_HEADER = [
  'Seller Gstin',
  'Invoice Number',
  'Invoice Date',
  'Transaction Type',
  'Hsn/sac',
  'Sku',
  'Ship From State',
  'Ship To State',
  'Tax Exclusive Gross',
  'Cgst Rate',
  'Sgst Rate',
  'Igst Rate',
  'Cgst Tax',
  'Sgst Tax',
  'Igst Tax',
  'Total Tax Amount',
  'Customer Bill To Gstid',
  'Buyer Name'
].join(',');

const SAMPLE_CSV = [
  CSV_HEADER,
  `${SAMPLE_SELLER_WB},SAMPLE-A8-01,2026-11-10,Shipment,85183000,SKU-1,WEST BENGAL,KARNATAKA,1000.00,0,0,18,0,0,180.00,180.00,${SAMPLE_BUYER_KA},SAMPLE Confidential Buyer Ltd`,
  `${SAMPLE_SELLER_WB},SAMPLE-A8-02,2026-11-11,Shipment,85183000,SKU-2,WEST BENGAL,KARNATAKA,500.00,0,0,18,0,0,90.00,90.00,,SAMPLE Hidden Person`
].join('\n');

const USERS = {
  'token-owner': { id: '11111111-1111-4111-8111-111111111111', email: 'owner@sample.test' }
};

describe('Task A8: Strict CSP, CORS allowlist, Pino PII redaction & AES-256-GCM column encryption', () => {
  const prevKeyId = process.env.PII_ENCRYPTION_KEY_ID;
  const prevEncKey = process.env.PII_ENCRYPTION_KEY;
  const prevHmacKey = process.env.PII_SEARCH_HMAC_KEY;

  const keyV1Hex = crypto.randomBytes(32).toString('hex');
  const keyV2Hex = crypto.randomBytes(32).toString('hex');
  const hmacKeyHex = crypto.randomBytes(32).toString('hex');

  let server;
  let baseUrl;
  let store;
  let logChunks;

  beforeAll(async () => {
    process.env.PII_ENCRYPTION_KEY_ID = 'pii-v1';
    process.env.PII_ENCRYPTION_KEY = keyV1Hex;
    process.env.PII_SEARCH_HMAC_KEY = hmacKeyHex;

    logChunks = [];
    const dest = new Writable({
      write(chunk, _enc, cb) {
        logChunks.push(chunk.toString('utf8'));
        cb();
      }
    });
    const logger = createLogger({ level: 'info', destination: dest });

    store = createInMemoryRlsStore();
    const app = createApp({
      store,
      logger,
      corsOrigin: 'https://app.gstflow.example,https://ca.gstflow.example',
      verifyToken: async (token) => USERS[token] || null,
      rateLimit: { apiLimit: 500, writeLimit: 300 }
    });
    await new Promise((resolve) => {
      server = app.listen(0, () => {
        baseUrl = `http://127.0.0.1:${server.address().port}`;
        resolve();
      });
    });
  });

  afterAll(async () => {
    if (prevKeyId === undefined) delete process.env.PII_ENCRYPTION_KEY_ID;
    else process.env.PII_ENCRYPTION_KEY_ID = prevKeyId;
    if (prevEncKey === undefined) delete process.env.PII_ENCRYPTION_KEY;
    else process.env.PII_ENCRYPTION_KEY = prevEncKey;
    if (prevHmacKey === undefined) delete process.env.PII_SEARCH_HMAC_KEY;
    else process.env.PII_SEARCH_HMAC_KEY = prevHmacKey;

    await new Promise((resolve) => server.close(resolve));
  });

  it('enforces strict CSP headers, CORS allowlist, and zero-PII Pino structured log redaction', async () => {
    // Allowed origin receives CSP & CORS allow header
    const okRes = await fetch(`${baseUrl}/api/health`, {
      headers: { Origin: 'https://ca.gstflow.example' }
    });
    expect(okRes.status).toBe(200);
    expect(okRes.headers.get('access-control-allow-origin')).toBe('https://ca.gstflow.example');
    const csp = okRes.headers.get('content-security-policy');
    expect(csp).toContain("default-src 'none'");
    expect(csp).toContain("frame-ancestors 'none'");
    expect(okRes.headers.get('referrer-policy')).toBe('no-referrer');

    // Disallowed origin gets 403 CORS_ORIGIN_FORBIDDEN
    const badRes = await fetch(`${baseUrl}/api/health`, {
      headers: { Origin: 'https://evil-attacker.example' }
    });
    expect(badRes.status).toBe(403);
    expect((await badRes.json()).error.code).toBe('CORS_ORIGIN_FORBIDDEN');

    // Pino redaction catches GSTINs, buyer names, passcodes, and bearer tokens inside nested payloads
    const customChunks = [];
    const customLogger = createLogger({
      level: 'info',
      destination: new Writable({
        write(chunk, _e, cb) {
          customChunks.push(chunk.toString('utf8'));
          cb();
        }
      })
    });
    customLogger.info(
      {
        buyerName: 'SAMPLE Secret Name',
        buyer_gstin: SAMPLE_BUYER_KA,
        passcode: '998877',
        nestedNote: `Lookup failed for GSTIN ${SAMPLE_BUYER_KA} and Bearer secret.jwt.123`
      },
      'diagnostic event'
    );
    const serialized = customChunks.join('\n');
    expect(serialized).not.toContain('SAMPLE Secret Name');
    expect(serialized).not.toContain(SAMPLE_BUYER_KA);
    expect(serialized).not.toContain('998877');
    expect(serialized).not.toContain('secret.jwt.123');
    expect(serialized).toContain('[REDACTED_GSTIN]');
  });

  it('encrypts buyer_name & buyer_gstin at rest (AES-256-GCM), supports blind-index search, and decrypts in service layer', async () => {
    const bizRes = await fetch(`${baseUrl}/api/businesses`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer token-owner' },
      body: JSON.stringify({
        legalName: 'SAMPLE A8 Encrypted Biz',
        gstins: [{ gstin: SAMPLE_SELLER_WB, isPrimary: true }]
      })
    });
    const businessId = (await bizRes.json()).business.id;

    const upRes = await fetch(`${baseUrl}/api/businesses/${businessId}/uploads`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer token-owner' },
      body: JSON.stringify({ csvText: SAMPLE_CSV, fileName: 'a8-enc.csv', period: '2026-11' })
    });
    expect(upRes.status).toBe(201);
    const runId = (await upRes.json()).results[0].run.id;

    // 1) Stored rows at rest hold AES-256-GCM ciphertexts & HMAC hashes, ZERO plaintext buyer PII
    const rawStoredRows = store._getRawTransactionsForTest(runId);
    expect(rawStoredRows).toHaveLength(2);
    expect(rawStoredRows[0].buyer_gstin).toBeNull();
    expect(rawStoredRows[0].buyer_name_enc).toMatch(/^enc:pii-v1:/);
    expect(rawStoredRows[0].buyer_gstin_enc).toMatch(/^enc:pii-v1:/);
    expect(rawStoredRows[0].buyer_gstin_hash).toMatch(/^[a-f0-9]{64}$/);
    expect(rawStoredRows[0].buyer_name_hash).toMatch(/^[a-f0-9]{64}$/);
    expect(rawStoredRows[0].pii_key_version).toBe('pii-v1');
    const rawDump = JSON.stringify(rawStoredRows);
    expect(rawDump).not.toContain('SAMPLE Confidential Buyer Ltd');
    expect(rawDump).not.toContain('SAMPLE Hidden Person');
    expect(rawDump).not.toContain(SAMPLE_BUYER_KA);

    // 2) Service layer GET /runs/:runId decrypts seamlessly
    const getRunRes = await fetch(`${baseUrl}/api/businesses/${businessId}/runs/${runId}`, {
      headers: { Authorization: 'Bearer token-owner' }
    });
    expect(getRunRes.status).toBe(200);
    const getRunJson = await getRunRes.json();
    expect(getRunJson.transactions[0].buyer_gstin).toBe(SAMPLE_BUYER_KA);
    expect(getRunJson.transactions[0].effective_json.buyerName).toBe(
      'SAMPLE Confidential Buyer Ltd'
    );
    expect(getRunJson.transactions[1].effective_json.buyerName).toBe('SAMPLE Hidden Person');

    // 3) Keyed blind-index search locates encrypted buyer GSTIN without plaintext DB column
    const searchRes = await fetch(
      `${baseUrl}/api/businesses/${businessId}/runs/${runId}/search?buyerGstin=${SAMPLE_BUYER_KA}`,
      { headers: { Authorization: 'Bearer token-owner' } }
    );
    expect(searchRes.status).toBe(200);
    const searchJson = await searchRes.json();
    expect(searchJson.transactions).toHaveLength(1);
    expect(searchJson.transactions[0].buyer_gstin).toBe(SAMPLE_BUYER_KA);
    expect(searchJson.transactions[0].effective_json.buyerName).toBe(
      'SAMPLE Confidential Buyer Ltd'
    );

    // 4) Auth-tag tamper detection & key rotation
    const v1Cfg = resolvePiiCryptoConfig({ keyId: 'pii-v1', encryptionKey: keyV1Hex });
    const enc = encryptPiiValue('SensitiveBuyer', v1Cfg);
    const rotatedCfg = resolvePiiCryptoConfig({
      keyId: 'pii-v2',
      encryptionKey: keyV2Hex,
      keyRing: { 'pii-v1': keyV1Hex, 'pii-v2': keyV2Hex }
    });
    expect(decryptPiiValue(enc, rotatedCfg)).toBe('SensitiveBuyer');

    // Tampered auth tag fails GCM verification cleanly
    const parts = enc.split(':');
    parts[4] = `${parts[4].slice(0, -2)}AA`;
    expect(() => decryptPiiValue(parts.join(':'), rotatedCfg)).toThrow();
  });
});
