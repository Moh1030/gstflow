import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import { getEnvConfig } from './config/env.js';
import {
  createRateLimiters,
  createFailureLockoutMiddleware
} from './middleware/rateLimit.js';
import {
  createAuthMiddleware,
  createSecurityGuards
} from './middleware/auth.js';
import {
  createLogger,
  requestObservabilityMiddleware
} from './middleware/observability.js';
import { createSupabaseFoundationStore } from './db/supabaseFoundationStore.js';
import { createGstRouter } from './routes/gstRoutes.js';
import { createFoundationRouter } from './routes/foundationRoutes.js';
import { createPublicShareRouter } from './routes/shareRoutes.js';
import { createMailer } from './services/notifications/mailer.js';
import { createWhatsAppPlaceholderAdapter } from './services/notifications/whatsappNotifier.js';

export function createApp(options = {}) {
  const app = express();
  const env = options.env || getEnvConfig();
  if (
    (env.nodeEnv === 'production' || process.env.NODE_ENV === 'production') &&
    options.verifyToken !== undefined
  ) {
    throw new Error(
      'SECURITY_MISCONFIGURATION: Custom verifyToken override is forbidden when NODE_ENV=production.'
    );
  }
  const rawCors = options.corsOrigin || env.corsOrigins || env.corsOrigin || 'http://localhost:5173';
  const corsAllowlist = Array.isArray(rawCors)
    ? rawCors
    : String(rawCors)
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
  const logger = options.logger || createLogger({ level: env.logLevel });

  app.set('trust proxy', options.trustProxy ?? env.trustProxy ?? false);
  app.locals.logger = logger;
  app.use(
    helmet({
      contentSecurityPolicy: {
        useDefaults: false,
        directives: {
          defaultSrc: ["'none'"],
          frameAncestors: ["'none'"],
          baseUri: ["'none'"],
          formAction: ["'none'"]
        }
      },
      referrerPolicy: { policy: 'no-referrer' },
      crossOriginResourcePolicy: { policy: 'same-origin' }
    })
  );
  app.use(requestObservabilityMiddleware({ logger }));

  app.use(
    cors({
      origin(requestOrigin, callback) {
        if (!requestOrigin) return callback(null, true);
        if (corsAllowlist.includes(requestOrigin)) {
          return callback(null, true);
        }
        const err = new Error('Origin not allowed by CORS policy.');
        err.status = 403;
        err.code = 'CORS_ORIGIN_FORBIDDEN';
        return callback(err, false);
      },
      credentials: false,
      exposedHeaders: [
        'X-Request-Id',
        'X-Export-Id',
        'X-Export-Storage-Path',
        'X-Export-Checksum',
        'X-Rules-Version',
        'X-Run-Id'
      ]
    })
  );
  app.use(express.json({ limit: '15mb' }));

  const { apiLimiter, userLimiter, writeLimiter, shareLimiter } = createRateLimiters(
    options.rateLimit
  );
  const authLockout = createFailureLockoutMiddleware({
    maxFailures: options.lockoutMaxFailures ?? env.authLockoutMaxFailures ?? 10,
    windowMs:
      options.lockoutWindowMs ?? Number(env.authLockoutWindowSeconds || 900) * 1000
  });
  const shareLockout = createFailureLockoutMiddleware({
    maxFailures: options.lockoutMaxFailures ?? env.authLockoutMaxFailures ?? 10,
    windowMs:
      options.lockoutWindowMs ?? Number(env.authLockoutWindowSeconds || 900) * 1000
  });
  app.use('/api', apiLimiter);

  // Phase 1 stateless preparation routes
  app.use(
    '/api',
    createGstRouter({
      featureFlags: options.featureFlags,
      readinessCheck: options.readinessCheck
    })
  );

  // Phase 2 Stage 1 authenticated tenant, onboarding, storage, and audit routes
  const store = options.store || createSupabaseFoundationStore();
  const mailer = options.mailer || createMailer();
  const whatsappAdapter = options.whatsappAdapter || createWhatsAppPlaceholderAdapter();
  app.locals.mailer = mailer;
  app.locals.whatsappAdapter = whatsappAdapter;
  // Stage 7 token-authenticated read-only CA snapshot links (no Bearer JWT required)
  app.use('/api', createPublicShareRouter({ store, shareLimiter, shareLockout }));
  const authMiddleware = createAuthMiddleware({
    verifyToken: options.verifyToken,
    store
  });
  const securityGuards = createSecurityGuards({
    enforceMfaAndReauth: options.enforceMfaAndReauth ?? env.enforceMfaAndReauth,
    reauthMaxAgeSeconds: options.reauthMaxAgeSeconds ?? env.reauthMaxAgeSeconds ?? 300
  });
  app.use(
    '/api',
    createFoundationRouter({
      store,
      authMiddleware,
      authLockout,
      userLimiter,
      securityGuards,
      writeLimiter,
      mailer,
      whatsappAdapter,
      featureFlags: options.featureFlags
    })
  );

  app.use((err, req, res, _next) => {
    if (err?.code === 'CORS_ORIGIN_FORBIDDEN') {
      return res.status(403).json({
        ok: false,
        error: {
          code: 'CORS_ORIGIN_FORBIDDEN',
          message: 'Cross-origin request denied by allowlist.'
        }
      });
    }
    if (err?.code === 'LIMIT_FILE_SIZE') {
      return res.status(413).json({
        ok: false,
        error: {
          code: 'FILE_TOO_LARGE',
          message: 'Uploaded file exceeds the maximum allowed size.'
        }
      });
    }

    req.log?.error(
      {
        errCode: err?.code || 'INTERNAL_ERROR',
        statusCode: err?.status || 500
      },
      'Unhandled request error'
    );

    return res.status(500).json({
      ok: false,
      error: {
        code: 'INTERNAL_ERROR',
        message: 'Unexpected server error while handling request.'
      }
    });
  });

  return app;
}
