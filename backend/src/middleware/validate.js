export function validateBody(schema) {
  return (req, res, next) => {
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      const first = parsed.error.issues[0];
      return res.status(400).json({
        ok: false,
        error: {
          code: 'VALIDATION_ERROR',
          message: first?.message || 'Invalid request payload.',
          fieldErrors: parsed.error.issues.map((i) => ({
            path: i.path.join('.'),
            message: i.message
          }))
        }
      });
    }
    req.body = parsed.data;
    return next();
  };
}

export function validateParams(schema) {
  return (req, res, next) => {
    const parsed = schema.safeParse(req.params);
    if (!parsed.success) {
      const first = parsed.error.issues[0];
      return res.status(400).json({
        ok: false,
        error: {
          code: 'VALIDATION_ERROR',
          message: first?.message || 'Invalid route parameters.'
        }
      });
    }
    req.params = parsed.data;
    return next();
  };
}

export function validateQuery(schema) {
  return (req, res, next) => {
    const parsed = schema.safeParse(req.query);
    if (!parsed.success) {
      const first = parsed.error.issues[0];
      return res.status(400).json({
        ok: false,
        error: {
          code: 'VALIDATION_ERROR',
          message: first?.message || 'Invalid query parameters.'
        }
      });
    }
    req.query = parsed.data;
    return next();
  };
}
