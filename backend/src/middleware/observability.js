import crypto from 'node:crypto';
import pino from 'pino';

const SAFE_REQUEST_ID_REGEX = /^[A-Za-z0-9._-]{1,64}$/;
const GSTIN_PATTERN = /\b[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]\b/gi;
const SENSITIVE_FIELD_KEYS = new Set([
  'authorization',
  'cookie',
  'token',
  'accesstoken',
  'sharetoken',
  'tokenhash',
  'passcode',
  'passcodehash',
  'password',
  'csvtext',
  'buyername',
  'buyer_name',
  'buyergstin',
  'buyer_gstin',
  'sellergstin',
  'seller_gstin',
  'gstin',
  'supabaseanonkey',
  'supabaseservicerolekey',
  'piiencryptionkey',
  'piisearchhmackey',
  'exportsigningprivatekey'
]);

/**
 * Strips query parameters, share tokens, and any 15-character GSTINs from URL paths
 * before writing structured access logs.
 */
export function sanitizePathForLog(rawUrl) {
  const withoutQuery = String(rawUrl || '/').split('?')[0];
  return withoutQuery
    .replace(/(\/api\/share\/)[^/]+/gi, '$1[REDACTED]')
    .replace(GSTIN_PATTERN, '[REDACTED_GSTIN]');
}

/**
 * Recursively scrubs PII fields, bearer/share tokens, and 15-char GSTIN patterns from log objects.
 */
export function sanitizeLogValue(value, depth = 0) {
  if (value === null || value === undefined) return value;
  if (depth > 5) return '[MAX_DEPTH]';
  if (typeof value === 'string') {
    return value
      .replace(/Bearer\s+[A-Za-z0-9._-]+/gi, 'Bearer [REDACTED]')
      .replace(GSTIN_PATTERN, '[REDACTED_GSTIN]');
  }
  if (Array.isArray(value)) {
    return value.map((item) => sanitizeLogValue(item, depth + 1));
  }
  if (typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      if (SENSITIVE_FIELD_KEYS.has(String(k).toLowerCase())) {
        out[k] = '[REDACTED]';
      } else {
        out[k] = sanitizeLogValue(v, depth + 1);
      }
    }
    return out;
  }
  return value;
}

/**
 * Creates a pino logger configured to redact tokens, credentials, buyer PII, and GSTINs.
 */
export function createLogger({ level = 'info', destination } = {}) {
  return pino(
    {
      name: 'gstflow-backend',
      level,
      formatters: {
        log(object) {
          return sanitizeLogValue(object);
        }
      },
      redact: {
        paths: [
          'req.headers.authorization',
          'req.headers.cookie',
          'headers.authorization',
          'headers.cookie',
          '*.authorization',
          '*.token',
          '*.accessToken',
          '*.shareToken',
          '*.tokenHash',
          '*.passcode',
          '*.csvText',
          '*.buyerName',
          '*.buyer_name',
          '*.buyerGstin',
          '*.buyer_gstin',
          '*.gstin',
          '*.sellerGstin',
          '*.email',
          '*.password',
          '*.supabaseAnonKey',
          '*.supabaseServiceRoleKey'
        ],
        censor: '[REDACTED]'
      }
    },
    destination
  );
}

/**
 * Attaches X-Request-Id and emits zero-PII structured HTTP completion logs.
 */
export function requestObservabilityMiddleware({ logger }) {
  return (req, res, next) => {
    const incomingId = req.headers['x-request-id'];
    const requestId =
      typeof incomingId === 'string' && SAFE_REQUEST_ID_REGEX.test(incomingId.trim())
        ? incomingId.trim()
        : crypto.randomUUID();

    req.id = requestId;
    req.log = logger.child({ requestId });
    res.setHeader('X-Request-Id', requestId);

    const startNs = process.hrtime.bigint();
    res.on('finish', () => {
      const durationMs = Number(process.hrtime.bigint() - startNs) / 1e6;
      const logPayload = {
        requestId,
        method: req.method,
        path: sanitizePathForLog(req.originalUrl || req.url),
        statusCode: res.statusCode,
        durationMs: Math.round(durationMs * 100) / 100
      };

      if (res.statusCode >= 500) {
        logger.error(logPayload, 'http request failed');
      } else if (res.statusCode >= 400) {
        logger.warn(logPayload, 'http request rejected');
      } else {
        logger.info(logPayload, 'http request completed');
      }
    });

    next();
  };
}
