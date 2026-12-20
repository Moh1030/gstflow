import 'dotenv/config';
import { z } from 'zod';

const optionalUrlSchema = z
  .string()
  .optional()
  .default('')
  .transform((v) => String(v || '').trim())
  .refine((v) => v === '' || /^https?:\/\/.+/i.test(v), {
    message: 'must be a valid http(s) URL'
  });

const envSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    PORT: z.coerce
      .number({ invalid_type_error: 'must be a valid TCP port number' })
      .int('must be an integer')
      .min(1, 'must be between 1 and 65535')
      .max(65535, 'must be between 1 and 65535')
      .default(4000),
    LOG_LEVEL: z
      .enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'])
      .optional(),
    CORS_ORIGIN: z.string().trim().min(1, 'must not be empty').default('http://localhost:5173'),
    PUBLIC_APP_URL: z
      .string()
      .trim()
      .default('http://localhost:5173')
      .refine((v) => /^https?:\/\/.+/i.test(v), {
        message: 'must be a valid http(s) URL'
      }),
    MAX_UPLOAD_SIZE_MB: z.coerce
      .number({ invalid_type_error: 'must be a valid number' })
      .int('must be an integer')
      .min(1, 'must be at least 1 MB')
      .max(100, 'must be 100 MB or less')
      .default(10),
    SUPABASE_URL: optionalUrlSchema,
    SUPABASE_ANON_KEY: z
      .string()
      .optional()
      .default('')
      .transform((v) => String(v || '').trim()),
    SUPABASE_SERVICE_ROLE_KEY: z
      .string()
      .optional()
      .default('')
      .transform((v) => String(v || '').trim()),
    ADMIN_USER_IDS: z.string().optional().default(''),
    ALLOW_STATELESS_PRODUCTION: z.enum(['true', 'false']).optional().default('false'),
    EXPORT_SIGNING_KEY_ID: z.string().optional().default('').transform((v) => String(v || '').trim()),
    EXPORT_SIGNING_PRIVATE_KEY: z.string().optional().default('').transform((v) => String(v || '').trim()),
    EXPORT_SIGNING_PUBLIC_KEYS: z.string().optional().default('').transform((v) => String(v || '').trim()),
    TRUST_PROXY: z.string().optional().default('false').transform((v) => String(v || 'false').trim()),
    ENFORCE_MFA_AND_REAUTH: z.enum(['true', 'false']).optional(),
    REAUTH_MAX_AGE_SECONDS: z.coerce.number().int().min(30).max(3600).default(300),
    AUTH_LOCKOUT_MAX_FAILURES: z.coerce.number().int().min(3).max(50).default(10),
    AUTH_LOCKOUT_WINDOW_SECONDS: z.coerce.number().int().min(30).max(3600).default(900),
    PII_ENCRYPTION_KEY_ID: z.string().optional().default('pii-v1').transform((v) => String(v || 'pii-v1').trim()),
    PII_ENCRYPTION_KEY: z.string().optional().default('').transform((v) => String(v || '').trim()),
    PII_ENCRYPTION_KEYS: z.string().optional().default('').transform((v) => String(v || '').trim()),
    PII_SEARCH_HMAC_KEY: z.string().optional().default('').transform((v) => String(v || '').trim())
  })
  .superRefine((val, ctx) => {
    const anySupabase = Boolean(
      val.SUPABASE_URL || val.SUPABASE_ANON_KEY || val.SUPABASE_SERVICE_ROLE_KEY
    );
    if (anySupabase) {
      if (!val.SUPABASE_URL) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['SUPABASE_URL'],
          message: 'is required when Supabase keys are configured'
        });
      }
      if (!val.SUPABASE_ANON_KEY) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['SUPABASE_ANON_KEY'],
          message: 'is required when SUPABASE_URL is configured'
        });
      }
      if (!val.SUPABASE_SERVICE_ROLE_KEY) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['SUPABASE_SERVICE_ROLE_KEY'],
          message: 'is required when SUPABASE_URL is configured'
        });
      }
    }

    if (val.NODE_ENV === 'production') {
      if (val.CORS_ORIGIN === '*') {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['CORS_ORIGIN'],
          message: 'must specify an explicit origin instead of "*" in production'
        });
      }
      if (val.ALLOW_STATELESS_PRODUCTION !== 'true') {
        if (!val.SUPABASE_URL) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ['SUPABASE_URL'],
            message: 'is required in production (or set ALLOW_STATELESS_PRODUCTION=true)'
          });
        }
        if (!val.SUPABASE_ANON_KEY) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ['SUPABASE_ANON_KEY'],
            message: 'is required in production (or set ALLOW_STATELESS_PRODUCTION=true)'
          });
        }
        if (!val.SUPABASE_SERVICE_ROLE_KEY) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ['SUPABASE_SERVICE_ROLE_KEY'],
            message: 'is required in production (or set ALLOW_STATELESS_PRODUCTION=true)'
          });
        }
      }
    }
  });

/**
 * Validates environment variables at startup and returns normalized config.
 * Throws a clear, non-secret startup error if any configuration is invalid.
 */
export function validateEnv(rawEnv = process.env) {
  const input = { ...rawEnv };
  if (input.PORT === '') delete input.PORT;
  if (input.MAX_UPLOAD_SIZE_MB === '') delete input.MAX_UPLOAD_SIZE_MB;
  if (input.LOG_LEVEL === '') delete input.LOG_LEVEL;
  if (input.CORS_ORIGIN === '') delete input.CORS_ORIGIN;
  if (input.PUBLIC_APP_URL === '') delete input.PUBLIC_APP_URL;
  if (input.ALLOW_STATELESS_PRODUCTION === '') delete input.ALLOW_STATELESS_PRODUCTION;
  if (input.TRUST_PROXY === '') delete input.TRUST_PROXY;
  if (input.ENFORCE_MFA_AND_REAUTH === '') delete input.ENFORCE_MFA_AND_REAUTH;
  if (input.REAUTH_MAX_AGE_SECONDS === '') delete input.REAUTH_MAX_AGE_SECONDS;
  if (input.AUTH_LOCKOUT_MAX_FAILURES === '') delete input.AUTH_LOCKOUT_MAX_FAILURES;
  if (input.AUTH_LOCKOUT_WINDOW_SECONDS === '') delete input.AUTH_LOCKOUT_WINDOW_SECONDS;
  if (input.PII_ENCRYPTION_KEY_ID === '') delete input.PII_ENCRYPTION_KEY_ID;

  const parsed = envSchema.safeParse(input);
  if (!parsed.success) {
    const details = parsed.error.issues
      .map((issue) => `${issue.path.join('.') || 'ENV'}: ${issue.message}`)
      .join('; ');
    const err = new Error(`Invalid GSTFlow environment configuration: ${details}`);
    err.code = 'INVALID_ENV_CONFIG';
    err.issues = parsed.error.issues;
    throw err;
  }

  const d = parsed.data;
  const defaultLogLevel = d.NODE_ENV === 'test' ? 'silent' : 'info';

  let exportSigningPublicKeys = {};
  if (d.EXPORT_SIGNING_PUBLIC_KEYS) {
    try {
      const parsedKeys = JSON.parse(d.EXPORT_SIGNING_PUBLIC_KEYS);
      if (parsedKeys && typeof parsedKeys === 'object' && !Array.isArray(parsedKeys)) {
        exportSigningPublicKeys = parsedKeys;
      } else {
        throw new Error('must be a JSON object mapping keyId to PEM');
      }
    } catch (e) {
      const err = new Error(
        `Invalid GSTFlow environment configuration: EXPORT_SIGNING_PUBLIC_KEYS: ${e.message}`
      );
      err.code = 'INVALID_ENV_CONFIG';
      throw err;
    }
  }

  let piiEncryptionKeys = {};
  if (d.PII_ENCRYPTION_KEYS) {
    try {
      const parsedPiiKeys = JSON.parse(d.PII_ENCRYPTION_KEYS);
      if (parsedPiiKeys && typeof parsedPiiKeys === 'object' && !Array.isArray(parsedPiiKeys)) {
        piiEncryptionKeys = parsedPiiKeys;
      } else {
        throw new Error('must be a JSON object mapping keyVersion to key');
      }
    } catch (e) {
      const err = new Error(
        `Invalid GSTFlow environment configuration: PII_ENCRYPTION_KEYS: ${e.message}`
      );
      err.code = 'INVALID_ENV_CONFIG';
      throw err;
    }
  }

  const vercelHosts =
    rawEnv.VERCEL === '1' || rawEnv.VERCEL === 'true'
      ? [
          rawEnv.VERCEL_PROJECT_PRODUCTION_URL,
          rawEnv.VERCEL_BRANCH_URL,
          rawEnv.VERCEL_URL
        ]
          .map((h) => String(h || '').trim().replace(/^https?:\/\//i, '').replace(/\/+$/, ''))
          .filter((h) => /^[a-zA-Z0-9.-]+$/.test(h))
      : [];

  const vercelOrigins = [...new Set(vercelHosts)].map((h) => `https://${h}`);

  const rawCorsOrigins =
    rawEnv.CORS_ORIGIN !== undefined
      ? d.CORS_ORIGIN
      : vercelOrigins.length > 0
        ? vercelOrigins.join(',')
        : d.NODE_ENV === 'development'
          ? 'http://localhost:5173,http://localhost:5174,http://127.0.0.1:5173,http://127.0.0.1:5174'
          : d.CORS_ORIGIN;

  const corsOrigins = rawCorsOrigins
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);

  const resolvedPublicAppUrl =
    rawEnv.PUBLIC_APP_URL !== undefined
      ? d.PUBLIC_APP_URL.replace(/\/+$/, '')
      : vercelOrigins[0] || d.PUBLIC_APP_URL.replace(/\/+$/, '');

  const trustProxy =
    d.TRUST_PROXY === 'true'
      ? true
      : d.TRUST_PROXY === 'false'
        ? false
        : /^\d+$/.test(d.TRUST_PROXY)
          ? Number(d.TRUST_PROXY)
          : d.TRUST_PROXY;

  return {
    port: d.PORT,
    nodeEnv: d.NODE_ENV,
    logLevel: d.LOG_LEVEL || defaultLogLevel,
    corsOrigin: rawCorsOrigins,
    corsOrigins,
    publicAppUrl: resolvedPublicAppUrl,
    maxUploadSizeMb: d.MAX_UPLOAD_SIZE_MB,
    supabaseUrl: d.SUPABASE_URL,
    supabaseAnonKey: d.SUPABASE_ANON_KEY,
    supabaseServiceRoleKey: d.SUPABASE_SERVICE_ROLE_KEY,
    allowStatelessProduction: d.ALLOW_STATELESS_PRODUCTION === 'true',
    trustProxy,
    enforceMfaAndReauth: d.NODE_ENV === 'production' || d.ENFORCE_MFA_AND_REAUTH === 'true',
    reauthMaxAgeSeconds: d.REAUTH_MAX_AGE_SECONDS,
    authLockoutMaxFailures: d.AUTH_LOCKOUT_MAX_FAILURES,
    authLockoutWindowSeconds: d.AUTH_LOCKOUT_WINDOW_SECONDS,
    exportSigningKeyId: d.EXPORT_SIGNING_KEY_ID,
    exportSigningPrivateKey: d.EXPORT_SIGNING_PRIVATE_KEY,
    exportSigningPublicKeys,
    piiEncryptionKeyId: d.PII_ENCRYPTION_KEY_ID,
    piiEncryptionKey: d.PII_ENCRYPTION_KEY,
    piiEncryptionKeys,
    piiSearchHmacKey: d.PII_SEARCH_HMAC_KEY,
    adminUserIds: d.ADMIN_USER_IDS.split(',')
      .map((s) => s.trim())
      .filter(Boolean)
  };
}

export function getEnvConfig(rawEnv = process.env) {
  return validateEnv(rawEnv);
}

export function isSupabaseConfigured(env = getEnvConfig()) {
  return Boolean(env.supabaseUrl && env.supabaseAnonKey);
}

/**
 * Converts a finite rupee amount to integer paise without floating-point drift.
 */
export function rupeesToPaise(rupees) {
  if (rupees === null || rupees === undefined || rupees === '') return 0;
  const num = Number(rupees);
  if (!Number.isFinite(num)) {
    throw new Error('Invalid monetary amount');
  }
  return Math.round((num + Math.sign(num) * 1e-12) * 100);
}

/**
 * Converts integer paise back to exact 2-decimal rupees.
 */
export function paiseToRupees(paise) {
  if (paise === null || paise === undefined) return 0;
  return Number(paise) / 100;
}
