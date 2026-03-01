const { pool } = require("../config/db");

const createBusinessesTable = async () => {
  const query = `
    CREATE TABLE IF NOT EXISTS businesses (
      id SERIAL PRIMARY KEY,
      user_id VARCHAR(36) NOT NULL REFERENCES users(user_id) ON DELETE CASCADE,
      name VARCHAR(160) NOT NULL,
      email VARCHAR(160) NOT NULL,
      type VARCHAR(120) NOT NULL,
      category VARCHAR(120) NOT NULL,
      person_name VARCHAR(160) NOT NULL,
      address TEXT NOT NULL,
      description TEXT NOT NULL,
      mobile_number VARCHAR(20) NOT NULL,
      created_at TIMESTAMP DEFAULT NOW(),
      updated_at TIMESTAMP DEFAULT NOW()
    );
  `;
  await pool.query(query);

  await pool.query("ALTER TABLE businesses DROP COLUMN IF EXISTS public_id;");
  await pool.query("ALTER TABLE businesses DROP COLUMN IF EXISTS uid;");

  await pool.query(`
    DO $$
    BEGIN
      IF EXISTS (
        SELECT 1
        FROM information_schema.columns
        WHERE table_name = 'businesses'
          AND column_name = 'user_id'
          AND data_type IN ('integer', 'bigint', 'smallint')
      ) THEN
        ALTER TABLE businesses RENAME COLUMN user_id TO user_pk;
      END IF;
    END $$;
  `);

  await pool.query("ALTER TABLE businesses ADD COLUMN IF NOT EXISTS user_id VARCHAR(36);");
  await pool.query(`
    DO $$
    BEGIN
      IF EXISTS (
        SELECT 1
        FROM information_schema.columns
        WHERE table_name = 'businesses'
          AND column_name = 'user_pk'
      ) THEN
        EXECUTE '
          UPDATE businesses b
          SET user_id = u.user_id
          FROM users u
          WHERE b.user_id IS NULL
            AND b.user_pk IS NOT NULL
            AND u.id = b.user_pk
        ';
      END IF;
    END $$;
  `);
};

const createBusiness = async ({
  userId,
  name,
  email,
  type,
  category,
  personName,
  address,
  description,
  mobileNumber,
}) => {
  const query = `
    INSERT INTO businesses (
      user_id, name, email, type, category, person_name, address, description, mobile_number
    )
    VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
    RETURNING id, user_id, name, email, type, category, person_name, address, description, mobile_number;
  `;
  const values = [userId, name, email, type, category, personName, address, description, mobileNumber];
  const { rows } = await pool.query(query, values);
  return rows[0] || null;
};

const findBusinessesByUserId = async (userId) => {
  const query = `
    SELECT id, user_id, name, email, type, category, person_name, address, description, mobile_number
    FROM businesses
    WHERE user_id = $1
    ORDER BY id DESC;
  `;
  const { rows } = await pool.query(query, [userId]);
  return rows;
};

module.exports = {
  createBusinessesTable,
  createBusiness,
  findBusinessesByUserId,
};
