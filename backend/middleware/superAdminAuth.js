const { verifySuperAdminToken } = require("../utils/superAdminToken");
const { findActiveSession } = require("../models/superAdminModel");
const { getSettings } = require("../models/platformModel");
const { sendError } = require("../utils/response");

/**
 * Guards every /api/super-admin route except login.
 * The token must be a Super Admin token (own key + audience) AND its session row must still be
 * live and not idle past Settings › Session Timeout — so logout, "sign out everywhere", a password
 * change and inactivity take effect immediately.
 * Sets req.superAdmin = { id, email, name, sessionId }.
 */
const superAdminAuth = async (req, res, next) => {
  const header = req.headers.authorization || "";
  const token = header.startsWith("Bearer ") ? header.slice(7).trim() : "";
  if (!token) return sendError(res, { statusCode: 401, message: "Super Admin sign-in required" });

  let claims;
  try {
    claims = verifySuperAdminToken(token);
  } catch (error) {
    const expired = error && error.name === "TokenExpiredError";
    return sendError(res, {
      statusCode: 401,
      message: expired ? "Your Super Admin session has expired. Please sign in again." : "Invalid Super Admin token",
    });
  }
  if (claims.scope !== "super_admin" || !claims.jti || !claims.sub) {
    return sendError(res, { statusCode: 401, message: "Invalid Super Admin token" });
  }

  try {
    const settings = await getSettings();
    const session = await findActiveSession({
      sessionId: claims.jti,
      superAdminId: Number(claims.sub),
      idleMinutes: settings.auth.session_timeout_minutes,
    });
    if (!session) {
      return sendError(res, { statusCode: 401, message: "Your Super Admin session has ended. Please sign in again." });
    }
    if (session.idle) {
      return sendError(res, { statusCode: 401, message: "You were signed out after a period of inactivity." });
    }
    req.superAdmin = {
      id: session.id,
      email: session.email,
      name: session.name,
      isPrimary: session.is_primary,
      sessionId: session.session_id,
    };
    return next();
  } catch (error) {
    return sendError(res, { statusCode: 500, message: error.message || "Authorization failed" });
  }
};

module.exports = superAdminAuth;
