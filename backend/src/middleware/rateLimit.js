import rateLimit from 'express-rate-limit';

export function createRateLimiters(options = {}) {
  const apiLimit = options.apiLimit ?? 120;
  const userLimit = options.userLimit ?? 120;
  const writeLimit = options.writeLimit ?? 30;
  const shareLimit = options.shareLimit ?? 20;
  const windowMs = options.windowMs ?? 60 * 1000;

  const handler = (_req, res) => {
    res.status(429).json({
      ok: false,
      error: {
        code: 'RATE_LIMIT_EXCEEDED',
        message: 'Too many requests. Wait a minute and try again.'
      }
    });
  };

  // Per-IP baseline limiter
  const apiLimiter = rateLimit({
    windowMs,
    limit: apiLimit,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    keyGenerator: (req) => req.ip || 'unknown-ip',
    handler
  });

  // Per-user limiter for authenticated routes (falls back to IP when unauthenticated)
  const userLimiter = rateLimit({
    windowMs,
    limit: userLimit,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    keyGenerator: (req) => (req.user?.id ? `user:${req.user.id}` : `ip:${req.ip || 'unknown-ip'}`),
    handler
  });

  // Per-user / IP write limiter for state-changing endpoints
  const writeLimiter = rateLimit({
    windowMs,
    limit: writeLimit,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    keyGenerator: (req) => (req.user?.id ? `user:${req.user.id}` : `ip:${req.ip || 'unknown-ip'}`),
    handler
  });

  // Strict per-IP rate limiter for public /api/share/* endpoints
  const shareLimiter = rateLimit({
    windowMs,
    limit: shareLimit,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    keyGenerator: (req) => req.ip || 'unknown-ip',
    handler
  });

  return { apiLimiter, userLimiter, writeLimiter, shareLimiter };
}

/**
 * Temporary lockout guard on repeated auth, MFA, or share-passcode failures.
 */
export function createFailureLockoutMiddleware({
  maxFailures = 10,
  windowMs = 15 * 60 * 1000,
  keyFn = (req) => `${req.ip || 'unknown-ip'}:${req.baseUrl || ''}`
} = {}) {
  const attempts = new Map();

  function getActiveEntry(key, now) {
    const entry = attempts.get(key);
    if (!entry) return null;
    if (entry.lockedUntil && entry.lockedUntil <= now) {
      attempts.delete(key);
      return null;
    }
    if (!entry.lockedUntil && now - entry.firstFailureAt > windowMs) {
      attempts.delete(key);
      return null;
    }
    return entry;
  }

  return (req, res, next) => {
    const now = Date.now();
    const key = keyFn(req);
    const active = getActiveEntry(key, now);

    if (active?.lockedUntil && active.lockedUntil > now) {
      const retryAfterSec = Math.max(1, Math.ceil((active.lockedUntil - now) / 1000));
      res.setHeader('Retry-After', String(retryAfterSec));
      return res.status(429).json({
        ok: false,
        error: {
          code: 'ACCOUNT_LOCKED',
          message: `Too many failed verification attempts. Try again in ${retryAfterSec} seconds.`
        }
      });
    }

    res.on('finish', () => {
      const currNow = Date.now();
      if (res.statusCode >= 200 && res.statusCode < 300) {
        attempts.delete(key);
        return;
      }
      if (res.statusCode === 401 || res.statusCode === 403) {
        const cur = getActiveEntry(key, currNow) || {
          count: 0,
          firstFailureAt: currNow,
          lockedUntil: null
        };
        cur.count += 1;
        if (cur.count >= maxFailures) {
          cur.lockedUntil = currNow + windowMs;
        }
        attempts.set(key, cur);
      }
    });

    return next();
  };
}
