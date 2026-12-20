import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import crypto from 'node:crypto';
import ExcelJS from 'exceljs';
import { processBatch, computeGstinCheckDigit } from '@gstflow/gst-engine';
import { exportBatchToBuffer } from '../../services/export/index.js';
import { generateCaPackArchive, buildZipBuffer } from '../../services/share/caPackService.js';
import {
  verifyUploadedExportBuffer,
  parseZipEntriesInMemory
} from '../../services/export/signingService.js';
import { createApp } from '../../app.js';
import { createInMemoryRlsStore } from '../../db/inMemoryRlsStore.js';

function makeSampleGstin(stateCode, pan, entity = '1') {
  const prefix14 = `${stateCode}${pan}${entity}Z`;
  return `${prefix14}${computeGstinCheckDigit(prefix14)}`;
}

const SAMPLE_SELLER = makeSampleGstin('19', 'AABCS1429B', '1');

function makeKeyPair() {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  return {
    privateKeyPem: privateKey.export({ type: 'pkcs8', format: 'pem' }),
    publicKeyPem: publicKey.export({ type: 'spki', format: 'pem' })
  };
}

const SAMPLE_BATCH = processBatch([
  {
    rowIndex: 1,
    sellerGstin: SAMPLE_SELLER,
    invoiceNumber: 'SAMPLE-SIGN-01',
    invoiceDate: '2026-11-10',
    transactionType: 'Shipment',
    hsnCode: '85183000',
    sku: 'SKU-1',
    shipFromStateCode: '19',
    placeOfSupplyCode: '29',
    taxableValue: 1000,
    gstRate: 18,
    reportedTax: { igst: 180, cgst: 0, sgst: 0, total: 180 },
    buyerGstin: '',
    buyerName: 'SAMPLE Buyer A'
  }
]);

describe('Task A3: Ed25519 signed exports, key rotation & POST /api/verify-file', () => {
  const keyV1 = makeKeyPair();
  const keyV2 = makeKeyPair();
  const prevKeyId = process.env.EXPORT_SIGNING_KEY_ID;
  const prevPriv = process.env.EXPORT_SIGNING_PRIVATE_KEY;
  const prevPubs = process.env.EXPORT_SIGNING_PUBLIC_KEYS;

  let server;
  let baseUrl;

  beforeAll(async () => {
    process.env.EXPORT_SIGNING_KEY_ID = 'gstflow-k2';
    process.env.EXPORT_SIGNING_PRIVATE_KEY = keyV2.privateKeyPem.replace(/\n/g, '\\n');
    process.env.EXPORT_SIGNING_PUBLIC_KEYS = JSON.stringify({
      'gstflow-k1': keyV1.publicKeyPem,
      'gstflow-k2': keyV2.publicKeyPem
    });

    const app = createApp({
      store: createInMemoryRlsStore(),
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
    if (prevKeyId === undefined) delete process.env.EXPORT_SIGNING_KEY_ID;
    else process.env.EXPORT_SIGNING_KEY_ID = prevKeyId;
    if (prevPriv === undefined) delete process.env.EXPORT_SIGNING_PRIVATE_KEY;
    else process.env.EXPORT_SIGNING_PRIVATE_KEY = prevPriv;
    if (prevPubs === undefined) delete process.env.EXPORT_SIGNING_PUBLIC_KEYS;
    else process.env.EXPORT_SIGNING_PUBLIC_KEYS = prevPubs;
    await new Promise((resolve) => server.close(resolve));
  });

  it('embeds Ed25519 signature & keyId in Summary sheet, verifies authentic XLSX, detects tampered cell as modified, and supports key rotation', async () => {
    // Signed with active key k2
    const bufK2 = await exportBatchToBuffer(SAMPLE_BATCH, {
      period: '2026-11',
      exportMetadata: {
        businessName: 'SAMPLE Signed Seller',
        gstin: SAMPLE_SELLER,
        period: '2026-11',
        runId: '11111111-1111-4111-8111-111111111111',
        checksum: 'a'.repeat(64)
      }
    });

    const wbCheck = new ExcelJS.Workbook();
    await wbCheck.xlsx.load(bufK2);
    const summaryWs = wbCheck.getWorksheet('Summary');
    expect(summaryWs.getRow(47).getCell(1).value).toBe('Content Digest (SHA-256)');
    expect(summaryWs.getRow(48).getCell(2).value).toBe('gstflow-k2');
    expect(summaryWs.getRow(49).getCell(2).value).toBeTruthy();

    // Upload to POST /api/verify-file -> authentic
    const formOk = new FormData();
    formOk.append(
      'file',
      new Blob([bufK2], {
        type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
      }),
      'gstflow-export.xlsx'
    );
    const verifyOk = await fetch(`${baseUrl}/api/verify-file`, {
      method: 'POST',
      body: formOk
    });
    expect(verifyOk.status).toBe(200);
    const jsonOk = await verifyOk.json();
    expect(jsonOk.status).toBe('authentic');
    expect(jsonOk.fileType).toBe('xlsx');
    expect(jsonOk.keyId).toBe('gstflow-k2');

    // Old export signed with rotated key k1 still verifies authentic via EXPORT_SIGNING_PUBLIC_KEYS
    const bufK1 = await exportBatchToBuffer(SAMPLE_BATCH, {
      period: '2026-11',
      exportMetadata: { checksum: 'b'.repeat(64) },
      signingOptions: {
        keyId: 'gstflow-k1',
        privateKeyPem: keyV1.privateKeyPem
      }
    });
    const formK1 = new FormData();
    formK1.append('file', new Blob([bufK1]), 'gstflow-k1.xlsx');
    const verifyK1 = await fetch(`${baseUrl}/api/verify-file`, { method: 'POST', body: formK1 });
    expect((await verifyK1.json()).status).toBe('authentic');

    // Modify one cell in Transactions -> verify-file returns modified!
    const tamperedWb = new ExcelJS.Workbook();
    await tamperedWb.xlsx.load(bufK2);
    const txWs = tamperedWb.getWorksheet('Transactions');
    txWs.getRow(2).getCell(17).value = 999999; // alter taxable value
    const tamperedBuf = Buffer.from(await tamperedWb.xlsx.writeBuffer());

    const formMod = new FormData();
    formMod.append('file', new Blob([tamperedBuf]), 'tampered.xlsx');
    const verifyMod = await fetch(`${baseUrl}/api/verify-file`, { method: 'POST', body: formMod });
    const jsonMod = await verifyMod.json();
    expect(jsonMod.status).toBe('modified');
    expect(jsonMod.reason).toBe('WORKBOOK_CONTENT_MISMATCH');

    // Unsigned XLSX -> unknown
    const unsignedBuf = await exportBatchToBuffer(SAMPLE_BATCH, {
      period: '2026-11',
      signing: false
    });
    const formUnknown = new FormData();
    formUnknown.append('file', new Blob([unsignedBuf]), 'unsigned.xlsx');
    const verifyUnknown = await fetch(`${baseUrl}/api/verify-file`, {
      method: 'POST',
      body: formUnknown
    });
    expect((await verifyUnknown.json()).status).toBe('unknown');

    // Unrecognized keyId -> unknown
    const retiredUnknown = makeKeyPair();
    const unknownKeyBuf = await exportBatchToBuffer(SAMPLE_BATCH, {
      period: '2026-11',
      signingOptions: {
        keyId: 'gstflow-retired-k0',
        privateKeyPem: retiredUnknown.privateKeyPem
      }
    });
    const checkUnknownKey = await verifyUploadedExportBuffer(unknownKeyBuf);
    expect(checkUnknownKey.status).toBe('unknown');
    expect(checkUnknownKey.reason).toBe('UNKNOWN_KEY_ID');
  }, 15000);

  it('signs CA Pack summary.json with Ed25519, verifies ZIP via /api/verify-file, and detects ZIP tampering', async () => {
    const pack = await generateCaPackArchive({
      business: { id: 'biz-1', legal_name: 'SAMPLE Pack Traders' },
      gstin: SAMPLE_SELLER,
      run: {
        id: '22222222-2222-4222-8222-222222222222',
        period: '2026-11',
        upload_version: 1,
        approval_status: 'reviewed',
        engine_version: '1.0.0',
        rules_version: 'IN_GST_2017_V1',
        counts_json: {},
        summaries_json: SAMPLE_BATCH.summaries
      },
      upload: { file_name: 'pack.csv' },
      transactions: SAMPLE_BATCH.transactions,
      rulesVersionRecord: { version_id: 'IN_GST_2017_V1' },
      exportedBy: 'owner@sample.test'
    });

    const entries = parseZipEntriesInMemory(pack.zipBuffer);
    const summaryJson = JSON.parse(entries.get('summary.json').toString('utf8'));
    expect(summaryJson.exportMetadata.keyId).toBe('gstflow-k2');
    expect(summaryJson.exportMetadata.signature).toBeTruthy();

    const formPack = new FormData();
    formPack.append('file', new Blob([pack.zipBuffer]), 'ca-pack.zip');
    const resPack = await fetch(`${baseUrl}/api/verify-file`, { method: 'POST', body: formPack });
    const jsonPack = await resPack.json();
    expect(jsonPack.status).toBe('authentic');
    expect(jsonPack.fileType).toBe('ca_pack_zip');

    // Tamper with rules-version.json inside the ZIP
    const rebuiltEntries = Array.from(entries.entries()).map(([name, content]) =>
      name === 'rules-version.json'
        ? { name, content: Buffer.from('{"tampered":true}', 'utf8') }
        : { name, content }
    );
    const tamperedZip = buildZipBuffer(rebuiltEntries);
    const formBadZip = new FormData();
    formBadZip.append('file', new Blob([tamperedZip]), 'bad-pack.zip');
    const resBadZip = await fetch(`${baseUrl}/api/verify-file`, { method: 'POST', body: formBadZip });
    const jsonBadZip = await resBadZip.json();
    expect(jsonBadZip.status).toBe('modified');
    expect(jsonBadZip.reason).toBe('PACK_CONTENT_MISMATCH');
  });
});
