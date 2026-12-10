const { pool } = require("../config/db");
const { getSettings } = require("../models/platformModel");
const { sendNotificationEmail } = require("./emailService");

/**
 * Emails driven by Super Admin › Settings › Notification Settings ("Email Notifications" is the
 * master switch):
 * - Security Alerts      → every active Super Admin, when an account gets locked.
 * - License Expiry Alerts→ a daily digest to Super Admins of licenses inside the warning window.
 * - Payment Reminders    → the company (business email), once per license entering the warning
 *                          window, asking for the renewal payment.
 * Sending never blocks or fails a request; errors are logged.
 */
const smtpConfigured = () => Boolean(process.env.SMTP_HOST && process.env.SMTP_FROM);

const adminEmails = async () =>
  (await pool.query(`SELECT email FROM super_admins WHERE is_active = TRUE`)).rows.map((r) => r.email);

const safeSend = async (message) => {
  try {
    await sendNotificationEmail(message);
    return true;
  } catch (error) {
    console.error("notification email failed:", error.message);
    return false;
  }
};

const notifySecurityAlert = ({ email, detail }) => {
  (async () => {
    const settings = await getSettings();
    if (!smtpConfigured() || !settings.notifications.email || !settings.notifications.security_alerts) return;
    const to = await adminEmails();
    if (!to.length) return;
    await safeSend({
      to: to.join(","),
      subject: `${settings.general.system_name}: security alert`,
      text: `${detail} (${email}) at ${new Date().toISOString()}.`,
    });
  })().catch((error) => console.error("security alert failed:", error.message));
};

/**
 * Tells a self-registered user their account was approved or rejected. Transactional (like the
 * OTP emails), so it only needs SMTP; it never contains credentials and never blocks the request.
 */
const notifyAccountReview = ({ email, name, approved, reason }) => {
  (async () => {
    if (!smtpConfigured() || !email) return;
    const settings = await getSettings();
    const system = settings.general.system_name || "Xtreme 360";
    const hi = `Hi ${name || "there"},`;
    const text = approved
      ? `${hi} your ${system} account has been approved. You can now sign in with the email and password you registered with.`
      : `${hi} your ${system} account registration was not approved.${reason ? ` Reason: ${reason}.` : ""}${
          settings.general.support_email ? ` Contact ${settings.general.support_email} if you have questions.` : ""
        }`;
    const escape = (v) => String(v).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
    await safeSend({
      to: email,
      subject: approved ? `${system}: your account is approved` : `${system}: account registration update`,
      text,
      html: `<p>${escape(text)}</p>`,
    });
  })().catch((error) => console.error("account review email failed:", error.message));
};

const todayKey = () => new Date().toISOString().slice(0, 10);

const runNotificationJobs = async () => {
  const settings = await getSettings();
  if (!smtpConfigured() || !settings.notifications.email) return;
  const warn = settings.license.expiry_warning_days;
  const name = settings.general.system_name;

  if (settings.notifications.payment_reminders) {
    const { rows } = await pool.query(
      `SELECT l.id, l.license_key, TO_CHAR(l.expires_at, 'YYYY-MM-DD') AS expires_at, b.name, b.email
       FROM licenses l JOIN businesses b ON b.id = l.business_id
       WHERE l.revoked_at IS NULL AND (l.user_id IS NOT NULL OR l.device_id IS NOT NULL)
         AND l.expiry_alert_sent_at IS NULL
         AND l.expires_at BETWEEN platform_today() AND platform_today() + $1::int
       LIMIT 200`,
      [warn]
    );
    for (const l of rows) {
      const sent = await safeSend({
        to: l.email,
        subject: `${name}: license renewal due`,
        text: `Hello ${l.name}, your ${name} license ${l.license_key} expires on ${l.expires_at}. Please make the renewal payment to keep using the app.`,
      });
      if (sent) await pool.query(`UPDATE licenses SET expiry_alert_sent_at = NOW() WHERE id = $1`, [l.id]);
    }
  }

  if (settings.notifications.license_expiry) {
    const { rows: state } = await pool.query(`SELECT data->>'_last_expiry_digest' AS last FROM platform_settings WHERE id = 1`);
    if (state[0]?.last !== todayKey()) {
      const { rows } = await pool.query(
        `SELECT l.license_key, TO_CHAR(l.expires_at, 'YYYY-MM-DD') AS expires_at, b.name
         FROM licenses l JOIN businesses b ON b.id = l.business_id
         WHERE l.revoked_at IS NULL AND (l.user_id IS NOT NULL OR l.device_id IS NOT NULL)
           AND l.expires_at BETWEEN platform_today() AND platform_today() + $1::int
         ORDER BY l.expires_at LIMIT 100`,
        [warn]
      );
      const to = await adminEmails();
      if (rows.length && to.length) {
        await safeSend({
          to: to.join(","),
          subject: `${name}: ${rows.length} license(s) expiring within ${warn} days`,
          text: rows.map((r) => `${r.name} — ${r.license_key} — expires ${r.expires_at}`).join("\n"),
        });
      }
      await pool.query(
        `UPDATE platform_settings SET data = jsonb_set(data, '{_last_expiry_digest}', to_jsonb($1::text)) WHERE id = 1`,
        [todayKey()]
      );
    }
  }
};

/** Runs the jobs a minute after start and then hourly. */
const startNotificationScheduler = () => {
  const run = () => runNotificationJobs().catch((error) => console.error("notification jobs failed:", error.message));
  setTimeout(run, 60 * 1000).unref();
  setInterval(run, 60 * 60 * 1000).unref();
};

module.exports = { notifySecurityAlert, notifyAccountReview, runNotificationJobs, startNotificationScheduler };
