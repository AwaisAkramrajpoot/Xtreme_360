const { pool } = require("../config/db");

const createUnitsTables = async () => {
  const unitsQuery = `
    CREATE TABLE IF NOT EXISTS units (
      id SERIAL PRIMARY KEY,
      user_id VARCHAR(36) NOT NULL REFERENCES users(user_id) ON DELETE CASCADE,
      name VARCHAR(120) NOT NULL,
      abbreviation VARCHAR(50) NOT NULL,
      created_at TIMESTAMP DEFAULT NOW(),
      updated_at TIMESTAMP DEFAULT NOW()
    );
  `;
  const conversionsQuery = `
    CREATE TABLE IF NOT EXISTS unit_conversions (
      id SERIAL PRIMARY KEY,
      user_id VARCHAR(36) NOT NULL REFERENCES users(user_id) ON DELETE CASCADE,
      base_unit VARCHAR(120) NOT NULL,
      secondary_unit VARCHAR(120) NOT NULL,
      base_unit_qty NUMERIC(14,2) NOT NULL DEFAULT 1,
      secondary_unit_qty NUMERIC(14,2) NOT NULL DEFAULT 1,
      created_at TIMESTAMP DEFAULT NOW(),
      updated_at TIMESTAMP DEFAULT NOW()
    );
  `;
  await pool.query(unitsQuery);
  await pool.query(conversionsQuery);
};

const createUnit = async ({ userId, name, abbreviation }) => {
  const query = `
    INSERT INTO units (user_id, name, abbreviation)
    VALUES ($1, $2, $3)
    RETURNING *;
  `;
  const { rows } = await pool.query(query, [userId, name, abbreviation]);
  return rows[0] || null;
};

const findUnitByName = async ({ userId, name }) => {
  const query = `
    SELECT *
    FROM units
    WHERE user_id = $1 AND LOWER(TRIM(name)) = LOWER(TRIM($2))
    LIMIT 1;
  `;
  const { rows } = await pool.query(query, [userId, name]);
  return rows[0] || null;
};

const findUnitsByUserId = async (userId) => {
  const query = `
    SELECT *
    FROM units
    WHERE user_id = $1
    ORDER BY id DESC;
  `;
  const { rows } = await pool.query(query, [userId]);
  return rows;
};

const createUnitConversion = async ({
  userId,
  baseUnit,
  secondaryUnit,
  baseUnitQty,
  secondaryUnitQty,
}) => {
  const query = `
    INSERT INTO unit_conversions (
      user_id, base_unit, secondary_unit, base_unit_qty, secondary_unit_qty
    )
    VALUES ($1,$2,$3,$4,$5)
    RETURNING *;
  `;
  const { rows } = await pool.query(query, [
    userId,
    baseUnit,
    secondaryUnit,
    baseUnitQty,
    secondaryUnitQty,
  ]);
  return rows[0] || null;
};

const countConversionsByBaseUnit = async ({ userId, baseUnit }) => {
  const query = `
    SELECT COUNT(*)::INT AS count
    FROM unit_conversions
    WHERE user_id = $1 AND LOWER(base_unit) = LOWER($2);
  `;
  const { rows } = await pool.query(query, [userId, baseUnit]);
  return rows[0]?.count || 0;
};

const findConversionByPair = async ({ userId, baseUnit, secondaryUnit }) => {
  const query = `
    SELECT *
    FROM unit_conversions
    WHERE user_id = $1
      AND LOWER(base_unit) = LOWER($2)
      AND LOWER(secondary_unit) = LOWER($3)
    LIMIT 1;
  `;
  const { rows } = await pool.query(query, [userId, baseUnit, secondaryUnit]);
  return rows[0] || null;
};

const findUnitConversionsByUserId = async (userId) => {
  const query = `
    SELECT *
    FROM unit_conversions
    WHERE user_id = $1
    ORDER BY id DESC;
  `;
  const { rows } = await pool.query(query, [userId]);
  return rows;
};

const findUnitConversionsByBaseUnit = async ({ userId, baseUnit }) => {
  const query = `
    SELECT *
    FROM unit_conversions
    WHERE user_id = $1
      AND LOWER(base_unit) = LOWER($2)
    ORDER BY id DESC;
  `;
  const { rows } = await pool.query(query, [userId, baseUnit]);
  return rows;
};

const findUnitsOverviewByUserId = async ({ userId, search = "" }) => {
  const unitsQuery = `
    SELECT *
    FROM units
    WHERE user_id = $1
      AND (
        $2::text = ''
        OR name ILIKE '%' || $2 || '%'
        OR abbreviation ILIKE '%' || $2 || '%'
      )
    ORDER BY id DESC;
  `;
  const { rows: units } = await pool.query(unitsQuery, [userId, search]);

  const conversions = await findUnitConversionsByUserId(userId);
  const grouped = conversions.reduce((acc, item) => {
    const key = String(item.base_unit || "").trim().toLowerCase();
    if (!key) return acc;
    if (!acc[key]) acc[key] = [];
    acc[key].push(item);
    return acc;
  }, {});

  return units.map((unit) => {
    const unitKey = String(unit.name || "").trim().toLowerCase();
    const unitConversions = grouped[unitKey] || [];
    return {
      ...unit,
      has_conversion: unitConversions.length > 0,
      conversions_count: unitConversions.length,
      conversions: unitConversions.map((row) => ({
        id: row.id,
        base_unit: row.base_unit,
        secondary_unit: row.secondary_unit,
        base_unit_qty: Number(row.base_unit_qty),
        secondary_unit_qty: Number(row.secondary_unit_qty),
      })),
    };
  });
};

module.exports = {
  createUnitsTables,
  createUnit,
  findUnitByName,
  findUnitsByUserId,
  createUnitConversion,
  countConversionsByBaseUnit,
  findConversionByPair,
  findUnitConversionsByUserId,
  findUnitConversionsByBaseUnit,
  findUnitsOverviewByUserId,
};
