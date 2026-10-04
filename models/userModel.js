const { pool } = require("../config/db");
const crypto = require("crypto");
const generateUserId = () => crypto.randomUUID();

const createUsersTable = async () => {
  const query = `
    CREATE TABLE IF NOT EXISTS users (
      id SERIAL PRIMARY KEY,
      user_id VARCHAR(36) UNIQUE,
      name VARCHAR(120) NOT NULL,
      email VARCHAR(150) UNIQUE NOT NULL,
      phone VARCHAR(30) UNIQUE,
      profile_image TEXT,
      pin VARCHAR(12),
      use_fingerprint BOOLEAN DEFAULT FALSE,
      use_face_recognition BOOLEAN DEFAULT FALSE,
      password_hash TEXT NOT NULL,
      is_verified BOOLEAN DEFAULT FALSE,
      otp_code VARCHAR(10),
      otp_expires_at TIMESTAMP,
      otp_purpose VARCHAR(20),
      reset_allowed_until TIMESTAMP,
      created_at TIMESTAMP DEFAULT NOW(),
      updated_at TIMESTAMP DEFAULT NOW()
    );
  `;

  await pool.query(query);

  const alterQueries = [
    "ALTER TABLE users ADD COLUMN IF NOT EXISTS user_id VARCHAR(36) UNIQUE;",
    "ALTER TABLE users ADD COLUMN IF NOT EXISTS phone VARCHAR(30) UNIQUE;",
    "ALTER TABLE users ADD COLUMN IF NOT EXISTS profile_image TEXT;",
    "ALTER TABLE users ADD COLUMN IF NOT EXISTS pin VARCHAR(12);",
    "ALTER TABLE users ADD COLUMN IF NOT EXISTS use_fingerprint BOOLEAN DEFAULT FALSE;",
    "ALTER TABLE users ADD COLUMN IF NOT EXISTS use_face_recognition BOOLEAN DEFAULT FALSE;",
    "ALTER TABLE users DROP COLUMN IF EXISTS business_type;",
    "ALTER TABLE users DROP COLUMN IF EXISTS business_category;",
    "ALTER TABLE users DROP COLUMN IF EXISTS public_id;",
    "ALTER TABLE users DROP COLUMN IF EXISTS uid;",
    "ALTER TABLE users ADD COLUMN IF NOT EXISTS is_verified BOOLEAN DEFAULT FALSE;",
    "ALTER TABLE users ADD COLUMN IF NOT EXISTS otp_code VARCHAR(10);",
    "ALTER TABLE users ADD COLUMN IF NOT EXISTS otp_expires_at TIMESTAMP;",
    "ALTER TABLE users ADD COLUMN IF NOT EXISTS otp_purpose VARCHAR(20);",
    "ALTER TABLE users ADD COLUMN IF NOT EXISTS reset_allowed_until TIMESTAMP;",
    // Team members: owner_user_id links a manager/staff login to the owner's business data.
    "ALTER TABLE users ADD COLUMN IF NOT EXISTS owner_user_id VARCHAR(36);",
    "ALTER TABLE users ADD COLUMN IF NOT EXISTS role VARCHAR(20) DEFAULT 'owner';",
    "ALTER TABLE users ADD COLUMN IF NOT EXISTS is_active BOOLEAN DEFAULT TRUE;",
    "CREATE INDEX IF NOT EXISTS idx_users_owner ON users (owner_user_id);",
    // Super Admin approval of self-registered accounts: pending | approved | rejected.
    // Existing rows (and every account created by an owner or the Super Admin) default to approved.
    "ALTER TABLE users ADD COLUMN IF NOT EXISTS approval_status VARCHAR(20) NOT NULL DEFAULT 'approved';",
    "ALTER TABLE users ADD COLUMN IF NOT EXISTS approval_reviewed_at TIMESTAMP;",
    "ALTER TABLE users ADD COLUMN IF NOT EXISTS approval_reviewed_by INTEGER;",
    "ALTER TABLE users ADD COLUMN IF NOT EXISTS rejection_reason TEXT;",
    "CREATE INDEX IF NOT EXISTS idx_users_approval ON users (approval_status);",
  ];

  for (const alterQuery of alterQueries) {
    await pool.query(alterQuery);
  }

  const { rows: missingUserIds } = await pool.query(
    "SELECT id FROM users WHERE user_id IS NULL;"
  );
  for (const row of missingUserIds) {
    await pool.query("UPDATE users SET user_id = $1 WHERE id = $2;", [generateUserId(), row.id]);
  }
};

const createUser = async ({ name, email, passwordHash, otpCode, otpExpiresAt }) => {
  const query = `
    INSERT INTO users (user_id, name, email, password_hash, otp_code, otp_expires_at, otp_purpose, is_verified, approval_status)
    VALUES ($1, $2, $3, $4, $5, $6, 'verification', FALSE, 'pending')
    RETURNING id, user_id, name, email, is_verified, approval_status;
  `;
  const values = [generateUserId(), name, email, passwordHash, otpCode, otpExpiresAt];
  const { rows } = await pool.query(query, values);
  return rows[0] || null;
};

const updateUnverifiedSignupByEmail = async ({ name, email, passwordHash, otpCode, otpExpiresAt }) => {
  const query = `
    UPDATE users
    SET name = $1,
        password_hash = $2,
        otp_code = $3,
        otp_expires_at = $4,
        otp_purpose = 'verification',
        reset_allowed_until = NULL,
        updated_at = NOW()
    WHERE email = $5
      AND is_verified = FALSE
    RETURNING id, user_id, name, email, is_verified;
  `;
  const values = [name, passwordHash, otpCode, otpExpiresAt, email];
  const { rows } = await pool.query(query, values);
  return rows[0] || null;
};

const findUserByEmail = async (email) => {
  const query = `
    SELECT id, user_id, name, email, phone, profile_image, pin, use_fingerprint, use_face_recognition, password_hash, is_verified, otp_code, otp_expires_at, otp_purpose, reset_allowed_until,
           approval_status
    FROM users
    WHERE email = $1
    LIMIT 1;
  `;
  const { rows } = await pool.query(query, [email]);
  return rows[0] || null;
};

const findUserById = async (id) => {
  const query = `
    SELECT id, user_id, name, email, phone, profile_image, pin, use_fingerprint, use_face_recognition, is_verified, created_at, updated_at
    FROM users
    WHERE user_id = $1
    LIMIT 1;
  `;
  const { rows } = await pool.query(query, [id]);
  return rows[0] || null;
};

const findUserByPhone = async (phone) => {
  const query = `
    SELECT id, user_id, name, email, phone, profile_image, pin, use_fingerprint, use_face_recognition, is_verified
    FROM users
    WHERE phone = $1
    LIMIT 1;
  `;
  const { rows } = await pool.query(query, [phone]);
  return rows[0] || null;
};

const updateUserProfileByUserId = ({
  userId,
  name,
  phone,
  profileImage,
  pin,
  useFingerprint,
  useFaceRecognition,
}) => {
  const query = `
    UPDATE users
    SET name = COALESCE($1, name),
        phone = COALESCE($2, phone),
        profile_image = COALESCE($3, profile_image),
        pin = COALESCE($4, pin),
        use_fingerprint = COALESCE($5, use_fingerprint),
        use_face_recognition = COALESCE($6, use_face_recognition),
        updated_at = NOW()
    WHERE user_id = $7
    RETURNING id, user_id, name, email, phone, profile_image, pin, use_fingerprint, use_face_recognition, is_verified, created_at, updated_at;
  `;
  const values = [
    name || null,
    phone || null,
    profileImage || null,
    pin || null,
    typeof useFingerprint === "boolean" ? useFingerprint : null,
    typeof useFaceRecognition === "boolean" ? useFaceRecognition : null,
    userId,
  ];
  return pool.query(query, values).then(({ rows }) => rows[0] || null);
};

const updateOtp = async ({ email, otpCode, otpExpiresAt, otpPurpose }) => {
  const query = `
    UPDATE users
    SET otp_code = $1,
        otp_expires_at = $2,
        otp_purpose = $3,
        updated_at = NOW()
    WHERE email = $4
    RETURNING id, email;
  `;
  const values = [otpCode, otpExpiresAt, otpPurpose, email];
  const { rows } = await pool.query(query, values);
  return rows[0] || null;
};

const clearOtpByEmail = async (email) => {
  const query = `
    UPDATE users
    SET otp_code = NULL,
        otp_expires_at = NULL,
        otp_purpose = NULL,
        updated_at = NOW()
    WHERE email = $1
    RETURNING id;
  `;
  const { rows } = await pool.query(query, [email]);
  return rows[0] || null;
};

const verifyUserByEmail = async (email) => {
  const query = `
    UPDATE users
    SET is_verified = TRUE,
        otp_code = NULL,
        otp_expires_at = NULL,
        otp_purpose = NULL,
        updated_at = NOW()
    WHERE email = $1
    RETURNING id, user_id, name, email, is_verified;
  `;
  const { rows } = await pool.query(query, [email]);
  return rows[0] || null;
};

const setResetAllowedByEmail = async ({ email, resetAllowedUntil }) => {
  const query = `
    UPDATE users
    SET reset_allowed_until = $1,
        otp_code = NULL,
        otp_expires_at = NULL,
        otp_purpose = NULL,
        updated_at = NOW()
    WHERE email = $2
    RETURNING id;
  `;
  const { rows } = await pool.query(query, [resetAllowedUntil, email]);
  return rows[0] || null;
};

const updatePasswordByEmail = async ({ email, passwordHash }) => {
  const query = `
    UPDATE users
    SET password_hash = $1,
        reset_allowed_until = NULL,
        password_changed_at = NOW(),
        failed_login_count = 0,
        locked_until = NULL,
        updated_at = NOW()
    WHERE email = $2
    RETURNING id;
  `;
  const { rows } = await pool.query(query, [passwordHash, email]);
  return rows[0] || null;
};

/* ---------- team members ---------- */

const TEAM_COLUMNS = `user_id, name, email, phone, COALESCE(role, 'owner') AS role, COALESCE(is_active, TRUE) AS is_active,
  owner_user_id, created_at`;

/** The owner plus every member linked to them, owner first. */
const findTeam = async (ownerUserId) => {
  const { rows } = await pool.query(
    `SELECT ${TEAM_COLUMNS} FROM users
     WHERE user_id = $1 OR owner_user_id = $1
     ORDER BY (owner_user_id IS NULL) DESC, created_at ASC`,
    [ownerUserId]
  );
  return rows.map((r) => ({ ...r, role: r.owner_user_id ? r.role : "owner" }));
};

const createTeamMember = async ({ ownerUserId, name, email, phone, passwordHash, role }) => {
  const { rows } = await pool.query(
    `INSERT INTO users (user_id, name, email, phone, password_hash, is_verified, owner_user_id, role, is_active)
     VALUES ($1, $2, $3, $4, $5, TRUE, $6, $7, TRUE)
     RETURNING ${TEAM_COLUMNS}`,
    [generateUserId(), name, email, phone || null, passwordHash, ownerUserId, role]
  );
  return rows[0];
};

const updateTeamMember = async ({ ownerUserId, memberUserId, role, isActive, name }) => {
  const { rows } = await pool.query(
    `UPDATE users
     SET role = COALESCE($3, role), is_active = COALESCE($4, is_active), name = COALESCE($5, name), updated_at = NOW()
     WHERE user_id = $2 AND owner_user_id = $1
     RETURNING ${TEAM_COLUMNS}`,
    [ownerUserId, memberUserId, role ?? null, typeof isActive === "boolean" ? isActive : null, name || null]
  );
  return rows[0] || null;
};

const deleteTeamMember = async ({ ownerUserId, memberUserId }) =>
  (await pool.query(`DELETE FROM users WHERE user_id = $2 AND owner_user_id = $1`, [ownerUserId, memberUserId])).rowCount > 0;

module.exports = {
  findTeam,
  createTeamMember,
  updateTeamMember,
  deleteTeamMember,
  createUsersTable,
  createUser,
  updateUnverifiedSignupByEmail,
  findUserByEmail,
  findUserByPhone,
  findUserById,
  updateUserProfileByUserId,
  updateOtp,
  clearOtpByEmail,
  verifyUserByEmail,
  setResetAllowedByEmail,
  updatePasswordByEmail,
};
