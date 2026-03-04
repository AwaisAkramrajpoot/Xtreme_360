const { pool } = require("../config/db");

const createManufacturingTables = async () => {
  const manufacturingQuery = `
    CREATE TABLE IF NOT EXISTS manufacturing (
      id SERIAL PRIMARY KEY,
      user_id VARCHAR(36) NOT NULL REFERENCES users(user_id) ON DELETE CASCADE,
      name VARCHAR(180) NOT NULL,
      wholesale_price NUMERIC(14,2) DEFAULT 0,
      sale_price NUMERIC(14,2) DEFAULT 0,
      description TEXT,
      created_at TIMESTAMP DEFAULT NOW(),
      updated_at TIMESTAMP DEFAULT NOW()
    );
  `;
  const rawItemsQuery = `
    CREATE TABLE IF NOT EXISTS manufacturing_raw_items (
      id SERIAL PRIMARY KEY,
      manufacturing_id INTEGER NOT NULL REFERENCES manufacturing(id) ON DELETE CASCADE,
      item_name VARCHAR(180) NOT NULL,
      item_type VARCHAR(30) NOT NULL DEFAULT 'item',
      quantity NUMERIC(14,2) DEFAULT 1,
      unit VARCHAR(80),
      rate NUMERIC(14,2) DEFAULT 0,
      discount NUMERIC(14,2) DEFAULT 0,
      amount NUMERIC(14,2) DEFAULT 0,
      created_at TIMESTAMP DEFAULT NOW(),
      updated_at TIMESTAMP DEFAULT NOW()
    );
  `;

  await pool.query(manufacturingQuery);
  await pool.query(rawItemsQuery);
};

const createManufacturing = async ({
  userId,
  name,
  wholesalePrice,
  salePrice,
  description,
  rawItems,
}) => {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");

    const createQuery = `
      INSERT INTO manufacturing (user_id, name, wholesale_price, sale_price, description)
      VALUES ($1, $2, $3, $4, $5)
      RETURNING *;
    `;
    const createValues = [userId, name, wholesalePrice || 0, salePrice || 0, description || null];
    const { rows } = await client.query(createQuery, createValues);
    const manufacturing = rows[0] || null;

    if (manufacturing && Array.isArray(rawItems) && rawItems.length > 0) {
      const rawInsertQuery = `
        INSERT INTO manufacturing_raw_items (
          manufacturing_id, item_name, item_type, quantity, unit, rate, discount, amount
        )
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8);
      `;
      for (const item of rawItems) {
        await client.query(rawInsertQuery, [
          manufacturing.id,
          item.item_name,
          item.item_type || "item",
          item.quantity || 1,
          item.unit || null,
          item.rate || 0,
          item.discount || 0,
          item.amount || 0,
        ]);
      }
    }

    await client.query("COMMIT");
    return manufacturing;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
};

const findManufacturingByUserId = async (userId) => {
  const query = `
    SELECT *
    FROM manufacturing
    WHERE user_id = $1
    ORDER BY id DESC;
  `;
  const { rows } = await pool.query(query, [userId]);
  return rows;
};

const findRawItemsByManufacturingIds = async (manufacturingIds) => {
  if (!Array.isArray(manufacturingIds) || manufacturingIds.length === 0) return [];
  const query = `
    SELECT *
    FROM manufacturing_raw_items
    WHERE manufacturing_id = ANY($1::int[])
    ORDER BY id ASC;
  `;
  const { rows } = await pool.query(query, [manufacturingIds]);
  return rows;
};

module.exports = {
  createManufacturingTables,
  createManufacturing,
  findManufacturingByUserId,
  findRawItemsByManufacturingIds,
};
