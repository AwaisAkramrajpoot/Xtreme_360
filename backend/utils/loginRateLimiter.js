/**
 * Small in-memory limiter for failed sign-ins: after `maxFailures` failures for the same key
 * within `windowMs`, further attempts are refused until the window passes. A success clears it.
 */
const createLoginRateLimiter = ({ maxFailures = 5, windowMs = 15 * 60 * 1000 } = {}) => {
  const failures = new Map(); // key -> { count, firstAt }

  const entry = (key) => {
    const value = failures.get(key);
    if (value && Date.now() - value.firstAt > windowMs) {
      failures.delete(key);
      return null;
    }
    return value || null;
  };

  return {
    /** Seconds until the key may try again, or 0 when it is allowed now. `limit` overrides maxFailures. */
    retryAfter(key, limit = maxFailures) {
      const value = entry(key);
      if (!value || value.count < limit) return 0;
      return Math.ceil((value.firstAt + windowMs - Date.now()) / 1000);
    },
    fail(key) {
      const value = entry(key);
      if (value) value.count += 1;
      else failures.set(key, { count: 1, firstAt: Date.now() });
      if (failures.size > 10000) {
        for (const k of failures.keys()) if (!entry(k)) failures.delete(k);
      }
    },
    reset(key) {
      failures.delete(key);
    },
  };
};

module.exports = { createLoginRateLimiter };
