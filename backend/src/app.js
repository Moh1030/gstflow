import express from 'express';
import cors from 'cors';
import { getEnvConfig } from './config/env.js';
import { createRateLimiters } from './middleware/rateLimit.js';
import { createAuthMiddleware } from './middleware/auth.js';
import { createSupabaseFoundationStore } from './db/supabaseFoundationStore.js';
import { createGstRouter } from './routes/gstRoutes.js';
import { createFoundationRouter } from './routes/foundationRoutes.js';
import { createPublicShareRouter } from './routes/shareRoutes.js';
import { createMailer } from './services/notifications/mailer.js';
import { createWhatsAppPlaceholderAdapter } from './services/notifications/whatsappNotifier.js';

export function createApp(options = {}) {
  const app = express();
  const env = getEnvConfig();
  const corsOrigin = options.corsOrigin || env.corsOrigin;

  app.use(
    cors({
      origin: corsOrigin,
      credentials: false
    })
  );
  app.use(express.json({ limit: '15mb' }));

  const { apiLimiter, writeLimiter } = createRateLimiters(options.rateLimit);
  app.use('/api', apiLimiter);

  // Phase 1 stateless preparation routes
  app.use('/api', createGstRouter({ featureFlags: options.featureFlags }));

  // Phase 2 Stage 1 authenticated tenant, onboarding, storage, and audit routes
  const store = options.store || createSupabaseFoundationStore();
  const mailer = options.mailer || createMailer();
  const whatsappAdapter = options.whatsappAdapter || createWhatsAppPlaceholderAdapter();
  app.locals.mailer = mailer;
  app.locals.whatsappAdapter = whatsappAdapter;
  // Stage 7 token-authenticated read-only CA snapshot links (no Bearer JWT required)
  app.use('/api', createPublicShareRouter({ store }));
  const authMiddleware = createAuthMiddleware({ verifyToken: options.verifyToken });
  app.use(
    '/api',
    createFoundationRouter({
      store,
      authMiddleware,
      writeLimiter,
      mailer,
      whatsappAdapter,
      featureFlags: options.featureFlags
    })
  );

  app.use((err, _req, res, _next) => {
    if (err?.code === 'LIMIT_FILE_SIZE') {
      return res.status(413).json({
        ok: false,
        error: {
          code: 'FILE_TOO_LARGE',
          message: 'Uploaded file exceeds the maximum allowed size.'
        }
      });
    }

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
