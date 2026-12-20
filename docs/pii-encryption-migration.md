# PII Column-Level Encryption & Migration Path

GSTFlow supports **column-level AES-256-GCM encryption at rest** for buyer PII (`buyer_name_enc` and `buyer_gstin_enc` on `public.transactions`) plus a **separate keyed HMAC-SHA256 blind index** (`buyer_gstin_hash`, `buyer_name_hash`) so exact-match searches work without storing plaintext PII in database columns.

> Decryption occurs **only** inside the backend service/store layer using keys injected via environment / secret manager (`PII_ENCRYPTION_KEY`, `PII_ENCRYPTION_KEYS`, `PII_SEARCH_HMAC_KEY`). Keys are never stored in PostgreSQL or in git.

## 1. Environment Variables

Generate separate 256-bit keys in your secret manager:

- `PII_ENCRYPTION_KEY_ID=pii-v1`
- `PII_ENCRYPTION_KEY=<64-char hex or base64 32-byte AES-GCM key>`
- `PII_SEARCH_HMAC_KEY=<separate 64-char hex / random secret for HMAC-SHA256 blind indexes>`
- `PII_ENCRYPTION_KEYS='{"pii-v1":"<old-key>","pii-v2":"<new-key>"}'` *(for zero-downtime key rotation)*

## 2. Database Migration Path (Existing Plaintext Rows -> Encrypted At Rest)

1. **Apply schema migration [016_pii_column_encryption.sql](../database/migrations/016_pii_column_encryption.sql)** adding `buyer_name_enc`, `buyer_gstin_enc`, `buyer_gstin_hash`, `buyer_name_hash`, `pii_key_version`, and blind-index B-tree indexes.
2. **Deploy dual-read / encrypt-on-write backend**:
   - New uploads, reruns, and overlay edits immediately write encrypted ciphertexts and HMAC hashes, leaving `buyer_gstin` null and scrubbing plaintext JSON fields (`[ENCRYPTED]`) when `PII_ENCRYPTION_KEY` is configured.
   - Reads (`getRunWithTransactions`, blind-index lookups) transparently support both legacy plaintext rows and `enc:<keyVersion>:...` rows during rollout.
3. **Run batched backfill job** inside a controlled maintenance window:
   - Read rows `WHERE buyer_name_enc IS NULL AND (buyer_gstin IS NOT NULL OR source_row_json ? 'buyerName')` in batches of 500.
   - Compute `buyer_name_enc`, `buyer_gstin_enc`, `buyer_gstin_hash`, `buyer_name_hash`, `pii_key_version`.
   - Null `buyer_gstin` on `public.transactions` and update encrypted columns (`trg_transactions_source_immutable` intentionally permits setting `*_enc` / `*_hash` columns while locking `source_row_json` and `computed_result_json`; if scrubbing historical `source_row_json`, briefly perform that inside a single signed-off migration transaction before re-enabling the trigger).
4. **Rotate keys (`pii-v1` -> `pii-v2`)**:
   - Add new key under `PII_ENCRYPTION_KEY_ID=pii-v2`, `PII_ENCRYPTION_KEY=<new-key>`, keeping `pii-v1` inside `PII_ENCRYPTION_KEYS`.
   - Re-encrypt rows `WHERE pii_key_version = 'pii-v1'` in batches, then remove `pii-v1` from `PII_ENCRYPTION_KEYS`.
