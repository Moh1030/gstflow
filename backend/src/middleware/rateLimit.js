import rateLimit from 'express-rate-limit';

export function createRateLimiters(options = {}) {
  const apiLimit = options.apiLimit ?? 120;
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

  const apiLimiter = rateLimit({
    windowMs,
    limit: apiLimit,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    handler
  });

  const writeLimiter = rateLimit({
    windowMs,
    limit: writeLimit,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    handler
  });

  const shareLimiter = rateLimit({
    windowMs,
    limit: shareLimit,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    keyGenerator: (req) => req.ip || 'unknown-ip',
    handler
  });

  return { apiLimiter, writeLimiter, shareLimiter };
}
