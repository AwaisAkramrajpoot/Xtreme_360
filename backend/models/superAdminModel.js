const crypto = require("crypto");
const bcrypt = require("bcryptjs");
const { pool } = require("../config/db");

/**
 * Super Admin accounts live in their own table, apart from `users`: they own no business data
 * and must never be reachable through the normal login. The account is managed from the backend
 * environment (SUPER_ADMIN_EMAIL / SUPER_ADMIN_PASSWORD) and synced on every server start.
 */
const MIN_PASSWORD_LENGTH = 12;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const createSuperAdminTables = async () => {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS super_admins (
      id SERIAL PRIMARY KEY,
      email VARCHAR(160) UNIQUE NOT NULL,
      name VARCHAR(120) NOT NULL DEFAULT 'Super Admin',
      password_hash TEXT NOT NULL,
      is_active BOOLEAN NOT NULL DEFAULT TRUE,
      last_login_at TIMESTAMP,
      created_at TIMESTAMP DEFAULT NOW(),
      updated_at TIMESTAMP DEFAULT NOW()
    );
  `);
  // One row per issued token (its jti). Logout revokes the row, so a token stops working at once
  // and stays revoked across server restarts.
  await pool.query(`
    CREATE TABLE IF NOT EXISTS super_admin_sessions (
      id UUID PRIMARY KEY,
      super_admin_id INTEGER NOT NULL REFERENCES super_admins(id) ON DELETE CASCADE,
      ip VARCHAR(64),
      user_agent TEXT,
      created_at TIMESTAMP NOT NULL DEFAULT NOW(),
      expires_at TIMESTAMP NOT NULL,
      revoked_at TIMESTAMP
    );
  `);
  await pool.query(
    `CREATE INDEX IF NOT EXISTS idx_super_admin_sessions_admin ON super_admin_sessions (super_admin_id)`
  );
  // The primary account comes from the environment; others are created in Settings › Admins.
  await pool.query(`ALTER TABLE super_admins ADD COLUMN IF NOT EXISTS is_primary BOOLEAN NOT NULL DEFAULT FALSE`);
  await pool.query(`ALTER TABLE super_admins ADD COLUMN IF NOT EXISTS phone VARCHAR(30)`);
  // Idle timeout: a session unused for longer than the configured timeout ends.
  await pool.query(`ALTER TABLE super_admin_sessions ADD COLUMN IF NOT EXISTS last_seen_at TIMESTAMP DEFAULT NOW()`);
};

const PUBLIC_COLUMNS = "id, email, name, phone, is_primary, is_active, last_login_at, created_at";

const revokeAllSessions = async (db, superAdminId) =>
  db.query(
    `UPDATE super_admin_sessions SET revoked_at = NOW() WHERE super_admin_id = $1 AND revoked_at IS NULL`,
    [superAdminId]
  );

/**
 * Makes the database match SUPER_ADMIN_EMAIL / SUPER_ADMIN_PASSWORD:
 * creates the primary account, re-hashes the password when it changed (signing out old sessions),
 * and disables a previous primary account whose email is no longer configured. Admins created in
 * Settings are left alone. With the variables unset, the primary login is off.
 * The password itself is never logged.
 */
const syncSuperAdminFromEnv = async () => {
  const email = String(process.env.SUPER_ADMIN_EMAIL || "").trim().toLowerCase();
  const password = String(process.env.SUPER_ADMIN_PASSWORD || "");
  const name = String(process.env.SUPER_ADMIN_NAME || "Super Admin").trim() || "Super Admin";

  const disableOthers = async (keepEmail) => {
    const { rows } = await pool.query(
      `UPDATE super_admins SET is_active = FALSE, is_primary = FALSE, updated_at = NOW()
       WHERE is_primary = TRUE AND ($1::text IS NULL OR email <> $1) RETURNING id`,
      [keepEmail]
    );
    for (const row of rows) await revokeAllSessions(pool, row.id);
  };

  if (!email || !password) {
    await disableOthers(null);
    console.warn("Super Admin: SUPER_ADMIN_EMAIL / SUPER_ADMIN_PASSWORD not set — Super Admin login is disabled.");
    return;
  }
  if (!EMAIL_RE.test(email)) {
    await disableOthers(null);
    console.warn("Super Admin: SUPER_ADMIN_EMAIL is not a valid email — Super Admin login is disabled.");
    return;
  }
  if (password.length < MIN_PASSWORD_LENGTH) {
    await disableOthers(null);
    console.warn(
      `Super Admin: SUPER_ADMIN_PASSWORD must be at least ${MIN_PASSWORD_LENGTH} characters — Super Admin login is disabled.`
    );
    return;
  }

  const { rows } = await pool.query(`SELECT id, password_hash, is_active, is_primary, name FROM super_admins WHERE email = $1`, [email]);
  const existing = rows[0];
  if (!existing) {
    await pool.query(`INSERT INTO super_admins (email, name, password_hash, is_primary) VALUES ($1, $2, $3, TRUE)`, [
      email,
      name,
      await bcrypt.hash(password, 12),
    ]);
    console.log(`Super Admin: account created for ${email}`);
  } else {
    const samePassword = await bcrypt.compare(password, existing.password_hash);
    if (!samePassword) {
      await pool.query(`UPDATE super_admins SET password_hash = $2, updated_at = NOW() WHERE id = $1`, [
        existing.id,
        await bcrypt.hash(password, 12),
      ]);
      await revokeAllSessions(pool, existing.id);
      console.log(`Super Admin: password updated for ${email}; existing sessions signed out`);
    }
    if (!existing.is_active || existing.name !== name || !existing.is_primary) {
      await pool.query(`UPDATE super_admins SET is_active = TRUE, is_primary = TRUE, name = $2, updated_at = NOW() WHERE id = $1`, [
        existing.id,
        name,
      ]);
    }
  }
  await disableOthers(email);
};

// Compared against when the email is unknown, so a failed login takes the same time either way.
const DUMMY_HASH = bcrypt.hashSync(crypto.randomBytes(16).toString("hex"), 12);

/** Returns the account for a correct email + password, otherwise null. */
const verifySuperAdminCredentials = async ({ email, password }) => {
  const { rows } = await pool.query(
    `SELECT ${PUBLIC_COLUMNS}, password_hash FROM super_admins WHERE email = $1`,
    [String(email || "").trim().toLowerCase()]
  );
  const account = rows[0];
  const match = await bcrypt.compare(String(password || ""), account ? account.password_hash : DUMMY_HASH);
  if (!account || !match || !account.is_active) return null;
  const { password_hash: _omit, ...safe } = account;
  return safe;
};

const createSession = async ({ superAdminId, ttlSeconds, ip, userAgent }) => {
  const id = crypto.randomUUID();
  await pool.query(
    `INSERT INTO super_admin_sessions (id, super_admin_id, ip, user_agent, expires_at)
     VALUES ($1, $2, $3, $4, NOW() + ($5 || ' seconds')::interval)`,
    [id, superAdminId, ip || null, (userAgent || "").slice(0, 400) || null, String(ttlSeconds)]
  );
  await pool.query(`UPDATE super_admins SET last_login_at = NOW() WHERE id = $1`, [superAdminId]);
  // Housekeeping: drop sessions that ended more than 30 days ago.
  await pool.query(
    `DELETE FROM super_admin_sessions WHERE super_admin_id = $1
       AND COALESCE(revoked_at, expires_at) < NOW() - INTERVAL '30 days'`,
    [superAdminId]
  );
  return id;
};

/**
 * The account behind a live session, or null. A session idle for longer than `idleMinutes` is
 * revoked here (reported as { idle: true }); otherwise its last-seen time is refreshed.
 */
const findActiveSession = async ({ sessionId, superAdminId, idleMinutes }) => {
  const { rows } = await pool.query(
    `SELECT s.id AS session_id, a.id, a.email, a.name, a.is_primary, a.last_login_at, a.created_at,
            (COALESCE(s.last_seen_at, s.created_at) < NOW() - ($3 || ' minutes')::interval) AS idle
     FROM super_admin_sessions s
     JOIN super_admins a ON a.id = s.super_admin_id
     WHERE s.id = $1 AND s.super_admin_id = $2
       AND s.revoked_at IS NULL AND s.expires_at > NOW() AND a.is_active = TRUE`,
    [sessionId, superAdminId, String(idleMinutes || 30)]
  );
  const session = rows[0];
  if (!session) return null;
  if (session.idle) {
    await pool.query(`UPDATE super_admin_sessions SET revoked_at = NOW() WHERE id = $1`, [sessionId]);
    return { idle: true };
  }
  await pool.query(
    `UPDATE super_admin_sessions SET last_seen_at = NOW()
     WHERE id = $1 AND COALESCE(last_seen_at, created_at) < NOW() - INTERVAL '20 seconds'`,
    [sessionId]
  );
  return session;
};

/* ---------------- additional Super Admin accounts (Settings › Admins) ---------------- */

const listAdmins = async () =>
  (
    await pool.query(
      `SELECT ${PUBLIC_COLUMNS},
              (SELECT COUNT(*) FROM super_admin_sessions s WHERE s.super_admin_id = super_admins.id
                 AND s.revoked_at IS NULL AND s.expires_at > NOW())::int AS active_sessions
       FROM super_admins ORDER BY is_primary DESC, created_at ASC`
    )
  ).rows;

const createAdmin = async ({ name, email, phone, passwordHash }) => {
  try {
    const { rows } = await pool.query(
      `INSERT INTO super_admins (email, name, phone, password_hash, is_primary) VALUES ($1, $2, $3, $4, FALSE)
       RETURNING ${PUBLIC_COLUMNS}`,
      [email, name, phone || null, passwordHash]
    );
    return rows[0];
  } catch (error) {
    if (error.code === "23505") {
      const conflict = new Error("An admin with this email already exists");
      conflict.statusCode = 409;
      conflict.errors = { email: "Already in use" };
      throw conflict;
    }
    throw error;
  }
};

/** Updates a non-primary admin. A new password or deactivation signs out their sessions. */
const updateAdmin = async (id, { name, phone, isActive, passwordHash }) => {
  const { rows } = await pool.query(
    `UPDATE super_admins SET
       name = COALESCE($2, name),
       phone = CASE WHEN $3::text IS NULL THEN phone ELSE NULLIF($3, '') END,
       is_active = COALESCE($4, is_active),
       password_hash = COALESCE($5, password_hash),
       updated_at = NOW()
     WHERE id = $1 AND is_primary = FALSE RETURNING ${PUBLIC_COLUMNS}`,
    [id, name ?? null, phone ?? null, isActive ?? null, passwordHash ?? null]
  );
  if (rows[0] && (passwordHash || isActive === false)) await revokeAllSessions(pool, id);
  return rows[0] || null;
};

const deleteAdmin = async (id) =>
  (await pool.query(`DELETE FROM super_admins WHERE id = $1 AND is_primary = FALSE`, [id])).rowCount > 0;

const revokeSession = async ({ sessionId, superAdminId }) =>
  (
    await pool.query(
      `UPDATE super_admin_sessions SET revoked_at = NOW()
       WHERE id = $1 AND super_admin_id = $2 AND revoked_at IS NULL`,
      [sessionId, superAdminId]
    )
  ).rowCount > 0;

const listSessions = async (superAdminId) =>
  (
    await pool.query(
      `SELECT id, ip, user_agent, created_at, expires_at
       FROM super_admin_sessions
       WHERE super_admin_id = $1 AND revoked_at IS NULL AND expires_at > NOW()
       ORDER BY created_at DESC`,
      [superAdminId]
    )
  ).rows;

module.exports = {
  createSuperAdminTables,
  syncSuperAdminFromEnv,
  verifySuperAdminCredentials,
  createSession,
  findActiveSession,
  revokeSession,
  revokeAllSessions: (superAdminId) => revokeAllSessions(pool, superAdminId),
  listSessions,
  listAdmins,
  createAdmin,
  updateAdmin,
  deleteAdmin,
};
