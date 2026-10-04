const { pool } = require("../config/db");

const createItemCategoriesTable = async () => {
  const query = `
    CREATE TABLE IF NOT EXISTS item_categories (
      id SERIAL PRIMARY KEY,
      user_id VARCHAR(36) NOT NULL REFERENCES users(user_id) ON DELETE CASCADE,
      name VARCHAR(160) NOT NULL,
      created_at TIMESTAMP DEFAULT NOW(),
      updated_at TIMESTAMP DEFAULT NOW()
    );
  `;
  await pool.query(query);
};

const createItemCategory = async ({ userId, name }) => {
  const query = `
    INSERT INTO item_categories (user_id, name)
    VALUES ($1, $2)
    RETURNING *;
  `;
  const { rows } = await pool.query(query, [userId, name]);
  return rows[0] || null;
};

const findItemCategoryByName = async ({ userId, name }) => {
  const query = `
    SELECT *
    FROM item_categories
    WHERE user_id = $1 AND LOWER(TRIM(name)) = LOWER(TRIM($2))
    LIMIT 1;
  `;
  const { rows } = await pool.query(query, [userId, name]);
  return rows[0] || null;
};

const findItemCategoriesByUserId = async (userId) => {
  const query = `
    SELECT *
    FROM item_categories
    WHERE user_id = $1
    ORDER BY id DESC;
  `;
  const { rows } = await pool.query(query, [userId]);
  return rows;
};

const deleteItemCategoryByIdAndUserId = async ({ id, userId }) => {
  const query = `
    DELETE FROM item_categories
    WHERE id = $1
      AND user_id = $2
    RETURNING id;
  `;
  const { rows } = await pool.query(query, [id, userId]);
  return rows[0] || null;
};

module.exports = {
  createItemCategoriesTable,
  createItemCategory,
  findItemCategoryByName,
  findItemCategoriesByUserId,
  deleteItemCategoryByIdAndUserId,
};
