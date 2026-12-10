const { pool } = require("../config/db");

/**
 * Platform-wide settings managed from the Super Admin panel (one JSONB row), and the security
 * event log (failed / locked / suspended sign-ins) that feeds "Security Alerts".
 */

const DEFAULT_SETTINGS = {
  general: {
    system_name: "Xtreme 360",
    support_email: "",
    time_zone: "Asia/Karachi",
    date_format: "DD/MM/YYYY",
  },
  auth: {
    login_method: "email_password",
    lockout_threshold: 5, // failed sign-ins before an account is locked for 15 minutes
    session_timeout_minutes: 30, // Super Admin idle timeout
  },
  license: {
    duration_months: 12,
    grace_period_days: 7,
    expiry_warning_days: 14,
    auto_deactivate: false,
    renewal_rule: "manual", // manual | automatic (renew when a linked payment is verified)
  },
  notifications: {
    email: false,
    license_expiry: false,
    payment_reminders: false,
    security_alerts: false,
  },
};

const DATE_FORMATS = ["DD/MM/YYYY", "MM/DD/YYYY", "YYYY-MM-DD"];
const LOGIN_METHODS = ["email_password"];
const RENEWAL_RULES = ["manual", "automatic"];
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const createPlatformTables = async () => {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS platform_settings (
      id INTEGER PRIMARY KEY DEFAULT 1 CHECK (id = 1),
      data JSONB NOT NULL DEFAULT '{}'::jsonb,
      updated_at TIMESTAMP DEFAULT NOW()
    );
  `);
  await pool.query(`INSERT INTO platform_settings (id) VALUES (1) ON CONFLICT (id) DO NOTHING`);
  // "Today" in the platform time zone (Settings › General), independent of the database server's
  // own zone. Used for license expiry, payment dates and reports.
  await pool.query(`
    CREATE OR REPLACE FUNCTION platform_today() RETURNS date LANGUAGE sql STABLE AS $$
      SELECT (NOW() AT TIME ZONE COALESCE(
        (SELECT data->'general'->>'time_zone' FROM platform_settings WHERE id = 1), 'Asia/Karachi'))::date
    $$;
  `);
  await pool.query(`
    CREATE TABLE IF NOT EXISTS security_events (
      id SERIAL PRIMARY KEY,
      type VARCHAR(40) NOT NULL,
      email VARCHAR(160),
      user_id VARCHAR(36),
      ip VARCHAR(64),
      detail TEXT,
      created_at TIMESTAMP NOT NULL DEFAULT NOW()
    );
  `);
  await pool.query(`CREATE INDEX IF NOT EXISTS idx_security_events_created ON security_events (created_at DESC)`);
};

const mergeSettings = (stored) => {
  const out = {};
  for (const [section, defaults] of Object.entries(DEFAULT_SETTINGS)) {
    out[section] = { ...defaults, ...((stored && stored[section]) || {}) };
  }
  return out;
};

// Read on every authenticated request, so cache briefly (other instances pick changes up within 30s).
let cache = { at: 0, value: null };
const CACHE_MS = 30 * 1000;

const getSettings = async () => {
  if (cache.value && Date.now() - cache.at < CACHE_MS) return cache.value;
  const { rows } = await pool.query(`SELECT data FROM platform_settings WHERE id = 1`);
  cache = { at: Date.now(), value: mergeSettings(rows[0]?.data) };
  return cache.value;
};

const isValidTimeZone = (tz) => {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
};

const intIn = (value, min, max) => {
  const n = Number(value);
  return Number.isInteger(n) && n >= min && n <= max ? n : null;
};

/** Validates one section's patch; returns { value, errors }. Unknown keys are ignored. */
const validateSection = (section, patch, current) => {
  const errors = {};
  const next = { ...current };
  const has = (key) => Object.prototype.hasOwnProperty.call(patch, key);
  const bool = (key) => {
    if (!has(key)) return;
    if (typeof patch[key] !== "boolean") errors[key] = "Must be true or false";
    else next[key] = patch[key];
  };
  const int = (key, min, max, label) => {
    if (!has(key)) return;
    const n = intIn(patch[key], min, max);
    if (n === null) errors[key] = `${label} must be a whole number from ${min} to ${max}`;
    else next[key] = n;
  };

  if (section === "general") {
    if (has("system_name")) {
      const v = String(patch.system_name || "").trim();
      if (!v || v.length > 80) errors.system_name = "System name is required (max 80 characters)";
      else next.system_name = v;
    }
    if (has("support_email")) {
      const v = String(patch.support_email || "").trim().toLowerCase();
      if (v && !EMAIL_RE.test(v)) errors.support_email = "Enter a valid email";
      else next.support_email = v;
    }
    if (has("time_zone")) {
      const v = String(patch.time_zone || "").trim();
      if (!isValidTimeZone(v)) errors.time_zone = "Unknown time zone";
      else next.time_zone = v;
    }
    if (has("date_format")) {
      if (!DATE_FORMATS.includes(patch.date_format)) errors.date_format = `Use ${DATE_FORMATS.join(", ")}`;
      else next.date_format = patch.date_format;
    }
  } else if (section === "auth") {
    if (has("login_method")) {
      if (!LOGIN_METHODS.includes(patch.login_method)) errors.login_method = "Unsupported login method";
      else next.login_method = patch.login_method;
    }
    int("lockout_threshold", 3, 20, "Lockout threshold");
    int("session_timeout_minutes", 5, 1440, "Session timeout");
  } else if (section === "license") {
    int("duration_months", 1, 60, "License duration");
    int("grace_period_days", 0, 90, "Grace period");
    int("expiry_warning_days", 1, 90, "Expiry warning");
    bool("auto_deactivate");
    if (has("renewal_rule")) {
      if (!RENEWAL_RULES.includes(patch.renewal_rule)) errors.renewal_rule = "Choose manual or automatic";
      else next.renewal_rule = patch.renewal_rule;
    }
  } else if (section === "notifications") {
    ["email", "license_expiry", "payment_reminders", "security_alerts"].forEach(bool);
  } else {
    errors.section = "Unknown settings section";
  }
  return { value: next, errors };
};

/** Saves one section under a row lock so concurrent saves of other sections are kept. */
const updateSettingsSection = async (section, patch) => {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const { rows } = await client.query(`SELECT data FROM platform_settings WHERE id = 1 FOR UPDATE`);
    const merged = mergeSettings(rows[0]?.data);
    const { value, errors } = validateSection(section, patch || {}, merged[section] || {});
    if (Object.keys(errors).length) {
      await client.query("ROLLBACK");
      return { errors };
    }
    const data = { ...(rows[0]?.data || {}), [section]: value };
    await client.query(`UPDATE platform_settings SET data = $1::jsonb, updated_at = NOW() WHERE id = 1`, [
      JSON.stringify(data),
    ]);
    await client.query("COMMIT");
    cache = { at: 0, value: null };
    return { settings: await getSettings() };
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
};

/** YYYY-MM-DD for today in the platform time zone (matches platform_today() in SQL). */
const platformToday = async () => {
  const { general } = await getSettings();
  try {
    return new Intl.DateTimeFormat("en-CA", { timeZone: general.time_zone }).format(new Date());
  } catch {
    return new Date().toLocaleDateString("en-CA");
  }
};

/* ---------------- security events ---------------- */

const recordSecurityEvent = async ({ type, email, userId, ip, detail }) => {
  try {
    await pool.query(
      `INSERT INTO security_events (type, email, user_id, ip, detail) VALUES ($1, $2, $3, $4, $5)`,
      [type, email || null, userId || null, ip || null, detail || null]
    );
  } catch (error) {
    console.error("security event not recorded:", error.message); // never block sign-in on logging
  }
};

module.exports = {
  DEFAULT_SETTINGS,
  DATE_FORMATS,
  RENEWAL_RULES,
  createPlatformTables,
  getSettings,
  platformToday,
  updateSettingsSection,
  recordSecurityEvent,
};
