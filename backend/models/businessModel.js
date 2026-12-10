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
      business_signature TEXT,
      business_logo TEXT,
      created_at TIMESTAMP DEFAULT NOW(),
      updated_at TIMESTAMP DEFAULT NOW()
    );
  `;
  await pool.query(query);

  await pool.query("ALTER TABLE businesses DROP COLUMN IF EXISTS public_id;");
  await pool.query("ALTER TABLE businesses DROP COLUMN IF EXISTS uid;");
  await pool.query("ALTER TABLE businesses ADD COLUMN IF NOT EXISTS business_signature TEXT;");
  await pool.query("ALTER TABLE businesses ADD COLUMN IF NOT EXISTS business_logo TEXT;");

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
  businessSignature,
  businessLogo,
}) => {
  const query = `
    INSERT INTO businesses (
      user_id, name, email, type, category, person_name, address, description, mobile_number, business_signature, business_logo
    )
    VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
    RETURNING id, user_id, name, email, type, category, person_name, address, description, mobile_number, business_signature, business_logo, created_at, updated_at;
  `;
  const values = [
    userId,
    name,
    email,
    type,
    category,
    personName,
    address,
    description,
    mobileNumber,
    businessSignature || null,
    businessLogo || null,
  ];
  const { rows } = await pool.query(query, values);
  return rows[0] || null;
};

const findBusinessesByUserId = async (userId) => {
  const query = `
    SELECT id, user_id, name, email, type, category, person_name, address, description, mobile_number, business_signature, business_logo, created_at, updated_at
    FROM businesses
    WHERE user_id = $1
    ORDER BY id DESC;
  `;
  const { rows } = await pool.query(query, [userId]);
  return rows;
};

const findLatestBusinessByUserId = async (userId) => {
  const query = `
    SELECT id, user_id, name, email, type, category, person_name, address, description, mobile_number, business_signature, business_logo, created_at, updated_at
    FROM businesses
    WHERE user_id = $1
    ORDER BY id DESC
    LIMIT 1;
  `;
  const { rows } = await pool.query(query, [userId]);
  return rows[0] || null;
};

const findBusinessByIdAndUserId = async ({ id, userId }) => {
  const query = `
    SELECT id, user_id, name, email, type, category, person_name, address, description, mobile_number, business_signature, business_logo, created_at, updated_at
    FROM businesses
    WHERE id = $1
      AND user_id = $2
    LIMIT 1;
  `;
  const { rows } = await pool.query(query, [id, userId]);
  return rows[0] || null;
};

const updateBusinessByIdAndUserId = async ({
  id,
  userId,
  name,
  email,
  type,
  category,
  personName,
  address,
  description,
  mobileNumber,
  businessSignature,
  businessLogo,
}) => {
  const query = `
    UPDATE businesses
    SET name = COALESCE($1, name),
        email = COALESCE($2, email),
        type = COALESCE($3, type),
        category = COALESCE($4, category),
        person_name = COALESCE($5, person_name),
        address = COALESCE($6, address),
        description = COALESCE($7, description),
        mobile_number = COALESCE($8, mobile_number),
        business_signature = COALESCE($9, business_signature),
        business_logo = COALESCE($10, business_logo),
        updated_at = NOW()
    WHERE id = $11
      AND user_id = $12
    RETURNING id, user_id, name, email, type, category, person_name, address, description, mobile_number, business_signature, business_logo, created_at, updated_at;
  `;

  const values = [
    name || null,
    email || null,
    type || null,
    category || null,
    personName || null,
    address || null,
    description || null,
    mobileNumber || null,
    businessSignature || null,
    businessLogo || null,
    id,
    userId,
  ];

  const { rows } = await pool.query(query, values);
  return rows[0] || null;
};

module.exports = {
  createBusinessesTable,
  createBusiness,
  findBusinessesByUserId,
  findLatestBusinessByUserId,
  findBusinessByIdAndUserId,
  updateBusinessByIdAndUserId,
};
