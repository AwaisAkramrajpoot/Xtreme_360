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

/** Sections stored inside settings_json. Each is a flat object merged key-by-key on update. */
const SETTINGS_SECTIONS = [
  "item",
  "party",
  "general",
  "transaction",
  "invoicePrint",
  "reminders",
  "hub",
  "prefixes",
  "taxes",
];

const isPlainObject = (value) =>
  value !== null && typeof value === "object" && !Array.isArray(value);

const parseSettingsJson = (value) => {
  if (!value) return {};
  if (typeof value === "string") {
    try {
      const parsed = JSON.parse(value);
      return isPlainObject(parsed) ? parsed : {};
    } catch {
      return {};
    }
  }
  return isPlainObject(value) ? value : {};
};

/** Merges each incoming section into the stored one so partial updates never drop other keys. */
const mergeSettingsJson = (current, incoming) => {
  const next = { ...current };
  for (const [section, patch] of Object.entries(incoming || {})) {
    next[section] = { ...(isPlainObject(current[section]) ? current[section] : {}), ...patch };
  }
  return next;
};

const updateSettingsByUserId = async ({ userId, enableTax, enableDiscount, settingsJson }) => {
  // Ensure the row exists before locking it.
  await findSettingsByUserId(userId);

  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    // Row lock serialises concurrent toggles so one save cannot overwrite another.
    const locked = await client.query(
      `SELECT settings_json FROM user_settings WHERE user_id = $1 FOR UPDATE`,
      [userId]
    );
    const current = parseSettingsJson(locked.rows[0]?.settings_json);
    const nextJson = isPlainObject(settingsJson) ? mergeSettingsJson(current, settingsJson) : current;

    const { rows } = await client.query(
      `
        UPDATE user_settings
        SET
          enable_tax = COALESCE($2, enable_tax),
          enable_discount = COALESCE($3, enable_discount),
          settings_json = $4::jsonb,
          updated_at = NOW()
        WHERE user_id = $1
        RETURNING *;
      `,
      [
        userId,
        typeof enableTax === "boolean" ? enableTax : null,
        typeof enableDiscount === "boolean" ? enableDiscount : null,
        JSON.stringify(nextJson),
      ]
    );
    await client.query("COMMIT");
    return rows[0] || null;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
};

module.exports = {
  SETTINGS_SECTIONS,
  createUserSettingsTable,
  findSettingsByUserId,
  updateSettingsByUserId,
};
