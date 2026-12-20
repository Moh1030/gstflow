import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { exportBatchToBuffer, loadCaChecklistAssumptions } from '../export/index.js';
import { computeDeterministicBatchChecksum } from '../rules/rulesVersioningService.js';
import {
  canonicalJsonString,
  sha256Hex,
  signDigestEd25519
} from '../export/signingService.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CHECKLIST_PATH = path.resolve(__dirname, '../../../../docs/ca-review-checklist.md');

// Precompute CRC32 table for standard PKZIP archives
const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i += 1) {
    let c = i;
    for (let k = 0; k < 8; k += 1) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    c = CRC32_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

/**
 * Pure Node.js standard ZIP archive builder (DEFLATE, PKZIP 2.0 compatible).
 */
export function buildZipBuffer(entries) {
  const localChunks = [];
  const centralChunks = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name, 'utf8');
    const rawBuf = Buffer.isBuffer(entry.content)
      ? entry.content
      : Buffer.from(String(entry.content), 'utf8');
    const compressedBuf = zlib.deflateRawSync(rawBuf);
    const crc = crc32(rawBuf);

    // Local file header (30 bytes + filename)
    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(20, 4); // version needed: 2.0
    localHeader.writeUInt16LE(0x0800, 6); // UTF-8 filename flag
    localHeader.writeUInt16LE(8, 8); // compression method: 8 (deflate)
    localHeader.writeUInt16LE(0, 10); // mod time
    localHeader.writeUInt16LE(0x5421, 12); // mod date
    localHeader.writeUInt32LE(crc, 14);
    localHeader.writeUInt32LE(compressedBuf.length, 18);
    localHeader.writeUInt32LE(rawBuf.length, 22);
    localHeader.writeUInt16LE(nameBuf.length, 26);
    localHeader.writeUInt16LE(0, 28);

    localChunks.push(localHeader, nameBuf, compressedBuf);

    // Central directory header (46 bytes + filename)
    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(0x02014b50, 0);
    centralHeader.writeUInt16LE(20, 4);
    centralHeader.writeUInt16LE(20, 6);
    centralHeader.writeUInt16LE(0x0800, 8);
    centralHeader.writeUInt16LE(8, 10);
    centralHeader.writeUInt16LE(0, 12);
    centralHeader.writeUInt16LE(0x5421, 14);
    centralHeader.writeUInt32LE(crc, 16);
    centralHeader.writeUInt32LE(compressedBuf.length, 20);
    centralHeader.writeUInt32LE(rawBuf.length, 24);
    centralHeader.writeUInt16LE(nameBuf.length, 28);
    centralHeader.writeUInt16LE(0, 30);
    centralHeader.writeUInt16LE(0, 32);
    centralHeader.writeUInt16LE(0, 34);
    centralHeader.writeUInt16LE(0, 36);
    centralHeader.writeUInt32LE(0, 38);
    centralHeader.writeUInt32LE(offset, 42);

    centralChunks.push(centralHeader, nameBuf);
    offset += localHeader.length + nameBuf.length + compressedBuf.length;
  }

  const centralDirSize = centralChunks.reduce((acc, b) => acc + b.length, 0);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralDirSize, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localChunks, ...centralChunks, eocd]);
}

/**
 * Masks personal customer details (B2C / unregistered buyer names and any contact keys)
 * while retaining B2B GSTIN & registered entity details for GST reconciliation.
 */
export function maskTransactionBuyerPii(tx) {
  if (!tx) return tx;
  const hasB2bGstin = Boolean(tx.buyerGstin && String(tx.buyerGstin).trim() !== '');
  const clone = { ...tx };

  // Strip optional contact/address PII if present
  delete clone.buyerEmail;
  delete clone.buyerPhone;
  delete clone.shippingAddress;

  if (!hasB2bGstin && clone.buyerName) {
    clone.buyerName = 'Personal details masked';
  }
  if (clone.sourceSnapshot && typeof clone.sourceSnapshot === 'object') {
    clone.sourceSnapshot = {
      ...clone.sourceSnapshot,
      ...(!hasB2bGstin && clone.sourceSnapshot.buyerName
        ? { buyerName: 'Personal details masked' }
        : {})
    };
  }
  return clone;
}

export async function generateCaPackArchive({
  business,
  gstin,
  run,
  upload,
  transactions,
  rulesVersionRecord,
  exportedBy,
  maskBuyerPii = false,
  signingOptions = {}
}) {
  const effectiveTxs = maskBuyerPii
    ? transactions.map(maskTransactionBuyerPii)
    : transactions;

  const batchResult = {
    ok: true,
    transactions: effectiveTxs,
    summaries: run.summaries_json
  };

  // Checksum always binds to the underlying canonical run figures for audit integrity
  const checksum = computeDeterministicBatchChecksum({
    businessId: business.id,
    gstin,
    period: run.period,
    runId: run.id,
    engineVersion: run.engine_version,
    rulesVersion: run.rules_version,
    transactions,
    summaries: run.summaries_json
  });

  const exportedAt = new Date().toISOString();
  const exportMetadata = {
    businessName: business.legal_name,
    gstin,
    period: run.period,
    runId: run.id,
    engineVersion: run.engine_version,
    rulesVersion: run.rules_version,
    exportedAt,
    exportedBy,
    checksum
  };

  const xlsxName = `gstflow-${run.period}-v${run.upload_version || 1}.xlsx`;
  const xlsxBuffer = await exportBatchToBuffer(batchResult, {
    period: run.period,
    reportMeta: {
      reportDisplayName: upload?.file_name || 'Persisted GST Batch'
    },
    exportMetadata,
    signingOptions
  });

  const assumptionsList = loadCaChecklistAssumptions();
  let checklistMd = '';
  try {
    checklistMd = fs.readFileSync(CHECKLIST_PATH, 'utf8');
  } catch {
    checklistMd = assumptionsList.map((a, idx) => `## ${idx + 1}. ${a.topic}\n${a.question}`).join('\n\n');
  }

  const rulesPayload = rulesVersionRecord || {
    version_id: run.rules_version,
    note: 'Pinned rule snapshot used to process this run.'
  };
  const rulesText = JSON.stringify(rulesPayload, null, 2);

  const prelimManifestText = [
    'GSTFlow CA Review Pack',
    '======================',
    'Notice: Prepared data, not a GST return. Verify with your CA before filing.',
    '',
    `Business:        ${business.legal_name} (${gstin})`,
    `Period:          ${run.period} (Upload v${run.upload_version || 1})`,
    `Run ID:          ${run.id}`,
    `Approval Status: ${run.approval_status}`,
    `Engine Version:  ${run.engine_version}`,
    `Rules Version:   ${run.rules_version}`,
    `Checksum:        ${checksum}`,
    `Buyer PII Masked:${maskBuyerPii ? ' Yes (B2C personal names redacted)' : ' No (Direct member export)'}`,
    `Generated At:    ${exportedAt}`,
    '',
    'Files included:',
    `1. ${xlsxName} — Multi-sheet GST preparation Excel workbook`,
    '2. summary.json — Machine-readable summary, totals, and reconciliation breakdown',
    '3. assumptions-checklist.md — Full CA verification checklist',
    '4. rules-version.json — Pinned GST rate/threshold rule snapshot for this run'
  ].join('\n');

  const fileHashes = {
    [xlsxName]: sha256Hex(xlsxBuffer),
    'assumptions-checklist.md': sha256Hex(Buffer.from(checklistMd, 'utf8')),
    'rules-version.json': sha256Hex(Buffer.from(rulesText, 'utf8')),
    'README-CA-PACK.txt': sha256Hex(Buffer.from(prelimManifestText, 'utf8'))
  };
  const contentDigest = sha256Hex(canonicalJsonString({ checksum, fileHashes }));
  const packSignature = signDigestEd25519(`${checksum}|${contentDigest}`, signingOptions);

  const summaryPayload = {
    notice: 'Prepared data, not a GST return. Verify with your CA before filing.',
    business: {
      id: business.id,
      legalName: business.legal_name,
      gstin
    },
    run: {
      id: run.id,
      period: run.period,
      uploadVersion: run.upload_version || 1,
      approvalStatus: run.approval_status,
      reviewedAt: run.reviewed_at || null,
      engineVersion: run.engine_version,
      rulesVersion: run.rules_version,
      mappingTemplateVersion: run.mapping_template_version || 1,
      buyerPiiMasked: Boolean(maskBuyerPii)
    },
    exportMetadata: {
      exportedAt,
      exportedBy,
      checksum,
      contentDigest,
      keyId: packSignature.keyId,
      signature: packSignature.signature,
      fileHashes
    },
    counts: run.counts_json,
    summaries: run.summaries_json
  };

  const zipBuffer = buildZipBuffer([
    { name: xlsxName, content: xlsxBuffer },
    { name: 'summary.json', content: JSON.stringify(summaryPayload, null, 2) },
    { name: 'assumptions-checklist.md', content: checklistMd },
    { name: 'rules-version.json', content: rulesText },
    { name: 'README-CA-PACK.txt', content: prelimManifestText }
  ]);

  return {
    zipBuffer,
    checksum,
    contentDigest,
    keyId: packSignature.keyId,
    signature: packSignature.signature,
    exportedAt,
    fileNames: [xlsxName, 'summary.json', 'assumptions-checklist.md', 'rules-version.json', 'README-CA-PACK.txt']
  };
}
