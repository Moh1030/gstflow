import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { Writable } from 'node:stream';
import { validateEnv } from '../../config/env.js';
import { createLogger } from '../../middleware/observability.js';
import { createApp } from '../../app.js';
import { createInMemoryRlsStore } from '../../db/inMemoryRlsStore.js';
import { runRetentionSweepCli } from '../../scripts/retentionSweep.js';

describe('Task 1.5: Production basics (env validation, helmet, pino observability, health/ready, retention CLI)', () => {
  it('validates environment variables with zod and fails fast with clear non-secret errors', () => {
    const dev = validateEnv({
      NODE_ENV: 'development',
      PUBLIC_APP_URL: 'https://app.gstflow.example/'
    });
    expect(dev.port).toBe(4000);
    expect(dev.publicAppUrl).toBe('https://app.gstflow.example');
    expect(dev.corsOrigins).toContain('http://localhost:5174');

    const onVercel = validateEnv({
      NODE_ENV: 'production',
      ALLOW_STATELESS_PRODUCTION: 'true',
      VERCEL: '1',
      VERCEL_URL: 'gstflow-preview-123.vercel.app',
      VERCEL_PROJECT_PRODUCTION_URL: 'gstflow.vercel.app'
    });
    expect(onVercel.corsOrigins).toEqual([
      'https://gstflow.vercel.app',
      'https://gstflow-preview-123.vercel.app'
    ]);
    expect(onVercel.publicAppUrl).toBe('https://gstflow.vercel.app');

    expect(() => validateEnv({ NODE_ENV: 'development', PORT: 'not-a-port' })).toThrow(
      /Invalid GSTFlow environment configuration.*PORT/
    );

    expect(() => validateEnv({ NODE_ENV: 'development', PUBLIC_APP_URL: 'bad-url' })).toThrow(
      /Invalid GSTFlow environment configuration.*PUBLIC_APP_URL/
    );

    expect(() => validateEnv({ NODE_ENV: 'production' })).toThrow(
      /Invalid GSTFlow environment configuration.*SUPABASE_URL/
    );

    expect(() =>
      validateEnv({
        NODE_ENV: 'production',
        CORS_ORIGIN: '*',
        ALLOW_STATELESS_PRODUCTION: 'true'
      })
    ).toThrow(/CORS_ORIGIN/);
  });

  describe('HTTP security headers, request IDs, zero-PII structured logs & readiness', () => {
    let server;
    let baseUrl;
    let logChunks;
    let shouldReadyFail = false;

    beforeAll(async () => {
      logChunks = [];
      const stream = new Writable({
        write(chunk, _encoding, callback) {
          logChunks.push(chunk.toString('utf8'));
          callback();
        }
      });
      const logger = createLogger({ level: 'info', destination: stream });
      const app = createApp({
        store: createInMemoryRlsStore(),
        logger,
        verifyToken: async (token) =>
          token === 'secret-bearer-token-xyz'
            ? { id: '11111111-1111-4111-8111-111111111111', email: 'owner@sample.test' }
            : null,
        readinessCheck: async () => ({ ok: !shouldReadyFail })
      });
      await new Promise((resolve) => {
        server = app.listen(0, () => {
          baseUrl = `http://127.0.0.1:${server.address().port}`;
          resolve();
        });
      });
    });

    afterAll(async () => {
      await new Promise((resolve) => server.close(resolve));
    });

    it('sets helmet headers and X-Request-Id while redacting tokens, GSTINs, and PII from logs', async () => {
      const sampleGstin = '19AABCS1429B1Z1';
      const shareSecret = 'raw-ca-share-token-secret-999';

      const healthRes = await fetch(`${baseUrl}/api/health`, {
        headers: { 'x-request-id': 'req-client-123' }
      });
      expect(healthRes.status).toBe(200);
      expect(healthRes.headers.get('x-request-id')).toBe('req-client-123');
      expect(healthRes.headers.get('x-content-type-options')).toBe('nosniff');

      // Request carrying sensitive path token & authorization + GSTIN in query
      await fetch(`${baseUrl}/api/share/${shareSecret}?buyer=${sampleGstin}`, {
        headers: { Authorization: 'Bearer super-secret-jwt-token-888' }
      });

      // Invalid client request ID should be replaced cleanly
      const invalidReqIdRes = await fetch(`${baseUrl}/api/health`, {
        headers: { 'x-request-id': 'bad id with spaces / newline' }
      });
      expect(invalidReqIdRes.headers.get('x-request-id')).toMatch(/^[0-9a-f-]{36}$/);

      // Allow finish handlers a tick
      await new Promise((r) => setTimeout(r, 20));
      const allLogs = logChunks.join('\n');
      expect(allLogs).toContain('"requestId":"req-client-123"');
      expect(allLogs).toContain('/api/share/[REDACTED]');
      expect(allLogs).not.toContain(shareSecret);
      expect(allLogs).not.toContain('super-secret-jwt-token-888');
      expect(allLogs).not.toContain(sampleGstin);
    });

    it('serves /api/health/ready and returns 503 when readiness check fails', async () => {
      shouldReadyFail = false;
      const readyRes = await fetch(`${baseUrl}/api/health/ready`);
      expect(readyRes.status).toBe(200);
      const readyJson = await readyRes.json();
      expect(readyJson.ok).toBe(true);
      expect(readyJson.status).toBe('ready');
      expect(readyJson.checks.engine).toBe('ok');

      shouldReadyFail = true;
      const failRes = await fetch(`${baseUrl}/api/health/ready`);
      expect(failRes.status).toBe(503);
      const failJson = await failRes.json();
      expect(failJson.ok).toBe(false);
      expect(failJson.status).toBe('not_ready');
      shouldReadyFail = false;
    });
  });

  it('runs retention sweep CLI entrypoint cleanly and errors cleanly without Supabase config', async () => {
    await expect(
      runRetentionSweepCli({
        env: validateEnv({ NODE_ENV: 'development' })
      })
    ).rejects.toMatchObject({ code: 'SUPABASE_NOT_CONFIGURED' });

    const store = createInMemoryRlsStore();
    const res = await runRetentionSweepCli({
      store,
      env: validateEnv({ NODE_ENV: 'test' })
    });
    expect(res.businessesChecked).toBe(0);
    expect(res.totals.filesDeleted).toBe(0);
  });
});
