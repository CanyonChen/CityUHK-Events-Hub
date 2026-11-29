'use strict';

/**
 * Set baseline HTTP security response headers without external dependencies.
 */
function securityHeaders(req, res, next) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  next();
}

/**
 * Create a lightweight fixed-window in-memory rate limiter.
 * Disabled (no-op pass-through) when `max <= 0` so local benchmarks and
 * concurrent acceptance suites from loopback are never throttled unless enabled.
 */
function createRateLimiter({
  windowMs = 60000,
  max = 0,
  maxKeys = 10000,
  keyGenerator = (req) => req.ip || req.socket?.remoteAddress || 'unknown',
  skip = () => false,
  now = () => Date.now(),
} = {}) {
  const parsedMax = Number(max);
  if (!Number.isFinite(parsedMax) || parsedMax <= 0) {
    const noop = (req, res, next) => next();
    noop.reset = () => {};
    return noop;
  }

  const limit = Math.floor(parsedMax);
  const windowSize = Math.max(1, Number(windowMs) || 60000);
  const hits = new Map();
  let lastSweep = now();

  function sweep(currentTime) {
    if (currentTime - lastSweep < windowSize && hits.size < maxKeys) return;
    for (const [k, entry] of hits) {
      if (currentTime >= entry.resetAt) hits.delete(k);
    }
    lastSweep = currentTime;
    while (hits.size >= maxKeys) {
      const oldestKey = hits.keys().next().value;
      if (oldestKey === undefined) break;
      hits.delete(oldestKey);
    }
  }

  function rateLimiter(req, res, next) {
    if (skip(req)) return next();

    const currentTime = now();
    sweep(currentTime);

    const key = String(keyGenerator(req) || 'unknown');
    let entry = hits.get(key);
    if (!entry || currentTime >= entry.resetAt) {
      if (entry) hits.delete(key);
      entry = { count: 0, resetAt: currentTime + windowSize };
      hits.set(key, entry);
    }

    entry.count += 1;
    const remaining = Math.max(0, limit - entry.count);
    const resetEpochSeconds = Math.ceil(entry.resetAt / 1000);

    res.setHeader('X-RateLimit-Limit', String(limit));
    res.setHeader('X-RateLimit-Remaining', String(remaining));
    res.setHeader('X-RateLimit-Reset', String(resetEpochSeconds));

    if (entry.count > limit) {
      const retryAfterSeconds = Math.max(1, Math.ceil((entry.resetAt - currentTime) / 1000));
      res.setHeader('Retry-After', String(retryAfterSeconds));
      const body = {
        code: 'RATE_LIMITED',
        message: 'Too many requests, please try again later',
      };
      if (req.requestId) body.request_id = req.requestId;
      return res.status(429).json(body);
    }

    return next();
  }

  rateLimiter.reset = () => {
    hits.clear();
    lastSweep = now();
  };

  return rateLimiter;
}

module.exports = { securityHeaders, createRateLimiter };
