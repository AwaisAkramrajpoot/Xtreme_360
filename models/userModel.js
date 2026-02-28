const { pool } = require("../config/db");

const createUsersTable = async () => {
  const createQuery = `
    CREATE TABLE IF NOT EXISTS users (
      id SERIAL PRIMARY KEY,
      public_id VARCHAR(24) UNIQUE,
      name VARCHAR(120) NOT NULL,
      email VARCHAR(150) UNIQUE,
      phone VARCHAR(30) UNIQUE,
      password_hash TEXT NOT NULL,
      business_type VARCHAR(120) NOT NULL,
      business_category VARCHAR(120) NOT NULL,
      recovery_otp VARCHAR(10),
      recovery_otp_expires_at TIMESTAMP,
      created_at TIMESTAMP DEFAULT NOW(),
      updated_at TIMESTAMP DEFAULT NOW()
    );
  `;

  await pool.query(createQuery);

  const alterQueries = [
    "ALTER TABLE users ADD COLUMN IF NOT EXISTS public_id VARCHAR(24) UNIQUE;",
    "ALTER TABLE users ADD COLUMN IF NOT EXISTS phone VARCHAR(30) UNIQUE;",
    "ALTER TABLE users ADD COLUMN IF NOT EXISTS business_type VARCHAR(120);",
    "ALTER TABLE users ADD COLUMN IF NOT EXISTS business_category VARCHAR(120);",
    "ALTER TABLE users ADD COLUMN IF NOT EXISTS recovery_otp VARCHAR(10);",
    "ALTER TABLE users ADD COLUMN IF NOT EXISTS recovery_otp_expires_at TIMESTAMP;",
    "ALTER TABLE users ALTER COLUMN email DROP NOT NULL;",
  ];

  for (const query of alterQueries) {
    await pool.query(query);
  }
};

const createUser = async ({
  publicId,
  name,
  email,
  phone,
  passwordHash,
  businessType,
  businessCategory,
}) => {
  const query = `
    INSERT INTO users (public_id, name, email, phone, password_hash, business_type, business_category)
    VALUES ($1, $2, $3, $4, $5, $6, $7)
    RETURNING id, public_id, name, email, phone, business_type, business_category;
  `;

  const values = [publicId, name, email || null, phone || null, passwordHash, businessType, businessCategory];
  const { rows } = await pool.query(query, values);
  return rows[0] || null;
};

const findUserByIdentifier = async (identifier) => {
  const query = `
    SELECT id, public_id, name, email, phone, password_hash, business_type, business_category, recovery_otp, recovery_otp_expires_at
    FROM users
    WHERE LOWER(COALESCE(email, '')) = LOWER($1)
       OR phone = $1
    LIMIT 1;
  `;

  const { rows } = await pool.query(query, [identifier]);
  return rows[0] || null;
};

const findUserByEmailOrPhone = async ({ email, phone }) => {
  const query = `
    SELECT id, public_id, name, email, phone, password_hash, business_type, business_category, recovery_otp, recovery_otp_expires_at
    FROM users
    WHERE ($1::varchar IS NOT NULL AND LOWER(COALESCE(email, '')) = LOWER($1))
       OR ($2::varchar IS NOT NULL AND phone = $2)
    LIMIT 1;
  `;

  const { rows } = await pool.query(query, [email || null, phone || null]);
  return rows[0] || null;
};

const setRecoveryOtpByUserId = async ({ userId, otp, otpExpiresAt }) => {
  const query = `
    UPDATE users
    SET recovery_otp = $1,
        recovery_otp_expires_at = $2,
        updated_at = NOW()
    WHERE id = $3
    RETURNING id;
  `;
  const { rows } = await pool.query(query, [otp, otpExpiresAt, userId]);
  return rows[0] || null;
};

const updatePasswordByUserId = async ({ userId, passwordHash }) => {
  const query = `
    UPDATE users
    SET password_hash = $1,
        recovery_otp = NULL,
        recovery_otp_expires_at = NULL,
        updated_at = NOW()
    WHERE id = $2
    RETURNING id;
  `;
  const { rows } = await pool.query(query, [passwordHash, userId]);
  return rows[0] || null;
};

const findUserById = async (id) => {
  const query = `
    SELECT id, name, email, phone, business_type, business_category
    FROM users
    WHERE id = $1
    LIMIT 1;
  `;

  const { rows } = await pool.query(query, [id]);
  return rows[0] || null;
};

module.exports = {
  createUsersTable,
  createUser,
  findUserByIdentifier,
  findUserByEmailOrPhone,
  setRecoveryOtpByUserId,
  updatePasswordByUserId,
  findUserById,
};
