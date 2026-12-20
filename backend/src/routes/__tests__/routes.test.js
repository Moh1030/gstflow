import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import ExcelJS from 'exceljs';
import { createApp } from '../../app.js';

describe('GSTFlow Express API routes', () => {
  let server;
  let baseUrl;

  beforeAll(async () => {
    const app = createApp();
    await new Promise((resolve) => {
      server = app.listen(0, () => {
        const { port } = server.address();
        baseUrl = `http://127.0.0.1:${port}`;
        resolve();
      });
    });
  });

  afterAll(async () => {
    if (server) {
      await new Promise((resolve) => server.close(resolve));
    }
  });

  it('serves health and read-only rules + CA checklist', async () => {
    const healthRes = await fetch(`${baseUrl}/api/health`);
    expect(healthRes.status).toBe(200);
    expect(await healthRes.json()).toMatchObject({ ok: true, service: 'gstflow-backend' });

    const rulesRes = await fetch(`${baseUrl}/api/rules`);
    expect(rulesRes.status).toBe(200);
    const rulesJson = await rulesRes.json();
    expect(rulesJson.ok).toBe(true);
    expect(rulesJson.taxRules.length).toBeGreaterThanOrEqual(2);
    expect(rulesJson.caChecklist.length).toBeGreaterThanOrEqual(20);
  });

  it('checks columns, processes the SAMPLE report, and exports a readable xlsx', async () => {
    const checkRes = await fetch(`${baseUrl}/api/check-columns`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ useSample: true })
    });
    expect(checkRes.status).toBe(200);
    const checkJson = await checkRes.json();
    expect(checkJson.ok).toBe(true);
    expect(checkJson.meta.reportType).toBe('AMAZON_IN_MTR');
    expect(checkJson.meta.totalParsedRows).toBe(21);

    const procRes = await fetch(`${baseUrl}/api/process`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ useSample: true })
    });
    expect(procRes.status).toBe(200);
    const procJson = await procRes.json();
    expect(procJson.ok).toBe(true);
    expect(procJson.isSample).toBe(true);
    expect(procJson.batch.summaries.reportableTotals.taxableValue).toBe(312100);
    expect(procJson.periods).toEqual(['2026-11']);

    const exportRes = await fetch(`${baseUrl}/api/export`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        batch: procJson.batch,
        meta: procJson.meta,
        period: procJson.periods[0]
      })
    });
    expect(exportRes.status).toBe(200);
    expect(exportRes.headers.get('content-type')).toContain('spreadsheetml.sheet');

    const buf = Buffer.from(await exportRes.arrayBuffer());
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(buf);
    expect(wb.getWorksheet('Summary')).toBeTruthy();
    expect(wb.getWorksheet('Transactions')).toBeTruthy();
  });

  it('returns clear 400 error for missing required CSV columns', async () => {
    const badRes = await fetch(`${baseUrl}/api/check-columns`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        fileName: 'bad.csv',
        csvText: 'Seller Gstin,Invoice Number,Invoice Date,Transaction Type\n19ABC,INV-1,2026-11-02,Shipment'
      })
    });
    expect(badRes.status).toBe(400);
    const json = await badRes.json();
    expect(json.ok).toBe(false);
    expect(json.error.code).toBe('MISSING_REQUIRED_COLUMNS');
    expect(json.error.missingColumns.length).toBeGreaterThan(0);
  });
});
