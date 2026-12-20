import crypto from 'node:crypto';
import { getEnvConfig, isSupabaseConfigured } from '../config/env.js';
import { createUserSupabaseClient } from '../db/supabaseClient.js';

function decodeJwtPayload(token) {
  try {
    const parts = String(token || '').split('.');
    if (parts.length !== 3) return null;
    const raw = Buffer.from(parts[1], 'base64url').toString('utf8');
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

function hashSessionKey(rawKey) {
  return crypto.createHash('sha256').update(String(rawKey || '')).digest('hex');
}

function extractClientIpHash(req) {
  const ip = req.ip || req.socket?.remoteAddress || '';
  if (!ip) return null;
  return crypto.createHash('sha256').update(`session-ip|${ip}`).digest('hex');
}

function extractUaHash(req) {
  const ua = req.get('user-agent') || '';
  if (!ua) return null;
  return crypto.createHash('sha256').update(`session-ua|${ua}`).digest('hex');
}

function createAuthError(status, code, message) {
  const err = new Error(message);
  err.status = status;
  err.code = code;
  return err;
}

/**
 * Enforces TOTP MFA (AAL2) for owners and CAs, and recent re-authentication
 * for high-impact operations (approve, create share link, delete-my-data, role change).
 */
export function createSecurityGuards({
  enforceMfaAndReauth = false,
  reauthMaxAgeSeconds = 300
} = {}) {
  function isEnforced() {
    return process.env.NODE_ENV === 'production' || Boolean(enforceMfaAndReauth);
  }

  return {
    isEnforced,
    assertMfaForRole(user, role) {
      if (!isEnforced()) return;
      if (role !== 'owner' && role !== 'ca_readonly') return;

      const aal = user?.aal || 'aal1';
      if (aal !== 'aal2') {
        throw createAuthError(
          403,
          'MFA_REQUIRED',
          'TOTP two-factor authentication (AAL2) is required for owner and CA accounts.'
        );
      }

      if (Array.isArray(user?.amr) && user.amr.length > 0) {
        const hasTotp = user.amr.some(
          (entry) => (typeof entry === 'string' ? entry : entry?.method) === 'totp'
        );
        if (!hasTotp) {
          throw createAuthError(
            403,
            'MFA_REQUIRED',
            'Verified TOTP MFA factor is required for owner and CA accounts.'
          );
        }
      }
    },

    assertRecentReauth(user) {
      if (!isEnforced()) return;

      const rawTime = user?.reauthAt ?? user?.authTime ?? user?.iatMs ?? null;
      const authMs =
        typeof rawTime === 'number'
          ? rawTime > 1e12
            ? rawTime
            : rawTime * 1000
          : rawTime
            ? new Date(rawTime).getTime()
            : NaN;

      if (!Number.isFinite(authMs) || Date.now() - authMs > reauthMaxAgeSeconds * 1000) {
        throw createAuthError(
          403,
          'REAUTH_REQUIRED',
          `Recent re-authentication within ${reauthMaxAgeSeconds} seconds is required for this sensitive action.`
        );
      }
    }
  };
}

export function createAuthMiddleware({ verifyToken, store = null } = {}) {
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
        const jwtClaims = decodeJwtPayload(token) || {};
        user = {
          id: data.user.id,
          email: data.user.email || '',
          isAdmin: Boolean(data.user.app_metadata?.is_admin),
          aal: jwtClaims.aal || 'aal1',
          amr: jwtClaims.amr || [],
          sessionId: jwtClaims.session_id || null,
          iatMs: jwtClaims.iat ? Number(jwtClaims.iat) * 1000 : null,
          authTime: jwtClaims.auth_time ? Number(jwtClaims.auth_time) * 1000 : null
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

      const sessionKeyHash = hashSessionKey(user.sessionId || `${user.id}:${token}`);
      if (store && typeof store.touchAndCheckSession === 'function') {
        const sessionCheck = await store.touchAndCheckSession({
          userId: user.id,
          sessionKeyHash,
          aal: user.aal || 'aal1',
          tokenIssuedAtMs: user.iatMs || user.authTime || null,
          ipHash: extractClientIpHash(req),
          userAgentHash: extractUaHash(req),
          accessToken: token
        });
        if (!sessionCheck?.allowed) {
          return res.status(401).json({
            ok: false,
            error: {
              code: 'SESSION_REVOKED',
              message: 'This session has been signed out everywhere. Please sign in again.'
            }
          });
        }
      }

      req.user = user;
      req.accessToken = token;
      req.sessionKeyHash = sessionKeyHash;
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
