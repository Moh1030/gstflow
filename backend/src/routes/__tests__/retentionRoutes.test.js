import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { computeGstinCheckDigit } from '@gstflow/gst-engine';
import { createApp } from '../../app.js';
import { createInMemoryRlsStore } from '../../db/inMemoryRlsStore.js';
import { runScheduledRetentionSweep } from '../../services/retention/retentionService.js';

function makeSampleGstin(stateCode, pan, entity = '1') {
  const prefix14 = `${stateCode}${pan}${entity}Z`;
  return `${prefix14}${computeGstinCheckDigit(prefix14)}`;
}

const SAMPLE_SELLER_WB = makeSampleGstin('19', 'AABCS1429B', '1');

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

const NOV_CSV = [
  CSV_HEADER,
  `${SAMPLE_SELLER_WB},SAMPLE-NOV-01,2026-11-05,Shipment,85183000,SKU-1,WEST BENGAL,KARNATAKA,1000.00,0,0,18,0,0,180.00,180.00,,SAMPLE Hidden Customer`
].join('\n');

const DEC_CSV = [
  CSV_HEADER,
  `${SAMPLE_SELLER_WB},SAMPLE-DEC-01,2026-12-05,Shipment,85183000,SKU-2,WEST BENGAL,KARNATAKA,2000.00,0,0,18,0,0,360.00,360.00,,SAMPLE Second Customer`
].join('\n');

const USERS = {
  'token-owner': { id: '11111111-1111-4111-8111-111111111111', email: 'owner@sample.test' },
  'token-staff': { id: '33333333-3333-4333-8333-333333333333', email: 'staff@sample.test' }
};

describe('Stage 8: Data retention policies, scheduled purge, and Delete my data', () => {
  let server;
  let baseUrl;
  let store;
  let businessId;
  let novRunId;
  let decRunId;
  let novStoragePath;
  let novExportId;
  let novExportStoragePath;
  let shareToken;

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
        legalName: 'SAMPLE Stage 8 Retention Biz',
        gstins: [{ gstin: SAMPLE_SELLER_WB, isPrimary: true }]
      })
    });
    businessId = (await bizRes.json()).business.id;

    await store.inviteMember({ user: USERS['token-owner'] }, businessId, {
      email: USERS['token-staff'].email,
      role: 'staff',
      userId: USERS['token-staff'].id
    });

    const upNov = await fetch(`${baseUrl}/api/businesses/${businessId}/uploads`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer token-owner' },
      body: JSON.stringify({ csvText: NOV_CSV, fileName: 'nov-purge.csv', period: '2026-11' })
    });
    const novJson = await upNov.json();
    novRunId = novJson.results[0].run.id;
    novStoragePath = novJson.results[0].upload.storage_path;

    // Approve + export + create share link for Nov run
    await fetch(`${baseUrl}/api/businesses/${businessId}/runs/${novRunId}/review`, {
      method: 'POST',
      headers: { Authorization: 'Bearer token-owner' }
    });
    const novExpRes = await fetch(`${baseUrl}/api/businesses/${businessId}/runs/${novRunId}/export`, {
      method: 'POST',
      headers: { Authorization: 'Bearer token-owner' }
    });
    novExportId = novExpRes.headers.get('X-Export-Id');
    novExportStoragePath = novExpRes.headers.get('X-Export-Storage-Path');
    const shareRes = await fetch(
      `${baseUrl}/api/businesses/${businessId}/runs/${novRunId}/share-links`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer token-owner' },
        body: JSON.stringify({ expiresInHours: 24, maskBuyerPii: true })
      }
    );
    shareToken = (await shareRes.json()).token;

    const upDec = await fetch(`${baseUrl}/api/businesses/${businessId}/uploads`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer token-owner' },
      body: JSON.stringify({ csvText: DEC_CSV, fileName: 'dec-keep.csv', period: '2026-12' })
    });
    decRunId = (await upDec.json()).results[0].run.id;
  });

  afterAll(async () => {
    await new Promise((resolve) => server.close(resolve));
  });

  it('configures 30-day retention (owner-only) and removes expired files, rows, exports & share links via scheduled job', async () => {
    // Staff cannot update retention settings
    const staffPut = await fetch(`${baseUrl}/api/businesses/${businessId}/retention`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer token-staff' },
      body: JSON.stringify({ retentionDays: 30, autoDeleteEnabled: true })
    });
    expect(staffPut.status).toBe(403);

    // Owner enables 30-day automatic deletion
    const ownerPut = await fetch(`${baseUrl}/api/businesses/${businessId}/retention`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer token-owner' },
      body: JSON.stringify({ retentionDays: 30, autoDeleteEnabled: true })
    });
    expect(ownerPut.status).toBe(200);
    const putJson = await ownerPut.json();
    expect(putJson.retention.retention_days).toBe(30);
    expect(putJson.retention.auto_delete_enabled).toBe(true);
    expect(putJson.caveats.length).toBeGreaterThanOrEqual(3);

    // Verify Nov upload AND Nov export file are currently downloadable via signed URLs
    const preDownload = await fetch(
      `${baseUrl}/api/businesses/${businessId}/storage/signed-download`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer token-owner' },
        body: JSON.stringify({ bucket: 'gstflow-uploads', storagePath: novStoragePath, runId: novRunId })
      }
    );
    expect(preDownload.status).toBe(200);

    const preExportDownload = await fetch(
      `${baseUrl}/api/businesses/${businessId}/exports/${novExportId}/download`,
      { headers: { Authorization: 'Bearer token-owner' } }
    );
    expect(preExportDownload.status).toBe(200);
    expect((await preExportDownload.json()).storagePath).toBe(novExportStoragePath);

    // Move only the November upload timestamp > 30 days into the past via future sweep date?
    // Wait: both were created just now, so age only November's run & keep December fresh using scheduled sweep + run-now or future asOf?
    // Test scheduled sweep 40 days in the future removes ALL expired runs cleanly!
    // First test running sweep at NOW preserves both (since neither is > 30 days old):
    const sweepToday = await runScheduledRetentionSweep(store, { asOfDate: new Date() });
    expect(sweepToday.results[0].uploadsDeleted).toBe(0);

    // Now simulate scheduled job running 45 days after upload -> purges expired files/rows/exports/links!
    const futureDate = new Date(Date.now() + 45 * 24 * 60 * 60 * 1000);
    const sweepFuture = await runScheduledRetentionSweep(store, { asOfDate: futureDate });
    expect(sweepFuture.results[0].uploadsDeleted).toBe(2);
    expect(sweepFuture.results[0].runsDeleted).toBe(2);
    expect(sweepFuture.results[0].transactionsDeleted).toBe(2);
    expect(sweepFuture.results[0].exportsDeleted).toBe(1);
    expect(sweepFuture.results[0].shareLinksDeleted).toBe(1);
    expect(sweepFuture.results[0].filesDeleted).toBeGreaterThanOrEqual(2);

    // Exports of deleted runs are no longer reachable!
    const exportsList = await fetch(`${baseUrl}/api/businesses/${businessId}/exports`, {
      headers: { Authorization: 'Bearer token-owner' }
    });
    expect((await exportsList.json()).exports).toHaveLength(0);

    const deletedRunExport = await fetch(
      `${baseUrl}/api/businesses/${businessId}/runs/${novRunId}/export`,
      { method: 'POST', headers: { Authorization: 'Bearer token-owner' } }
    );
    expect(deletedRunExport.status).toBe(404);

    const deletedRunCaPack = await fetch(
      `${baseUrl}/api/businesses/${businessId}/runs/${novRunId}/ca-pack`,
      { method: 'POST', headers: { Authorization: 'Bearer token-owner' } }
    );
    expect(deletedRunCaPack.status).toBe(404);

    const deletedShare = await fetch(`${baseUrl}/api/share/${shareToken}`);
    expect(deletedShare.status).toBe(404);

    const deletedDownload = await fetch(
      `${baseUrl}/api/businesses/${businessId}/storage/signed-download`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer token-owner' },
        body: JSON.stringify({ bucket: 'gstflow-uploads', storagePath: novStoragePath, runId: novRunId })
      }
    );
    expect(deletedDownload.status).toBe(404);

    const deletedExportById = await fetch(
      `${baseUrl}/api/businesses/${businessId}/exports/${novExportId}/download`,
      { headers: { Authorization: 'Bearer token-owner' } }
    );
    expect(deletedExportById.status).toBe(404);

    const deletedExportStorage = await fetch(
      `${baseUrl}/api/businesses/${businessId}/storage/signed-download`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer token-owner' },
        body: JSON.stringify({
          bucket: 'gstflow-exports',
          storagePath: novExportStoragePath,
          runId: novRunId
        })
      }
    );
    expect(deletedExportStorage.status).toBe(404);
  });

  it('requires exact typed confirmation for Delete my data and preserves only minimal non-personal audit record', async () => {
    // Re-upload fresh data so Delete my data cleans non-expired files & rows immediately
    const upFresh = await fetch(`${baseUrl}/api/businesses/${businessId}/uploads`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer token-owner' },
      body: JSON.stringify({ csvText: NOV_CSV, fileName: 'fresh-nov.csv', period: '2026-11' })
    });
    const freshJson = await upFresh.json();
    const freshRunId = freshJson.results[0].run.id;
    const freshStoragePath = freshJson.results[0].upload.storage_path;

    await fetch(`${baseUrl}/api/businesses/${businessId}/runs/${freshRunId}/review`, {
      method: 'POST',
      headers: { Authorization: 'Bearer token-owner' }
    });
    const freshExpRes = await fetch(
      `${baseUrl}/api/businesses/${businessId}/runs/${freshRunId}/export`,
      {
        method: 'POST',
        headers: { Authorization: 'Bearer token-owner' }
      }
    );
    const freshExportId = freshExpRes.headers.get('X-Export-Id');
    const freshExportStoragePath = freshExpRes.headers.get('X-Export-Storage-Path');

    // Wrong typed confirmation is rejected
    const badConfirm = await fetch(`${baseUrl}/api/businesses/${businessId}/delete-my-data`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer token-owner' },
      body: JSON.stringify({ confirmationText: 'delete it' })
    });
    expect(badConfirm.status).toBe(400);
    expect((await badConfirm.json()).error.code).toBe('INVALID_DELETE_CONFIRMATION');

    // Staff cannot execute Delete my data
    const staffDelete = await fetch(`${baseUrl}/api/businesses/${businessId}/delete-my-data`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer token-staff' },
      body: JSON.stringify({ confirmationText: 'DELETE MY DATA' })
    });
    expect(staffDelete.status).toBe(403);

    // Owner executes exact typed confirmation DELETE MY DATA
    const delRes = await fetch(`${baseUrl}/api/businesses/${businessId}/delete-my-data`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer token-owner' },
      body: JSON.stringify({ confirmationText: 'DELETE MY DATA' })
    });
    expect(delRes.status).toBe(200);
    const delJson = await delRes.json();
    expect(delJson.deleted.uploadsDeleted).toBe(1);
    expect(delJson.deleted.runsDeleted).toBe(1);
    expect(delJson.deleted.transactionsDeleted).toBe(1);
    expect(delJson.deleted.exportsDeleted).toBe(1);
    expect(delJson.deleted.filesDeleted).toBeGreaterThanOrEqual(1);

    // Verify files, history, runs, and exports are completely purged
    const histAfter = await fetch(`${baseUrl}/api/businesses/${businessId}/history`, {
      headers: { Authorization: 'Bearer token-owner' }
    });
    expect((await histAfter.json()).history).toHaveLength(0);

    const signedAfter = await fetch(
      `${baseUrl}/api/businesses/${businessId}/storage/signed-download`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer token-owner' },
        body: JSON.stringify({
          bucket: 'gstflow-uploads',
          storagePath: freshStoragePath,
          runId: freshRunId
        })
      }
    );
    expect(signedAfter.status).toBe(404);

    const exportDownloadAfter = await fetch(
      `${baseUrl}/api/businesses/${businessId}/exports/${freshExportId}/download`,
      { headers: { Authorization: 'Bearer token-owner' } }
    );
    expect(exportDownloadAfter.status).toBe(404);

    const exportStorageAfter = await fetch(
      `${baseUrl}/api/businesses/${businessId}/storage/signed-download`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer token-owner' },
        body: JSON.stringify({
          bucket: 'gstflow-exports',
          storagePath: freshExportStoragePath,
          runId: freshRunId
        })
      }
    );
    expect(exportStorageAfter.status).toBe(404);

    // Audit log preserves minimal non-personal record with zero PII
    const auditRes = await fetch(`${baseUrl}/api/businesses/${businessId}/audit-log`, {
      headers: { Authorization: 'Bearer token-owner' }
    });
    const auditJson = await auditRes.json();
    const deleteEvent = auditJson.entries.find((e) => e.action === 'business.data_deleted');
    expect(deleteEvent).toBeTruthy();
    expect(deleteEvent.actor_user_id).toBeNull();
    const auditText = JSON.stringify(auditJson.entries);
    expect(auditText).not.toContain('SAMPLE Hidden Customer');
    expect(auditText).not.toContain(SAMPLE_SELLER_WB);
    expect(auditText).not.toContain('fresh-nov.csv');
  });
});
