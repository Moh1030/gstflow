# Production Deployment & Retention Scheduling

GSTFlow separates stateless/deterministic GST preparation (`@gstflow/gst-engine` + Express API) from multi-tenant persistence (Supabase PostgreSQL + RLS + private Storage buckets).

> **Data Preparation Notice:** GSTFlow is a data preparation, reconciliation, and CA review tool — not a GST return or GSTN filing utility. Always verify rules, due dates, and prepared summaries with a qualified Chartered Accountant before filing on the GST portal.

## 1. Environment Variables (Validated at Startup)

The backend validates `process.env` with Zod (`backend/src/config/env.js`) before binding any port. In `NODE_ENV=production`:

- `PORT` (default `4000`, `1..65535`)
- `CORS_ORIGIN` (required non-wildcard origin, e.g. `https://app.example.com`)
- `PUBLIC_APP_URL` (required HTTP/HTTPS frontend base URL used when building CA share links)
- `MAX_UPLOAD_SIZE_MB` (integer `1..100`, default `10`)
- `LOG_LEVEL` (`fatal | error | warn | info | debug | trace | silent`, default `info`)
- `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY` (all three required in production unless `ALLOW_STATELESS_PRODUCTION=true`)
- `ADMIN_USER_IDS` (optional comma-separated Supabase user UUIDs allowed to manage platform mapping templates and reminder dates)

Invalid or missing configuration exits immediately with code `1` and an `Invalid GSTFlow environment configuration` summary without printing secret values.

## 2. Running the Backend Container

Build from the repository root so workspace dependencies (`@gstflow/gst-engine` and `@gstflow/backend`) are resolved together:

```bash
docker build -f backend/Dockerfile -t gstflow-backend:latest .
docker run -d \
  --name gstflow-backend \
  -p 4000:4000 \
  --env-file .env \
  gstflow-backend:latest
```

Probe liveness and readiness:

- `GET /api/health` — fast process check
- `GET /api/health/ready` — verifies `gst-engine` tax rules and Supabase connectivity (`503` if Supabase is configured and unreachable)

## 3. Running Scheduled Data Retention (`npm run retention:sweep`)

Every business with `auto_delete_enabled = true` in `retention_settings` has expired uploads, processing runs, transactions, share links, and `gstflow-uploads` / `gstflow-exports` objects purged based on `retention_days`.

Run one sweep manually from the repo root:

```bash
npm run retention:sweep
```

### Option A: Server Cron / Kubernetes CronJob

Run daily at 02:30 UTC on the host or inside the backend image (`CMD ["npm", "run", "retention:sweep"]`):

```cron
30 2 * * * cd /app && /usr/local/bin/node backend/src/scripts/retentionSweep.js >> /var/log/gstflow-retention.log 2>&1
```

### Option B: Supabase Scheduled Edge Function (`pg_cron` + `pg_net`)

Deploy a private Edge Function (`supabase/functions/retention-sweep/index.ts`) authenticated by a secret header (`x-retention-secret`) or Service Role JWT, have it execute the purge SQL + storage object removal on `gstflow-uploads` and `gstflow-exports`, and trigger it daily with Supabase `pg_cron`:

```sql
select cron.schedule(
  'gstflow-daily-retention-sweep',
  '30 2 * * *',
  $$
  select net.http_post(
    url := 'https://<project-ref>.supabase.co/functions/v1/retention-sweep',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'Authorization', 'Bearer <EDGE_FUNCTION_SECRET>'
    ),
    body := jsonb_build_object('source', 'pg_cron')
  );
  $$
);
```

## 4. Deploying to Vercel

GSTFlow includes a root [vercel.json](../vercel.json) and serverless Express entrypoint [api/index.mjs](../api/index.mjs) that serve both the built Vite SPA (`frontend/dist`) and all `/api/*` endpoints from one Vercel project.

### Vercel Project Settings
- **Framework Preset:** Other (configured in `vercel.json`)
- **Install Command:** `npm install`
- **Build Command:** `npm run build`
- **Output Directory:** `frontend/dist`

### Required Production Environment Variables
Configure these in **Vercel Project Settings -> Environment Variables** before deploying (`NODE_ENV=production` is set automatically by Vercel):

- `CORS_ORIGIN`: your exact deployment URL (for example `https://gstflow.vercel.app`)
- `PUBLIC_APP_URL`: your exact deployment URL (for example `https://gstflow.vercel.app`)
- `TRUST_PROXY`: `1` (recommended behind Vercel's edge proxy for accurate rate-limit IPs)
- **Persistence choice:**
  - Full multi-tenant mode: set `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY`, plus `EXPORT_SIGNING_KEY_ID` / `EXPORT_SIGNING_PRIVATE_KEY`, and `PII_ENCRYPTION_KEY` / `PII_SEARCH_HMAC_KEY`.
  - Stateless preparation demo mode (Upload / Review / Export only, no login or DB): set `ALLOW_STATELESS_PRODUCTION=true`.

> **Serverless upload limit note:** Vercel Serverless Functions enforce a 4.5 MB HTTP request/response payload cap. For larger CSV files (up to `MAX_UPLOAD_SIZE_MB=10`), deploy the backend container (`backend/Dockerfile`) on a standard Node host instead.
