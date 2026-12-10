const blacklist = new Map();

const cleanupExpired = () => {
  const now = Date.now();
  for (const [token, expiresAt] of blacklist.entries()) {
    if (!expiresAt || expiresAt <= now) {
      blacklist.delete(token);
    }
  }
};

const addTokenToBlacklist = (token, exp) => {
  if (!token) return;
  const now = Date.now();
  const expiresAt = typeof exp === "number" ? exp * 1000 : now + 7 * 24 * 60 * 60 * 1000;
  if (expiresAt <= now) return;
  blacklist.set(token, expiresAt);
  cleanupExpired();
};

const isTokenBlacklisted = (token) => {
  if (!token) return false;
  cleanupExpired();
  return blacklist.has(token);
};

module.exports = {
  addTokenToBlacklist,
  isTokenBlacklisted,
};
