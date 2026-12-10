const jwt = require("jsonwebtoken");
const { pool } = require("../config/db");
const { sendError } = require("../utils/response");
const { isTokenBlacklisted } = require("../utils/tokenBlacklist");
const { requiredRole, hasRole } = require("../utils/permissions");
const { getSettings } = require("../models/platformModel");
const { companyLicenseLapsed } = require("../models/licenseModel");
const { approvalProblem, approvalStatusSql } = require("../utils/accountAccess");

/**
 * Verifies the Bearer token, then resolves who is acting and whose data they act on:
 * - req.user.id      → the business owner's user_id (all data is scoped by this)
 * - req.user.actorId → the signed-in person (owner or team member)
 * - req.user.role    → "owner" | "manager" | "staff"
 * Finally enforces the role rules in utils/permissions for this route and method.
 */
const authMiddleware = async (req, res, next) => {
  const authHeader = req.headers.authorization || "";
  const token = authHeader.startsWith("Bearer ") ? authHeader.slice(7) : null;

  if (!token) {
    return sendError(res, { statusCode: 401, message: "Unauthorized" });
  }

  if (isTokenBlacklisted(token)) {
    return sendError(res, { statusCode: 401, message: "Invalid or expired token" });
  }

  let decoded;
  try {
    decoded = jwt.verify(token, process.env.JWT_SECRET);
  } catch (error) {
    return sendError(res, { statusCode: 401, message: "Invalid or expired token" });
  }

  try {
    // is_blocked is set by the Super Admin; blocking an owner suspends their whole team too.
    const { rows } = await pool.query(
      `SELECT u.user_id, u.owner_user_id, COALESCE(u.role, 'owner') AS role, COALESCE(u.is_active, TRUE) AS is_active,
              (COALESCE(u.is_blocked, FALSE) OR COALESCE(o.is_blocked, FALSE)) AS is_blocked,
              ${approvalStatusSql()} AS approval_status
       FROM users u LEFT JOIN users o ON o.user_id = u.owner_user_id
       WHERE u.user_id = $1`,
      [decoded.id]
    );
    const actor = rows[0];
    if (!actor) return sendError(res, { statusCode: 401, message: "Account no longer exists" });
    if (actor.is_blocked) return sendError(res, { statusCode: 401, message: "This account has been suspended. Contact support." });
    if (!actor.is_active) return sendError(res, { statusCode: 401, message: "Your account has been deactivated. Contact the business owner." });

    // Settings › Auto-deactivation: companies whose licenses have all lapsed (past the grace period).
    const settings = await getSettings();

    // Self-registered accounts need Super Admin approval; a pending or rejected account never gets
    // through, even with a token issued before its status changed. 401 makes the clients sign out.
    const approval = approvalProblem(actor, settings);
    if (approval) return sendError(res, { statusCode: 401, message: approval.message, data: { code: approval.code } });
    if (
      settings.license.auto_deactivate &&
      (await companyLicenseLapsed(actor.owner_user_id || actor.user_id, settings.license.grace_period_days))
    ) {
      const contact = settings.general.support_email ? ` Contact support at ${settings.general.support_email}.` : " Contact support.";
      return sendError(res, { statusCode: 401, message: `Your company's license has expired.${contact}` });
    }

    // "Last active" for the Super Admin panel; written at most every two minutes per user.
    pool
      .query(
        `UPDATE users SET last_seen_at = NOW()
         WHERE user_id = $1 AND (last_seen_at IS NULL OR last_seen_at < NOW() - INTERVAL '2 minutes')`,
        [actor.user_id]
      )
      .catch(() => undefined);

    const role = actor.owner_user_id ? actor.role : "owner";
    req.user = { ...decoded, id: actor.owner_user_id || actor.user_id, actorId: actor.user_id, role };
    req.token = token;

    const path = `${req.baseUrl || ""}${req.path || ""}`.replace(/\/+$/, "") || "/";
    const needed = requiredRole(path, req.method);
    if (!hasRole(role, needed)) {
      return sendError(res, {
        statusCode: 403,
        message: `Your role (${role}) doesn't have permission for this. Ask the business owner for access.`,
      });
    }
    return next();
  } catch (error) {
    return sendError(res, { statusCode: 500, message: error.message || "Authorization failed" });
  }
};

module.exports = authMiddleware;
