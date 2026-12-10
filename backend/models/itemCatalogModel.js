const { pool } = require("../config/db");

const createItemCatalogTable = async () => {
  const query = `
    CREATE TABLE IF NOT EXISTS item_catalog (
      id SERIAL PRIMARY KEY,
      user_id VARCHAR(36) NOT NULL REFERENCES users(user_id) ON DELETE CASCADE,
      item_type VARCHAR(30) NOT NULL DEFAULT 'product',
      item_name VARCHAR(180) NOT NULL,
      item_code VARCHAR(120),
      item_unit VARCHAR(80),
      item_category VARCHAR(120),
      description TEXT,
      item_image TEXT,
      sale_price NUMERIC(14,2) DEFAULT 0,
      purchase_price NUMERIC(14,2) DEFAULT 0,
      wholesale_price NUMERIC(14,2) DEFAULT 0,
      opening_stock NUMERIC(14,2) DEFAULT 0,
      as_of_date VARCHAR(30),
      at_price NUMERIC(14,2) DEFAULT 0,
      min_stock_qty NUMERIC(14,2) DEFAULT 0,
      item_location VARCHAR(180),
      created_at TIMESTAMP DEFAULT NOW(),
      updated_at TIMESTAMP DEFAULT NOW()
    );
  `;
  await pool.query(query);
  await pool.query(`ALTER TABLE item_catalog ADD COLUMN IF NOT EXISTS extra_json JSONB DEFAULT '{}'::jsonb`);
  await pool.query(`ALTER TABLE item_catalog ADD COLUMN IF NOT EXISTS tax_percent NUMERIC(14,2) DEFAULT 0`);
  await pool.query(`ALTER TABLE item_catalog ADD COLUMN IF NOT EXISTS discount_rs NUMERIC(14,2) DEFAULT 0`);
  await pool.query(`ALTER TABLE item_catalog ADD COLUMN IF NOT EXISTS discount_percent NUMERIC(14,2) DEFAULT 0`);
};

const createItem = async ({
  userId,
  itemType,
  itemName,
  itemCode,
  itemUnit,
  itemCategory,
  description,
  itemImage,
  salePrice,
  purchasePrice,
  wholesalePrice,
  openingStock,
  asOfDate,
  atPrice,
  minStockQty,
  itemLocation,
  taxPercent,
  discountRs,
  discountPercent,
  extraJson,
}) => {
  const query = `
    INSERT INTO item_catalog (
      user_id, item_type, item_name, item_code, item_unit, item_category, description, item_image,
      sale_price, purchase_price, wholesale_price, opening_stock, as_of_date, at_price, min_stock_qty, item_location,
      tax_percent, discount_rs, discount_percent, extra_json
    )
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20::jsonb)
    RETURNING *;
  `;
  const values = [
    userId,
    itemType || "product",
    itemName,
    itemCode || null,
    itemUnit || null,
    itemCategory || null,
    description || null,
    itemImage || null,
    salePrice || 0,
    purchasePrice || 0,
    wholesalePrice || 0,
    openingStock || 0,
    asOfDate || null,
    atPrice || 0,
    minStockQty || 0,
    itemLocation || null,
    taxPercent || 0,
    discountRs || 0,
    discountPercent || 0,
    JSON.stringify(extraJson || {}),
  ];
  const { rows } = await pool.query(query, values);
  return rows[0] || null;
};

const findItemsByUserId = async ({ userId, itemType }) => {
  const query = `
    SELECT *
    FROM item_catalog
    WHERE user_id = $1
      AND ($2::text IS NULL OR item_type = $2)
    ORDER BY id DESC;
  `;
  const { rows } = await pool.query(query, [userId, itemType || null]);
  return rows;
};

module.exports = {
  createItemCatalogTable,
  createItem,
  findItemsByUserId,
};
