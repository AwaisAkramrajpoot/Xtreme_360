const { pool } = require("../config/db");

const createUserSettingsTable = async () => {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS user_settings (
      id SERIAL PRIMARY KEY,
      user_id VARCHAR(36) NOT NULL UNIQUE REFERENCES users(user_id) ON DELETE CASCADE,
      enable_tax BOOLEAN NOT NULL DEFAULT TRUE,
      enable_discount BOOLEAN NOT NULL DEFAULT TRUE,
      settings_json JSONB DEFAULT '{}'::jsonb,
      created_at TIMESTAMP DEFAULT NOW(),
      updated_at TIMESTAMP DEFAULT NOW()
    );
  `);
};

const defaultSettings = () => ({
  enable_tax: true,
  enable_discount: true,
  settings_json: {},
});

const findSettingsByUserId = async (userId) => {
  const { rows } = await pool.query(
    `
      SELECT *
      FROM user_settings
      WHERE user_id = $1
      LIMIT 1
    `,
    [userId]
  );
  if (rows[0]) return rows[0];

  const defaults = defaultSettings();
  const insert = await pool.query(
    `
      INSERT INTO user_settings (user_id, enable_tax, enable_discount, settings_json)
      VALUES ($1, $2, $3, $4)
      ON CONFLICT (user_id) DO UPDATE SET updated_at = NOW()
      RETURNING *;
    `,
    [userId, defaults.enable_tax, defaults.enable_discount, JSON.stringify(defaults.settings_json)]
  );
  return insert.rows[0];
};

const updateSettingsByUserId = async ({ userId, enableTax, enableDiscount, settingsJson }) => {
  await findSettingsByUserId(userId);

  const { rows } = await pool.query(
    `
      UPDATE user_settings
      SET
        enable_tax = COALESCE($2, enable_tax),
        enable_discount = COALESCE($3, enable_discount),
        settings_json = COALESCE($4, settings_json),
        updated_at = NOW()
      WHERE user_id = $1
      RETURNING *;
    `,
    [
      userId,
      typeof enableTax === "boolean" ? enableTax : null,
      typeof enableDiscount === "boolean" ? enableDiscount : null,
      settingsJson ? JSON.stringify(settingsJson) : null,
    ]
  );
  return rows[0] || null;
};

module.exports = {
  createUserSettingsTable,
  findSettingsByUserId,
  updateSettingsByUserId,
};
