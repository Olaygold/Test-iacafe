
// API/middleware/ratelimit.js

/**
 * Rate limiter that works before or after auth
 * Uses API key from multiple sources
 */
module.exports = function limiter({ windowMs = 60_000, limit = 60 } = {}) {
  const buckets = new Map();

  // Cleanup old entries every 5 minutes
  setInterval(() => {
    const now = Date.now();
    for (const [key, data] of buckets.entries()) {
      if (now > data.reset + 60000) {
        buckets.delete(key);
      }
    }
  }, 300000).unref();

  return (req, res, next) => {
    // Get identifier - try multiple sources
    let identifier = req.api?.keyId || // After auth ran
                     req.headers.authorization ||
                     req.headers['x-api-key'] ||
                     req.headers['api-key'] ||
                     req.ip ||
                     'anonymous';

    const now = Date.now();
    identifier=require('crypto').createHash('sha256').update(String(identifier)).digest('hex');
    let bucket = buckets.get(identifier);

    if (!bucket || now > bucket.reset) {
      bucket = { count: 0, reset: now + windowMs };
    }

    bucket.count++;
    buckets.set(identifier, bucket);

    // Set headers
    const remaining = Math.max(0, limit - bucket.count);
    res.setHeader('X-RateLimit-Limit', String(limit));
    res.setHeader('X-RateLimit-Remaining', String(remaining));
    res.setHeader('X-RateLimit-Reset', String(Math.floor(bucket.reset / 1000)));

    if (bucket.count > limit) {
      const retryAfter = Math.ceil((bucket.reset - now) / 1000);
      res.setHeader('Retry-After', String(retryAfter));

      return res.status(429).json({
        success: false,
        error: {
          code: 'rate_limited',
          message: 'Too many requests'
        },
        retry_after: retryAfter
      });
    }

    next();
  };
};
