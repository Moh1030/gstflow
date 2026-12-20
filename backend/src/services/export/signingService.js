import crypto from 'node:crypto';
import zlib from 'node:zlib';
import ExcelJS from 'exceljs';
import { getEnvConfig } from '../../config/env.js';

let cachedDevKeyPair = null;

function normalizePem(pem) {
  return String(pem || '')
    .trim()
    .replace(/\\n/g, '\n');
}

function getOrCreateEphemeralDevKeyPair() {
  if (!cachedDevKeyPair) {
    const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
    cachedDevKeyPair = {
      keyId: 'gstflow-dev-ephemeral-1',
      privateKeyPem: privateKey.export({ type: 'pkcs8', format: 'pem' }),
      publicKeyPem: publicKey.export({ type: 'spki', format: 'pem' })
    };
  }
  return cachedDevKeyPair;
}

/**
 * Resolves the active Ed25519 signing key from environment (or ephemeral key outside production)
 * and the trusted verification key ring supporting rotated public keys by keyId.
 */
export function resolveSigningConfig(options = {}) {
  const env = options.env || getEnvConfig();
  const keyRing = {};

  if (env.exportSigningPublicKeys && typeof env.exportSigningPublicKeys === 'object') {
    for (const [kId, pem] of Object.entries(env.exportSigningPublicKeys)) {
      if (kId && pem) {
        keyRing[kId] = normalizePem(pem);
      }
    }
  }

  let activeKeyId = options.keyId || env.exportSigningKeyId || '';
  let privateKeyPem = options.privateKeyPem ? normalizePem(options.privateKeyPem) : '';

  if (!privateKeyPem && env.exportSigningPrivateKey) {
    privateKeyPem = normalizePem(env.exportSigningPrivateKey);
    activeKeyId = activeKeyId || 'gstflow-env-key-1';
  }

  if (privateKeyPem) {
    const privObj = crypto.createPrivateKey(privateKeyPem);
    const derivedPubPem = crypto
      .createPublicKey(privObj)
      .export({ type: 'spki', format: 'pem' });
    if (!keyRing[activeKeyId]) {
      keyRing[activeKeyId] = derivedPubPem;
    }
    return { activeKeyId, privateKeyPem, publicKeys: keyRing };
  }

  if (env.nodeEnv === 'production') {
    return {
      activeKeyId: null,
      privateKeyPem: null,
      publicKeys: keyRing
    };
  }

  const devPair = getOrCreateEphemeralDevKeyPair();
  activeKeyId = activeKeyId || devPair.keyId;
  keyRing[activeKeyId] = keyRing[activeKeyId] || devPair.publicKeyPem;

  return {
    activeKeyId,
    privateKeyPem: devPair.privateKeyPem,
    publicKeys: keyRing
  };
}

export function canonicalJsonString(value) {
  if (value === null || value === undefined) return 'null';
  if (Array.isArray(value)) {
    return `[${value.map(canonicalJsonString).join(',')}]`;
  }
  if (typeof value === 'object') {
    const keys = Object.keys(value).sort();
    return `{${keys
      .filter((k) => value[k] !== undefined)
      .map((k) => `${JSON.stringify(k)}:${canonicalJsonString(value[k])}`)
      .join(',')}}`;
  }
  return JSON.stringify(value);
}

export function sha256Hex(input) {
  return crypto.createHash('sha256').update(input).digest('hex');
}

export function signDigestEd25519(payloadString, signingOptions = {}) {
  const cfg = resolveSigningConfig(signingOptions);
  if (!cfg.privateKeyPem || !cfg.activeKeyId) {
    return { keyId: null, signature: null };
  }
  const privKey = crypto.createPrivateKey(cfg.privateKeyPem);
  const sigBuf = crypto.sign(null, Buffer.from(String(payloadString), 'utf8'), privKey);
  return {
    keyId: cfg.activeKeyId,
    signature: sigBuf.toString('base64')
  };
}

export function verifySignatureEd25519({ payloadString, keyId, signature, publicKeys }) {
  if (!keyId || !signature) {
    return { status: 'unknown', reason: 'NO_SIGNATURE_PRESENT' };
  }
  const pubPem = publicKeys?.[keyId];
  if (!pubPem) {
    return { status: 'unknown', reason: 'UNKNOWN_KEY_ID' };
  }
  try {
    const pubKey = crypto.createPublicKey(normalizePem(pubPem));
    const ok = crypto.verify(
      null,
      Buffer.from(String(payloadString), 'utf8'),
      pubKey,
      Buffer.from(String(signature), 'base64')
    );
    return ok
      ? { status: 'authentic', reason: null }
      : { status: 'modified', reason: 'SIGNATURE_MISMATCH' };
  } catch {
    return { status: 'modified', reason: 'INVALID_SIGNATURE_FORMAT' };
  }
}

const SUMMARY_SIGNATURE_ROW_LABELS = new Set([
  'Content Digest (SHA-256)',
  'Signature Key ID',
  'Signature (Ed25519)'
]);

function normalizeCellValue(val) {
  if (val === undefined || val === null) return null;
  if (val instanceof Date) return val.toISOString();
  if (typeof val === 'object' && 'formula' in val) {
    return { formula: val.formula, result: val.result ?? null };
  }
  if (typeof val === 'object' && 'richText' in val) {
    return val.richText.map((r) => r.text).join('');
  }
  return val;
}

/**
 * Computes a deterministic SHA-256 digest over all sheets, rows, values, and formulas
 * in an ExcelJS workbook, excluding the appended signature manifest rows on Summary.
 */
export function computeWorkbookContentDigest(workbook) {
  const sheetsSnapshot = workbook.worksheets.map((ws) => {
    const rows = [];
    for (let r = 1; r <= ws.rowCount; r += 1) {
      const row = ws.getRow(r);
      const firstLabel = row.getCell(1)?.value;
      if (ws.name === 'Summary' && SUMMARY_SIGNATURE_ROW_LABELS.has(String(firstLabel || ''))) {
        continue;
      }
      const cells = [];
      let lastNonEmpty = -1;
      const maxCol = Math.max(ws.columnCount || 0, row.cellCount || 0);
      for (let c = 1; c <= maxCol; c += 1) {
        const v = normalizeCellValue(row.getCell(c).value);
        cells.push(v);
        if (v !== null && v !== '') lastNonEmpty = c - 1;
      }
      if (lastNonEmpty >= 0) {
        rows.push([r, ...cells.slice(0, lastNonEmpty + 1)]);
      }
    }
    return { name: ws.name, rows };
  });

  return sha256Hex(canonicalJsonString(sheetsSnapshot));
}

/**
 * Reads standard PKZIP entries completely in memory without touching disk.
 */
export function parseZipEntriesInMemory(zipBuffer) {
  const eocdMagic = Buffer.from([0x50, 0x4b, 0x05, 0x06]);
  let eocdOffset = -1;
  for (let i = Math.max(0, zipBuffer.length - 65557); i <= zipBuffer.length - 22; i += 1) {
    if (zipBuffer.subarray(i, i + 4).equals(eocdMagic)) {
      eocdOffset = i;
    }
  }
  if (eocdOffset === -1) {
    throw new Error('Invalid ZIP archive: End of Central Directory record not found.');
  }

  const totalEntries = zipBuffer.readUInt16LE(eocdOffset + 10);
  const centralOffset = zipBuffer.readUInt32LE(eocdOffset + 16);
  const entries = new Map();
  let ptr = centralOffset;

  for (let idx = 0; idx < totalEntries; idx += 1) {
    if (zipBuffer.readUInt32LE(ptr) !== 0x02014b50) {
      throw new Error('Invalid ZIP archive: corrupt central directory entry.');
    }
    const compressionMethod = zipBuffer.readUInt16LE(ptr + 10);
    const compressedSize = zipBuffer.readUInt32LE(ptr + 20);
    const nameLen = zipBuffer.readUInt16LE(ptr + 28);
    const extraLen = zipBuffer.readUInt16LE(ptr + 30);
    const commentLen = zipBuffer.readUInt16LE(ptr + 32);
    const localHeaderOffset = zipBuffer.readUInt32LE(ptr + 42);
    const fileName = zipBuffer.subarray(ptr + 46, ptr + 46 + nameLen).toString('utf8');
    ptr += 46 + nameLen + extraLen + commentLen;

    if (zipBuffer.readUInt32LE(localHeaderOffset) !== 0x04034b50) {
      throw new Error(`Invalid ZIP archive: corrupt local header for ${fileName}.`);
    }
    const localNameLen = zipBuffer.readUInt16LE(localHeaderOffset + 26);
    const localExtraLen = zipBuffer.readUInt16LE(localHeaderOffset + 28);
    const dataStart = localHeaderOffset + 30 + localNameLen + localExtraLen;
    const compressedSlice = zipBuffer.subarray(dataStart, dataStart + compressedSize);

    const content =
      compressionMethod === 0
        ? Buffer.from(compressedSlice)
        : compressionMethod === 8
          ? zlib.inflateRawSync(compressedSlice)
          : (() => {
              throw new Error(`Unsupported ZIP compression method ${compressionMethod}.`);
            })();

    entries.set(fileName, content);
  }

  return entries;
}

function readSummaryMetaMap(summaryWs) {
  const map = new Map();
  for (let r = 1; r <= summaryWs.rowCount; r += 1) {
    const k = summaryWs.getRow(r).getCell(1).value;
    const v = summaryWs.getRow(r).getCell(2).value;
    if (typeof k === 'string' && k.trim()) {
      map.set(k.trim(), v);
    }
  }
  return map;
}

export async function verifyXlsxBuffer(xlsxBuffer, signingOptions = {}) {
  const cfg = resolveSigningConfig(signingOptions);
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(xlsxBuffer);

  const summaryWs = workbook.getWorksheet('Summary');
  if (!summaryWs) {
    return {
      status: 'unknown',
      fileType: 'xlsx',
      reason: 'MISSING_SUMMARY_SHEET',
      message: 'Workbook does not contain a GSTFlow Summary sheet.'
    };
  }

  const meta = readSummaryMetaMap(summaryWs);
  const embeddedChecksum = meta.get('Checksum (SHA-256)') || null;
  const embeddedDigest = meta.get('Content Digest (SHA-256)') || null;
  const keyId = meta.get('Signature Key ID') || null;
  const signature = meta.get('Signature (Ed25519)') || null;

  const recomputedDigest = computeWorkbookContentDigest(workbook);

  const sigCheck = verifySignatureEd25519({
    payloadString: `${embeddedChecksum || recomputedDigest}|${recomputedDigest}`,
    keyId,
    signature,
    publicKeys: cfg.publicKeys
  });

  const metadataSummary = {
    business: meta.get('Business') || null,
    gstin: meta.get('GSTIN') || null,
    period: meta.get('Period') || null,
    runId: meta.get('Run ID') || null,
    rulesVersion: meta.get('Rules Version') || null
  };

  if (sigCheck.status === 'unknown') {
    return {
      status: 'unknown',
      fileType: 'xlsx',
      reason: sigCheck.reason,
      keyId,
      embeddedChecksum,
      embeddedDigest,
      recomputedDigest,
      metadata: metadataSummary
    };
  }

  if (embeddedDigest !== recomputedDigest) {
    return {
      status: 'modified',
      fileType: 'xlsx',
      reason: 'WORKBOOK_CONTENT_MISMATCH',
      keyId,
      embeddedChecksum,
      embeddedDigest,
      recomputedDigest,
      metadata: metadataSummary
    };
  }

  return {
    status: sigCheck.status,
    fileType: 'xlsx',
    reason: sigCheck.reason,
    keyId,
    embeddedChecksum,
    embeddedDigest,
    recomputedDigest,
    metadata: metadataSummary
  };
}

export async function verifyCaPackZipBuffer(zipBuffer, signingOptions = {}) {
  const cfg = resolveSigningConfig(signingOptions);
  const entries = parseZipEntriesInMemory(zipBuffer);
  const summaryRaw = entries.get('summary.json');
  if (!summaryRaw) {
    return {
      status: 'unknown',
      fileType: 'ca_pack_zip',
      reason: 'MISSING_SUMMARY_JSON',
      message: 'ZIP archive does not contain GSTFlow summary.json.'
    };
  }

  let summaryJson;
  try {
    summaryJson = JSON.parse(summaryRaw.toString('utf8'));
  } catch {
    return {
      status: 'modified',
      fileType: 'ca_pack_zip',
      reason: 'CORRUPT_SUMMARY_JSON'
    };
  }

  const em = summaryJson.exportMetadata || {};
  const embeddedChecksum = em.checksum || null;
  const embeddedDigest = em.contentDigest || null;
  const keyId = em.keyId || null;
  const signature = em.signature || null;
  const expectedFileHashes = em.fileHashes || null;

  if (!keyId || !signature || !embeddedDigest || !expectedFileHashes) {
    return {
      status: 'unknown',
      fileType: 'ca_pack_zip',
      reason: !keyId || !signature ? 'NO_SIGNATURE_PRESENT' : 'MISSING_MANIFEST_DIGEST',
      keyId,
      embeddedChecksum
    };
  }

  const actualFileHashes = {};
  for (const name of Object.keys(expectedFileHashes).sort()) {
    const fileBuf = entries.get(name);
    if (!fileBuf) {
      return {
        status: 'modified',
        fileType: 'ca_pack_zip',
        reason: 'MISSING_PACK_FILE',
        keyId,
        embeddedChecksum,
        embeddedDigest
      };
    }
    actualFileHashes[name] = sha256Hex(fileBuf);
  }

  const recomputedDigest = sha256Hex(
    canonicalJsonString({ checksum: embeddedChecksum, fileHashes: actualFileHashes })
  );

  const sigCheck = verifySignatureEd25519({
    payloadString: `${embeddedChecksum}|${recomputedDigest}`,
    keyId,
    signature,
    publicKeys: cfg.publicKeys
  });

  const metadataSummary = {
    business: summaryJson.business?.legalName || null,
    gstin: summaryJson.business?.gstin || null,
    period: summaryJson.run?.period || null,
    runId: summaryJson.run?.id || null,
    rulesVersion: summaryJson.run?.rulesVersion || null
  };

  if (sigCheck.status === 'unknown') {
    return {
      status: 'unknown',
      fileType: 'ca_pack_zip',
      reason: sigCheck.reason,
      keyId,
      embeddedChecksum,
      embeddedDigest,
      recomputedDigest,
      metadata: metadataSummary
    };
  }

  if (recomputedDigest !== embeddedDigest) {
    return {
      status: 'modified',
      fileType: 'ca_pack_zip',
      reason: 'PACK_CONTENT_MISMATCH',
      keyId,
      embeddedChecksum,
      embeddedDigest,
      recomputedDigest,
      metadata: metadataSummary
    };
  }

  // Also verify embedded .xlsx inside the CA pack
  const xlsxEntryName = Object.keys(expectedFileHashes).find((n) => n.endsWith('.xlsx'));
  if (xlsxEntryName) {
    const innerResult = await verifyXlsxBuffer(entries.get(xlsxEntryName), signingOptions);
    if (innerResult.status !== 'authentic') {
      return {
        status: innerResult.status === 'unknown' ? 'modified' : innerResult.status,
        fileType: 'ca_pack_zip',
        reason: `INNER_XLSX_${innerResult.reason || 'MISMATCH'}`,
        keyId,
        embeddedChecksum,
        embeddedDigest,
        recomputedDigest,
        metadata: metadataSummary
      };
    }
  }

  return {
    status: sigCheck.status,
    fileType: 'ca_pack_zip',
    reason: sigCheck.reason,
    keyId,
    embeddedChecksum,
    embeddedDigest,
    recomputedDigest,
    metadata: metadataSummary
  };
}

/**
 * Inspects magic bytes of an uploaded buffer (.zip PK header vs XLSX PK ZIP container)
 * and verifies checksum + Ed25519 signature completely in memory.
 */
export async function verifyUploadedExportBuffer(buffer, signingOptions = {}) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 4) {
    return {
      status: 'unknown',
      fileType: 'unsupported',
      reason: 'INVALID_OR_EMPTY_FILE'
    };
  }

  const isZipMagic =
    buffer[0] === 0x50 && buffer[1] === 0x4b && buffer[2] === 0x03 && buffer[3] === 0x04;
  if (!isZipMagic) {
    return {
      status: 'unknown',
      fileType: 'unsupported',
      reason: 'UNSUPPORTED_FILE_FORMAT'
    };
  }

  let entries;
  try {
    entries = parseZipEntriesInMemory(buffer);
  } catch {
    return {
      status: 'unknown',
      fileType: 'unsupported',
      reason: 'CORRUPT_ARCHIVE'
    };
  }

  if (entries.has('summary.json')) {
    return verifyCaPackZipBuffer(buffer, signingOptions);
  }
  if (entries.has('[Content_Types].xml') && entries.has('xl/workbook.xml')) {
    return verifyXlsxBuffer(buffer, signingOptions);
  }

  return {
    status: 'unknown',
    fileType: 'unsupported',
    reason: 'UNRECOGNIZED_EXPORT_STRUCTURE'
  };
}
