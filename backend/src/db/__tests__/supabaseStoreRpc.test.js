import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it, expect, vi } from 'vitest';
import { createSupabaseFoundationStore, mapDbError } from '../supabaseFoundationStore.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const RPC_MIGRATION_PATH = path.resolve(
  __dirname,
  '../../../../database/migrations/011_persist_upload_and_run_rpc.sql'
);

describe('Task 1.2: Atomic Postgres RPC persistence & error mapping', () => {
  it('defines SECURITY INVOKER atomic functions with explicit grants in 011_persist_upload_and_run_rpc.sql', () => {
    const sql = fs.readFileSync(RPC_MIGRATION_PATH, 'utf8');
    expect(sql).toMatch(/CREATE OR REPLACE FUNCTION public\.persist_upload_and_run_atomic/i);
    expect(sql).toMatch(/CREATE OR REPLACE FUNCTION public\.create_rerun_snapshot_atomic/i);
    expect(sql).toMatch(
      /CREATE OR REPLACE FUNCTION public\.save_transaction_edit_and_revalidation_atomic/i
    );
    expect(sql.match(/SECURITY INVOKER/gi)?.length).toBeGreaterThanOrEqual(3);
    expect(sql).toMatch(/FOR UPDATE/i);
    expect(sql).toMatch(/GRANT EXECUTE ON FUNCTION public\.persist_upload_and_run_atomic/i);
  });

  it('calls client.rpc for persistUploadAndRun, createRerunSnapshot, and saveTransactionEditAndRevalidation', async () => {
    const rpcSpy = vi.fn().mockResolvedValue({
      data: { upload: { id: 'up-1' }, run: { id: 'run-1' }, transactionCount: 1 },
      error: null
    });

    const store = createSupabaseFoundationStore({
      getUserClient: () => ({ rpc: rpcSpy })
    });
    const ctx = { accessToken: 'jwt-1', user: { id: 'user-1' } };

    await store.persistUploadAndRun(ctx, {
      businessId: 'biz-1',
      marketplace: 'AMAZON_IN',
      period: '2026-11',
      fileName: 'sample.csv',
      fileHash: 'a'.repeat(64),
      fileSizeBytes: 120,
      storagePath: 'biz-1/2026-11/sample.csv',
      engineVersion: 'gst-engine@0.1.0',
      rulesVersion: 'IN_GST_2025_V2',
      mappingTemplateVersion: 1,
      countsJson: {},
      reportablePaise: { taxable: 100000 },
      isReconciled: true,
      summariesJson: {},
      transactions: []
    });
    expect(rpcSpy).toHaveBeenCalledWith(
      'persist_upload_and_run_atomic',
      expect.objectContaining({ p_business_id: 'biz-1', p_period: '2026-11' })
    );

    await store.createRerunSnapshot(ctx, {
      businessId: 'biz-1',
      uploadId: 'up-1',
      period: '2026-11',
      engineVersion: 'gst-engine@0.1.0',
      rulesVersion: 'IN_GST_2025_V2',
      mappingTemplateVersion: 1,
      countsJson: {},
      reportablePaise: {},
      isReconciled: true,
      summariesJson: {},
      transactions: []
    });
    expect(rpcSpy).toHaveBeenCalledWith(
      'create_rerun_snapshot_atomic',
      expect.objectContaining({ p_upload_id: 'up-1' })
    );

    await store.saveTransactionEditAndRevalidation(ctx, {
      businessId: 'biz-1',
      runId: 'run-1',
      transactionId: 'tx-1',
      action: 'edit',
      fieldName: 'hsnCode',
      beforeValue: '1234',
      afterValue: '85183000',
      reason: 'Correct HSN',
      revalidatedResultJson: {},
      updatedTransactions: [],
      runSummaryPatch: {}
    });
    expect(rpcSpy).toHaveBeenCalledWith(
      'save_transaction_edit_and_revalidation_atomic',
      expect.objectContaining({ p_transaction_id: 'tx-1', p_action: 'edit' })
    );
  });

  it('maps Postgres 23505 duplicate hash and duplicate active invoice line errors to HTTP 409', async () => {
    const dupHashErr = mapDbError(
      { code: '23505', message: 'duplicate key value violates unique constraint "uq_uploads_no_duplicate_hash"' },
      'fallback'
    );
    expect(dupHashErr.status).toBe(409);
    expect(dupHashErr.code).toBe('DUPLICATE_FILE_UPLOAD');

    const dupLineErr = mapDbError(
      { code: '23505', message: 'duplicate key value violates unique constraint "uq_transactions_unique_active_line"' },
      'fallback'
    );
    expect(dupLineErr.status).toBe(409);
    expect(dupLineErr.code).toBe('DUPLICATE_ACTIVE_INVOICE_LINE');

    const failStore = createSupabaseFoundationStore({
      getUserClient: () => ({
        rpc: async () => ({
          data: null,
          error: {
            code: '23505',
            constraint: 'uq_transactions_unique_active_line',
            message: 'duplicate key value violates unique constraint "uq_transactions_unique_active_line"'
          }
        })
      })
    });
    await expect(
      failStore.persistUploadAndRun(
        { accessToken: 'jwt-1', user: { id: 'u1' } },
        { businessId: 'b1', period: '2026-11', transactions: [] }
      )
    ).rejects.toMatchObject({ status: 409, code: 'DUPLICATE_ACTIVE_INVOICE_LINE' });
  });
});
