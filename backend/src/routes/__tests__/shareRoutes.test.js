import zlib from 'node:zlib';
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import ExcelJS from 'exceljs';
import { computeGstinCheckDigit } from '@gstflow/gst-engine';
import { createApp } from '../../app.js';
import { createInMemoryRlsStore } from '../../db/inMemoryRlsStore.js';
import { hashShareToken } from '../../services/share/shareLinkService.js';

function makeSampleGstin(stateCode, pan, entity = '1') {
  const prefix14 = `${stateCode}${pan}${entity}Z`;
  return `${prefix14}${computeGstinCheckDigit(prefix14)}`;
}

const SAMPLE_SELLER_WB = makeSampleGstin('19', 'AABCS1429B', '1');
const SAMPLE_BUYER_KA = makeSampleGstin('29', 'AAACP1234C', '1');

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

// Run 1: B2C personal buyer (must mask on share link) + B2B corporate buyer + 1 WARNING row
const RUN1_CSV = [
  CSV_HEADER,
  `${SAMPLE_SELLER_WB},SAMPLE-B2C-01,2026-11-05,Shipment,85183000,SKU-1,WEST BENGAL,KARNATAKA,1000.00,0,0,18,0,0,180.00,180.00,,SAMPLE Person Name`,
  `${SAMPLE_SELLER_WB},SAMPLE-B2B-02,2026-11-06,Shipment,85183000,SKU-2,WEST BENGAL,KARNATAKA,5000.00,0,0,18,0,0,900.00,900.00,${SAMPLE_BUYER_KA},SAMPLE Acme Pvt Ltd`,
  `${SAMPLE_SELLER_WB},SAMPLE-WARN-03,2026-11-07,Shipment,85183000,SKU-3,WEST BENGAL,WEST BENGAL,1000.00,9,9,0,91.00,91.00,0,182.00,,SAMPLE Another Person`
].join('\n');

// Run 2 (separate month - must never leak via Run 1 share link)
const RUN2_CSV = [
  CSV_HEADER,
  `${SAMPLE_SELLER_WB},SAMPLE-DEC-SECRET-99,2026-12-03,Shipment,85183000,SKU-9,WEST BENGAL,WEST BENGAL,9999.00,9,9,0,899.91,899.91,0,1799.82,,SAMPLE Dec Secret`
].join('\n');

// Minimal ZIP parser for inspecting our standard DEFLATE entries
function readZipEntries(zipBuffer) {
  const entries = new Map();
  let pos = 0;
  while (pos + 30 <= zipBuffer.length && zipBuffer.readUInt32LE(pos) === 0x04034b50) {
    const method = zipBuffer.readUInt16LE(pos + 8);
    const compSize = zipBuffer.readUInt32LE(pos + 18);
    const nameLen = zipBuffer.readUInt16LE(pos + 26);
    const extraLen = zipBuffer.readUInt16LE(pos + 28);
    const name = zipBuffer.toString('utf8', pos + 30, pos + 30 + nameLen);
    const dataStart = pos + 30 + nameLen + extraLen;
    const compData = zipBuffer.subarray(dataStart, dataStart + compSize);
    const content = method === 8 ? zlib.inflateRawSync(compData) : Buffer.from(compData);
    entries.set(name, content);
    pos = dataStart + compSize;
  }
  return entries;
}

const USERS = {
  'token-owner': { id: '11111111-1111-4111-8111-111111111111', email: 'owner@sample.test' },
  'token-staff': { id: '33333333-3333-4333-8333-333333333333', email: 'staff@sample.test' },
  'token-ca': { id: '44444444-4444-4444-8444-444444444444', email: 'ca.advisor@sample.test' }
};

describe('Stage 7: CA read-only invite, hashed share links, masking, revocation & CA pack', () => {
  let server;
  let baseUrl;
  let store;
  let businessId;
  let run1Id;
  let run2Id;
  let warnTxId;

  beforeAll(async () => {
    store = createInMemoryRlsStore();
    const app = createApp({
      store,
      verifyToken: async (token) => USERS[token] || null,
      rateLimit: { apiLimit: 500, writeLimit: 300 }
    });
    await new Promise((resolve) => {
      server = app.listen(0, () => {
        baseUrl = `http://127.0.0.1:${server.address().port}`;
        resolve();
      });
    });

    const bizRes = await fetch(`${baseUrl}/api/businesses`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer token-owner' },
      body: JSON.stringify({
        legalName: 'SAMPLE Stage 7 Advisory LLP',
        gstins: [{ gstin: SAMPLE_SELLER_WB, isPrimary: true }]
      })
    });
    businessId = (await bizRes.json()).business.id;

    await store.inviteMember({ user: USERS['token-owner'] }, businessId, {
      email: USERS['token-staff'].email,
      role: 'staff',
      userId: USERS['token-staff'].id
    });

    // Upload Run 1 (pending_review due to 1 WARNING) and Run 2 (unapproved December run)
    const up1 = await fetch(`${baseUrl}/api/businesses/${businessId}/uploads`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer token-owner' },
      body: JSON.stringify({ csvText: RUN1_CSV, fileName: 'nov.csv', period: '2026-11' })
    });
    run1Id = (await up1.json()).results[0].run.id;

    const up2 = await fetch(`${baseUrl}/api/businesses/${businessId}/uploads`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer token-owner' },
      body: JSON.stringify({ csvText: RUN2_CSV, fileName: 'dec.csv', period: '2026-12' })
    });
    run2Id = (await up2.json()).results[0].run.id;

    const r1Detail = await fetch(`${baseUrl}/api/businesses/${businessId}/runs/${run1Id}`, {
      headers: { Authorization: 'Bearer token-owner' }
    });
    const r1Json = await r1Detail.json();
    warnTxId = r1Json.transactions.find((t) => t.effective_json.invoiceNumber === 'SAMPLE-WARN-03').id;
  });

  afterAll(async () => {
    await new Promise((resolve) => server.close(resolve));
  });

  it('invites ca_readonly by email, accepts invite, enforces read-only & approved-only exports', async () => {
    const inviteRes = await fetch(`${baseUrl}/api/businesses/${businessId}/members`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer token-owner' },
      body: JSON.stringify({ email: 'ca.advisor@sample.test', role: 'ca_readonly' })
    });
    expect(inviteRes.status).toBe(201);
    expect((await inviteRes.json()).member.status).toBe('invited');

    // CA claims invite by email
    const acceptRes = await fetch(`${baseUrl}/api/invites/accept`, {
      method: 'POST',
      headers: { Authorization: 'Bearer token-ca' }
    });
    expect(acceptRes.status).toBe(200);
    expect((await acceptRes.json()).accepted[0].status).toBe('active');

    // CA can read History & Review
    const histRes = await fetch(`${baseUrl}/api/businesses/${businessId}/history`, {
      headers: { Authorization: 'Bearer token-ca' }
    });
    expect(histRes.status).toBe(200);
    const revRes = await fetch(`${baseUrl}/api/businesses/${businessId}/runs/${run1Id}`, {
      headers: { Authorization: 'Bearer token-ca' }
    });
    expect(revRes.status).toBe(200);

    // CA cannot write, edit, approve, or download unapproved exports / CA pack
    const caUnapprovedPack = await fetch(
      `${baseUrl}/api/businesses/${businessId}/runs/${run1Id}/ca-pack`,
      { method: 'POST', headers: { Authorization: 'Bearer token-ca' } }
    );
    expect(caUnapprovedPack.status).toBe(403);

    const caEditAttempt = await fetch(
      `${baseUrl}/api/businesses/${businessId}/runs/${run1Id}/transactions/${warnTxId}/edit`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer token-ca' },
        body: JSON.stringify({ fieldName: 'hsnCode', afterValue: '85183000', reason: 'CA test edit' })
      }
    );
    expect(caEditAttempt.status).toBe(403);

    // Owner cannot create a share link while run is unapproved (409)
    const shareBeforeApprove = await fetch(
      `${baseUrl}/api/businesses/${businessId}/runs/${run1Id}/share-links`,
      { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer token-owner' } }
    );
    expect(shareBeforeApprove.status).toBe(409);

    // Owner approves Run 1
    const approveRes = await fetch(
      `${baseUrl}/api/businesses/${businessId}/runs/${run1Id}/review`,
      { method: 'POST', headers: { Authorization: 'Bearer token-owner' } }
    );
    expect(approveRes.status).toBe(200);

    // CA can now download CA Pack for approved Run 1 (still blocked for unapproved Run 2!)
    const caRun1Pack = await fetch(
      `${baseUrl}/api/businesses/${businessId}/runs/${run1Id}/ca-pack`,
      { method: 'POST', headers: { Authorization: 'Bearer token-ca' } }
    );
    expect(caRun1Pack.status).toBe(200);
    expect(caRun1Pack.headers.get('Content-Type')).toBe('application/zip');
    const caPackExportId = caRun1Pack.headers.get('X-Export-Id');
    const caPackStoragePath = caRun1Pack.headers.get('X-Export-Storage-Path');
    expect(caPackExportId).toBeTruthy();
    expect(caPackStoragePath).toMatch(new RegExp(`^${businessId}/2026-11/ca-packs/${run1Id}-.+\\.zip$`));

    const signedPackRes = await fetch(
      `${baseUrl}/api/businesses/${businessId}/exports/${caPackExportId}/download`,
      { headers: { Authorization: 'Bearer token-ca' } }
    );
    expect(signedPackRes.status).toBe(200);
    const signedPackJson = await signedPackRes.json();
    expect(signedPackJson.bucket).toBe('gstflow-exports');
    expect(signedPackJson.storagePath).toBe(caPackStoragePath);
    expect(signedPackJson.signedUrl).toContain(caPackStoragePath);

    const zipBuf = Buffer.from(await caRun1Pack.arrayBuffer());
    const entries = readZipEntries(zipBuf);
    expect(Array.from(entries.keys())).toEqual(
      expect.arrayContaining([
        'gstflow-2026-11-v1.xlsx',
        'summary.json',
        'assumptions-checklist.md',
        'rules-version.json',
        'README-CA-PACK.txt'
      ])
    );

    const summaryJson = JSON.parse(entries.get('summary.json').toString('utf8'));
    expect(summaryJson.run.id).toBe(run1Id);
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(entries.get('gstflow-2026-11-v1.xlsx'));
    expect(wb.getWorksheet('Summary')).toBeTruthy();

    const caRun2Pack = await fetch(
      `${baseUrl}/api/businesses/${businessId}/runs/${run2Id}/ca-pack`,
      { method: 'POST', headers: { Authorization: 'Bearer token-ca' } }
    );
    expect(caRun2Pack.status).toBe(403);
  });

  it('creates hashed-token single-run share link with PII masking, logs access, and blocks expired/revoked links', async () => {
    // Staff & CA cannot create share links
    const staffShare = await fetch(
      `${baseUrl}/api/businesses/${businessId}/runs/${run1Id}/share-links`,
      { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer token-staff' } }
    );
    expect(staffShare.status).toBe(403);

    const caShare = await fetch(
      `${baseUrl}/api/businesses/${businessId}/runs/${run1Id}/share-links`,
      { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer token-ca' } }
    );
    expect(caShare.status).toBe(403);

    // Owner creates share link for approved Run 1
    const createRes = await fetch(
      `${baseUrl}/api/businesses/${businessId}/runs/${run1Id}/share-links`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer token-owner' },
        body: JSON.stringify({ expiresInHours: 24, maskBuyerPii: true })
      }
    );
    expect(createRes.status).toBe(201);
    const createJson = await createRes.json();
    const rawToken = createJson.token;
    const linkId = createJson.link.id;
    expect(rawToken).toBeTruthy();
    expect(createJson.shareUrl).toBe(`http://localhost:5173/share/${rawToken}`);
    expect(createJson.link.token_hash).toBeUndefined();

    // List endpoint never reveals raw token or token_hash
    const listRes = await fetch(`${baseUrl}/api/businesses/${businessId}/share-links`, {
      headers: { Authorization: 'Bearer token-owner' }
    });
    expect(listRes.status).toBe(200);
    const listJson = await listRes.json();
    expect(listJson.links[0].token_hash).toBeUndefined();
    expect(JSON.stringify(listJson)).not.toContain(rawToken);
    expect(hashShareToken(rawToken)).toMatch(/^[a-f0-9]{64}$/);

    // Public CA snapshot route returns ONLY Run 1 + masks B2C personal details + leaves B2B entity visible
    const snapRes = await fetch(`${baseUrl}/api/share/${rawToken}`);
    expect(snapRes.status).toBe(200);
    const snapJson = await snapRes.json();
    expect(snapJson.run.id).toBe(run1Id);
    expect(snapJson.run.checksum).toMatch(/^[a-f0-9]{64}$/);
    expect(snapJson.shareLink.accessCount).toBe(1);
    expect(JSON.stringify(snapJson)).not.toContain('SAMPLE-DEC-SECRET-99'); // Run 2 never exposed

    const b2cRow = snapJson.transactions.find((t) => t.invoiceNumber === 'SAMPLE-B2C-01');
    expect(b2cRow.buyerName).toBe('Personal details masked');
    expect(JSON.stringify(snapJson)).not.toContain('SAMPLE Person Name');

    const b2bRow = snapJson.transactions.find((t) => t.invoiceNumber === 'SAMPLE-B2B-02');
    expect(b2bRow.buyerGstin).toBe(SAMPLE_BUYER_KA);
    expect(b2bRow.buyerName).toBe('SAMPLE Acme Pvt Ltd');

    // Share link CA pack download works & masks B2C buyer PII inside Excel too
    const packRes = await fetch(`${baseUrl}/api/share/${rawToken}/ca-pack`);
    expect(packRes.status).toBe(200);
    const packEntries = readZipEntries(Buffer.from(await packRes.arrayBuffer()));
    const sharedWb = new ExcelJS.Workbook();
    await sharedWb.xlsx.load(packEntries.get('gstflow-2026-11-v1.xlsx'));
    const b2bWs = sharedWb.getWorksheet('B2B');
    const b2csWs = sharedWb.getWorksheet('B2CS');
    expect(JSON.stringify(b2bWs.getSheetValues())).toContain('SAMPLE Acme Pvt Ltd');
    expect(JSON.stringify(b2csWs.getSheetValues())).not.toContain('SAMPLE Person Name');
    expect(packEntries.get('summary.json').toString('utf8')).toContain('"buyerPiiMasked": true');

    // Revoke share link -> immediately returns 410 SHARE_LINK_REVOKED
    const revokeRes = await fetch(
      `${baseUrl}/api/businesses/${businessId}/share-links/${linkId}/revoke`,
      { method: 'POST', headers: { Authorization: 'Bearer token-owner' } }
    );
    expect(revokeRes.status).toBe(200);
    expect((await revokeRes.json()).link.revoked_at).toBeTruthy();

    const revokedSnap = await fetch(`${baseUrl}/api/share/${rawToken}`);
    expect(revokedSnap.status).toBe(410);
    expect((await revokedSnap.json()).error.code).toBe('SHARE_LINK_REVOKED');

    const revokedPack = await fetch(`${baseUrl}/api/share/${rawToken}/ca-pack`);
    expect(revokedPack.status).toBe(410);

    // Expired link test -> 410 SHARE_LINK_EXPIRED
    const expiredRes = await fetch(
      `${baseUrl}/api/businesses/${businessId}/runs/${run1Id}/share-links`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer token-owner' },
        body: JSON.stringify({ expiresAt: '2020-01-01T00:00:00.000Z', maskBuyerPii: true })
      }
    );
    const expiredToken = (await expiredRes.json()).token;
    const expiredAccess = await fetch(`${baseUrl}/api/share/${expiredToken}`);
    expect(expiredAccess.status).toBe(410);
    expect((await expiredAccess.json()).error.code).toBe('SHARE_LINK_EXPIRED');

    // Bogus token -> 404
    const bogusAccess = await fetch(`${baseUrl}/api/share/bogus-token-not-real`);
    expect(bogusAccess.status).toBe(404);

    // Audit log recorded CA pack, invite acceptance, share link creation, access & revocation
    const auditRes = await fetch(`${baseUrl}/api/businesses/${businessId}/audit-log`, {
      headers: { Authorization: 'Bearer token-owner' }
    });
    const auditActions = (await auditRes.json()).entries.map((e) => e.action);
    expect(auditActions).toContain('member.accepted');
    expect(auditActions).toContain('ca_pack.exported');
    expect(auditActions).toContain('share_link.created');
    expect(auditActions).toContain('share_link.accessed');
    expect(auditActions).toContain('share_link.revoked');
  });
});
