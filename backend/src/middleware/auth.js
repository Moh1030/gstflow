import { getEnvConfig, isSupabaseConfigured } from '../config/env.js';
import { createUserSupabaseClient } from '../db/supabaseClient.js';

export function createAuthMiddleware({ verifyToken } = {}) {
  if (process.env.NODE_ENV === 'production' && verifyToken !== undefined) {
    throw new Error(
      'SECURITY_MISCONFIGURATION: Custom verifyToken override is forbidden when NODE_ENV=production.'
    );
  }

  return async (req, res, next) => {
    const authHeader = req.headers.authorization || '';
    const match = authHeader.match(/^Bearer\s+(.+)$/i);
    if (!match) {
      return res.status(401).json({
        ok: false,
        error: {
          code: 'UNAUTHORIZED',
          message: 'Sign in required. Missing Bearer authorization token.'
        }
      });
    }

    const token = match[1].trim();
    if (!token) {
      return res.status(401).json({
        ok: false,
        error: {
          code: 'UNAUTHORIZED',
          message: 'Sign in required. Empty authorization token.'
        }
      });
    }

    try {
      let user = null;

      if (process.env.NODE_ENV !== 'production' && typeof verifyToken === 'function') {
        user = await verifyToken(token);
      } else {
        const env = getEnvConfig();
        if (!isSupabaseConfigured(env)) {
          return res.status(503).json({
            ok: false,
            error: {
              code: 'SUPABASE_NOT_CONFIGURED',
              message:
                'Supabase Auth is not configured in environment variables (SUPABASE_URL, SUPABASE_ANON_KEY).'
            }
          });
        }
        const client = createUserSupabaseClient(token, env);
        const { data, error } = await client.auth.getUser(token);
        if (error || !data?.user) {
          return res.status(401).json({
            ok: false,
            error: {
              code: 'INVALID_TOKEN',
              message: 'Session is invalid or expired. Sign in again.'
            }
          });
        }
        user = {
          id: data.user.id,
          email: data.user.email || '',
          isAdmin: Boolean(data.user.app_metadata?.is_admin)
        };
      }

      if (!user || !user.id) {
        return res.status(401).json({
          ok: false,
          error: {
            code: 'INVALID_TOKEN',
            message: 'Session is invalid or expired. Sign in again.'
          }
        });
      }

      req.user = user;
      req.accessToken = token;
      return next();
    } catch {
      return res.status(401).json({
        ok: false,
        error: {
          code: 'AUTH_ERROR',
          message: 'Could not verify authentication token.'
        }
      });
    }
  };
}
