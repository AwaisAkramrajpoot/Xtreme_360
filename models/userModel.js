const { pool } = require("../config/db");

const createUsersTable = async () => {
  const query = `
    CREATE TABLE IF NOT EXISTS users (
      id SERIAL PRIMARY KEY,
      name VARCHAR(120) NOT NULL,
      email VARCHAR(150) UNIQUE NOT NULL,
      password_hash TEXT NOT NULL,
      is_verified BOOLEAN DEFAULT FALSE,
      otp_code VARCHAR(10),
      otp_expires_at TIMESTAMP,
      created_at TIMESTAMP DEFAULT NOW(),
      updated_at TIMESTAMP DEFAULT NOW()
    );
  `;

  await pool.query(query);
};

const createUser = async ({ name, email, passwordHash, otpCode, otpExpiresAt }) => {
  const query = `
    INSERT INTO users (name, email, password_hash, otp_code, otp_expires_at)
    VALUES ($1, $2, $3, $4, $5)
    RETURNING id, name, email, is_verified;
  `;

  const values = [name, email, passwordHash, otpCode, otpExpiresAt];
  const { rows } = await pool.query(query, values);
  return rows[0];
};

const findUserByEmail = async (email) => {
  const query = `
    SELECT id, name, email, password_hash, is_verified, otp_code, otp_expires_at
    FROM users
    WHERE email = $1
    LIMIT 1;
  `;

  const { rows } = await pool.query(query, [email]);
  return rows[0] || null;
};

const findUserById = async (id) => {
  const query = `
    SELECT id, name, email, is_verified
    FROM users
    WHERE id = $1
    LIMIT 1;
  `;

  const { rows } = await pool.query(query, [id]);
  return rows[0] || null;
};

const updateOtp = async ({ email, otpCode, otpExpiresAt }) => {
  const query = `
    UPDATE users
    SET otp_code = $1,
        otp_expires_at = $2,
        updated_at = NOW()
    WHERE email = $3
    RETURNING id, email;
  `;

  const values = [otpCode, otpExpiresAt, email];
  const { rows } = await pool.query(query, values);
  return rows[0] || null;
};

const verifyUserByEmail = async (email) => {
  const query = `
    UPDATE users
    SET is_verified = TRUE,
        otp_code = NULL,
        otp_expires_at = NULL,
        updated_at = NOW()
    WHERE email = $1
    RETURNING id, name, email, is_verified;
  `;

  const { rows } = await pool.query(query, [email]);
  return rows[0] || null;
};

const updatePasswordByEmail = async ({ email, passwordHash }) => {
  const query = `
    UPDATE users
    SET password_hash = $1,
        updated_at = NOW()
    WHERE email = $2
    RETURNING id;
  `;

  const { rows } = await pool.query(query, [passwordHash, email]);
  return rows[0] || null;
};

module.exports = {
  createUsersTable,
  createUser,
  findUserByEmail,
  findUserById,
  updateOtp,
  verifyUserByEmail,
  updatePasswordByEmail,
};
