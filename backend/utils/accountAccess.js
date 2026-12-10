const { pool } = require("../config/db");
const { getSettings } = require("../models/platformModel");
const { companyLicenseLapsed } = require("../models/licenseModel");

const contact = (settings) =>
  settings.general.support_email ? `Contact support at ${settings.general.support_email}.` : "Contact support.";

const PENDING_APPROVAL_MESSAGE = "Your account is awaiting admin approval. You can sign in once it has been approved.";
const rejectedMessage = (settings) => `Your account registration was not approved. ${contact(settings)}`;

/**
 * Approval of self-registered accounts (users.approval_status). A team member follows their
 * owner: the owner's account must be approved too. Returns null when approved.
 */
const approvalProblem = (row, settings) => {
  if (row.approval_status === "rejected") {
    return { status: 403, code: "account_rejected", message: rejectedMessage(settings), event: "rejected_login" };
  }
  if (row.approval_status === "pending") {
    return { status: 403, code: "pending_approval", message: PENDING_APPROVAL_MESSAGE, event: null };
  }
  return null;
};

/** Effective approval status of a user row that joined its owner as `o` (the stricter of the two). */
const approvalStatusSql = (u = "u", o = "o") => `CASE
  WHEN COALESCE(${u}.approval_status, 'approved') = 'rejected' OR COALESCE(${o}.approval_status, 'approved') = 'rejected' THEN 'rejected'
  WHEN COALESCE(${u}.approval_status, 'approved') = 'pending' OR COALESCE(${o}.approval_status, 'approved') = 'pending' THEN 'pending'
  ELSE 'approved' END`;

/**
 * Why a business user may not use the app right now, or null when they may.
 * Shared by login and authMiddleware so both apply the same rules:
 * suspended by the Super Admin (self or company owner), deactivated by the owner,
 * not approved by the Super Admin (pending or rejected), company license lapsed (when
 * Settings › Auto-deactivation is on), and — at login only — an expired password.
 * `skipPending` lets login finish email verification before reporting a pending approval.
 */
const accessProblem = async (userId, { atLogin = false, skipPending = false } = {}) => {
  const { rows } = await pool.query(
    `SELECT COALESCE(u.owner_user_id, u.user_id) AS owner_id,
            (COALESCE(u.is_blocked, FALSE) OR COALESCE(o.is_blocked, FALSE)) AS is_blocked,
            COALESCE(u.is_active, TRUE) AS is_active,
            ${approvalStatusSql()} AS approval_status,
            (u.password_expiry_days IS NOT NULL AND COALESCE(u.password_changed_at, u.created_at)
               + (u.password_expiry_days || ' days')::interval < NOW()) AS password_expired
     FROM users u LEFT JOIN users o ON o.user_id = u.owner_user_id
     WHERE u.user_id = $1`,
    [userId]
  );
  const row = rows[0];
  if (!row) return { status: 401, message: "Account no longer exists", event: null };
  const settings = await getSettings();
  if (row.is_blocked) {
    return { status: 403, message: `This account has been suspended. ${contact(settings)}`, event: "suspended_login" };
  }
  const approval = approvalProblem(row, settings);
  if (approval && !(skipPending && approval.code === "pending_approval")) return approval;
  if (!row.is_active) {
    return { status: 403, message: "Your account has been deactivated. Contact the business owner.", event: null };
  }
  if (settings.license.auto_deactivate && (await companyLicenseLapsed(row.owner_id, settings.license.grace_period_days))) {
    return { status: 403, message: `Your company's license has expired. ${contact(settings)}`, event: "unlicensed_login" };
  }
  if (atLogin && row.password_expired) {
    return {
      status: 403,
      message: "Your password has expired. Use Forgot Password to set a new one.",
      event: "password_expired_login",
    };
  }
  return null;
};

module.exports = { accessProblem, approvalProblem, approvalStatusSql, PENDING_APPROVAL_MESSAGE };
