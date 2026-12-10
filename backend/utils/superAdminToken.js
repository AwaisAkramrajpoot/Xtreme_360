const crypto = require("crypto");
const jwt = require("jsonwebtoken");

/**
 * Super Admin access tokens.
 *
 * They are signed with a key of their own (SUPER_ADMIN_JWT_SECRET, or one derived from JWT_SECRET)
 * and carry their own audience, so a normal user token can never pass Super Admin checks and a
 * Super Admin token can never pass the normal authMiddleware.
 */
const AUDIENCE = "xtreme-360-super-admin";
const ISSUER = "xtreme-360";
const TOKEN_TTL_SECONDS = 12 * 60 * 60; // 12 hours

const signingKey = () => {
  if (process.env.SUPER_ADMIN_JWT_SECRET) return process.env.SUPER_ADMIN_JWT_SECRET;
  if (!process.env.JWT_SECRET) throw new Error("JWT_SECRET is not configured");
  return crypto.createHmac("sha256", process.env.JWT_SECRET).update("super-admin-token-key").digest("hex");
};

/** `sessionId` is stored in super_admin_sessions; the token is only valid while that row is live. */
const signSuperAdminToken = ({ superAdminId, sessionId }) =>
  jwt.sign({ scope: "super_admin" }, signingKey(), {
    subject: String(superAdminId),
    jwtid: sessionId,
    audience: AUDIENCE,
    issuer: ISSUER,
    expiresIn: TOKEN_TTL_SECONDS,
    algorithm: "HS256",
  });

/** Throws on a bad signature, wrong audience/issuer or expiry. */
const verifySuperAdminToken = (token) =>
  jwt.verify(token, signingKey(), { audience: AUDIENCE, issuer: ISSUER, algorithms: ["HS256"] });

module.exports = {
  TOKEN_TTL_SECONDS,
  signSuperAdminToken,
  verifySuperAdminToken,
};
