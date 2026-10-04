const { pool } = require("../config/db");

const createPartiesTable = async () => {
  const query = `
    CREATE TABLE IF NOT EXISTS parties (
      id SERIAL PRIMARY KEY,
      user_id VARCHAR(36) NOT NULL REFERENCES users(user_id) ON DELETE CASCADE,
      opening_date VARCHAR(20),
      is_active BOOLEAN DEFAULT TRUE,
      party_type VARCHAR(40),
      party_category VARCHAR(100),
      party_name VARCHAR(160) NOT NULL,
      opening_balance VARCHAR(40),
      mobile_number VARCHAR(30),
      country VARCHAR(100),
      city VARCHAR(100),
      area VARCHAR(100),
      zone VARCHAR(100),
      cnc_number VARCHAR(60),
      cnc_front_picture TEXT,
      cnc_back_picture TEXT,
      address TEXT,
      emergency_number VARCHAR(30),
      created_at TIMESTAMP DEFAULT NOW(),
      updated_at TIMESTAMP DEFAULT NOW()
    );
  `;
  await pool.query(query);
  // Optional fields controlled by Party Settings (TIN Number, Party Shipping Address).
  await pool.query(`ALTER TABLE parties ADD COLUMN IF NOT EXISTS tin_number VARCHAR(60)`);
  await pool.query(`ALTER TABLE parties ADD COLUMN IF NOT EXISTS shipping_address TEXT`);
};

const createParty = async ({
  userId,
  openingDate,
  isActive,
  partyType,
  partyCategory,
  partyName,
  openingBalance,
  mobileNumber,
  country,
  city,
  area,
  zone,
  cncNumber,
  cncFrontPicture,
  cncBackPicture,
  address,
  emergencyNumber,
  tinNumber,
  shippingAddress,
}) => {
  const query = `
    INSERT INTO parties (
      user_id, opening_date, is_active, party_type, party_category, party_name, opening_balance,
      mobile_number, country, city, area, zone, cnc_number, cnc_front_picture, cnc_back_picture,
      address, emergency_number, tin_number, shipping_address
    )
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19)
    RETURNING *;
  `;
  const values = [
    userId,
    openingDate || null,
    typeof isActive === "boolean" ? isActive : true,
    partyType || null,
    partyCategory || null,
    partyName,
    openingBalance || null,
    mobileNumber || null,
    country || null,
    city || null,
    area || null,
    zone || null,
    cncNumber || null,
    cncFrontPicture || null,
    cncBackPicture || null,
    address || null,
    emergencyNumber || null,
    tinNumber || null,
    shippingAddress || null,
  ];
  const { rows } = await pool.query(query, values);
  return rows[0] || null;
};

const findPartiesByUserId = async (userId) => {
  const query = `
    SELECT *
    FROM parties
    WHERE user_id = $1
    ORDER BY id DESC;
  `;
  const { rows } = await pool.query(query, [userId]);
  return rows;
};

const deletePartyByIdAndUserId = async ({ id, userId }) => {
  const query = `
    DELETE FROM parties
    WHERE id = $1
      AND user_id = $2
    RETURNING id;
  `;
  const { rows } = await pool.query(query, [id, userId]);
  return rows[0] || null;
};

const updatePartyByIdAndUserId = async ({
  id,
  userId,
  openingDate,
  isActive,
  partyType,
  partyCategory,
  partyName,
  openingBalance,
  mobileNumber,
  country,
  city,
  area,
  zone,
  cncNumber,
  cncFrontPicture,
  cncBackPicture,
  address,
  emergencyNumber,
  tinNumber,
  shippingAddress,
}) => {
  const query = `
    UPDATE parties
    SET opening_date = COALESCE($3, opening_date),
        is_active = COALESCE($4, is_active),
        party_type = COALESCE($5, party_type),
        party_category = COALESCE($6, party_category),
        party_name = COALESCE($7, party_name),
        opening_balance = COALESCE($8, opening_balance),
        mobile_number = COALESCE($9, mobile_number),
        country = COALESCE($10, country),
        city = COALESCE($11, city),
        area = COALESCE($12, area),
        zone = COALESCE($13, zone),
        cnc_number = COALESCE($14, cnc_number),
        cnc_front_picture = COALESCE($15, cnc_front_picture),
        cnc_back_picture = COALESCE($16, cnc_back_picture),
        address = COALESCE($17, address),
        emergency_number = COALESCE($18, emergency_number),
        tin_number = COALESCE($19, tin_number),
        shipping_address = COALESCE($20, shipping_address),
        updated_at = NOW()
    WHERE id = $1
      AND user_id = $2
    RETURNING *;
  `;
  const values = [
    id,
    userId,
    openingDate || null,
    typeof isActive === "boolean" ? isActive : null,
    partyType || null,
    partyCategory || null,
    partyName || null,
    openingBalance || null,
    mobileNumber || null,
    country || null,
    city || null,
    area || null,
    zone || null,
    cncNumber || null,
    cncFrontPicture || null,
    cncBackPicture || null,
    address || null,
    emergencyNumber || null,
    tinNumber || null,
    shippingAddress || null,
  ];
  const { rows } = await pool.query(query, values);
  return rows[0] || null;
};

module.exports = {
  createPartiesTable,
  createParty,
  findPartiesByUserId,
  deletePartyByIdAndUserId,
  updatePartyByIdAndUserId,
};
