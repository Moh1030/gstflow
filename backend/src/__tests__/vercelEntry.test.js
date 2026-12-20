import { describe, it, expect } from 'vitest';
import http from 'node:http';
import vercelHandler from '../../../api/index.mjs';

describe('Vercel serverless handler (api/index.js)', () => {
  it('routes /api/health cleanly through Express app', async () => {
    const server = http.createServer((req, res) => vercelHandler(req, res));
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    try {
      const addr = server.address();
      const res = await fetch(`http://127.0.0.1:${addr.port}/api/health`);
      const json = await res.json();
      expect(res.status).toBe(200);
      expect(json.ok).toBe(true);
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  });
});
