const { pool } = require("../config/db");

/**
 * Recycle bin
 * Deleting a record moves a full snapshot of its row here (in the same transaction), and
 * restoring re-inserts it with its original id, so references from other records keep working.
 * Entries are purged automatically after RETENTION_DAYS.
 */

const RETENTION_DAYS = 30;

/** Entity type → table and how to label it in the bin. */
const ENTITIES = {
  party: { table: "parties", label: (r) => r.party_name, kind: "Party" },
  employee: { table: "employees", label: (r) => r.employee_name, kind: "Employee" },
  expense: { table: "expenses", label: (r) => [r.expense_no, r.category].filter(Boolean).join(" · ") || "Expense", kind: "Expense" },
  other_income: { table: "other_incomes", label: (r) => `${r.income_no} · ${r.category}`, kind: "Other Income" },
  calendar_event: { table: "calendar_events", label: (r) => r.title, kind: "Calendar Event" },
};

const createRecycleBinTable = async () => {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS recycle_bin (
      id SERIAL PRIMARY KEY,
      user_id VARCHAR(36) NOT NULL REFERENCES users(user_id) ON DELETE CASCADE,
      entity_type VARCHAR(40) NOT NULL,
      entity_id INTEGER NOT NULL,
      kind VARCHAR(60) NOT NULL,
      label TEXT,
      amount NUMERIC(14,2),
      entry_date DATE,
      snapshot JSONB NOT NULL,
      deleted_at TIMESTAMP NOT NULL DEFAULT NOW()
    );
  `);
  await pool.query(`CREATE INDEX IF NOT EXISTS idx_recycle_bin_user ON recycle_bin (user_id, deleted_at DESC)`);
};

const addToBin = async (client, { userId, entityType, entityId, kind, label, amount = null, entryDate = null, snapshot }) => {
  await client.query(
    `INSERT INTO recycle_bin (user_id, entity_type, entity_id, kind, label, amount, entry_date, snapshot)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8::jsonb)`,
    [userId, entityType, entityId, kind, label || null, amount, entryDate, JSON.stringify(snapshot)]
  );
};

/** Deletes a simple record and stores it in the bin atomically. Returns the deleted row or null. */
const deleteToBin = async ({ userId, entityType, id }) => {
  const entity = ENTITIES[entityType];
  if (!entity) throw new Error(`Unsupported entity type: ${entityType}`);
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const { rows } = await client.query(
      `DELETE FROM ${entity.table} t WHERE t.id = $1 AND t.user_id = $2 RETURNING to_jsonb(t) AS snapshot`,
      [id, userId]
    );
    const row = rows[0]?.snapshot;
    if (!row) {
      await client.query("ROLLBACK");
      return null;
    }
    await addToBin(client, {
      userId,
      entityType,
      entityId: row.id,
      kind: entity.kind,
      label: entity.label(row),
      amount: row.total_amount ?? row.amount ?? null,
      entryDate: row.income_date || row.event_date || null,
      snapshot: row,
    });
    await client.query("COMMIT");
    return row;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
};

const purgeExpired = (userId) =>
  pool.query(`DELETE FROM recycle_bin WHERE user_id = $1 AND deleted_at < NOW() - INTERVAL '${RETENTION_DAYS} days'`, [userId]);

const listBin = async (userId) => {
  await purgeExpired(userId);
  const { rows } = await pool.query(
    `SELECT id, entity_type, entity_id, kind, label, amount, TO_CHAR(entry_date, 'YYYY-MM-DD') AS entry_date, deleted_at,
            GREATEST(0, ${RETENTION_DAYS} - EXTRACT(DAY FROM NOW() - deleted_at))::int AS days_left
     FROM recycle_bin WHERE user_id = $1 ORDER BY deleted_at DESC`,
    [userId]
  );
  return rows;
};

const findBinEntry = async (userId, id) =>
  (await pool.query(`SELECT * FROM recycle_bin WHERE id = $1 AND user_id = $2`, [id, userId])).rows[0] || null;

/** Re-inserts a simple snapshot row with its original id. */
const restoreSimple = async (client, entry) => {
  const entity = ENTITIES[entry.entity_type];
  const exists = await client.query(`SELECT 1 FROM ${entity.table} WHERE id = $1`, [entry.entity_id]);
  if (exists.rowCount) {
    const error = new Error("This record already exists and cannot be restored again.");
    error.statusCode = 409;
    throw error;
  }
  await client.query(`INSERT INTO ${entity.table} SELECT * FROM jsonb_populate_record(NULL::${entity.table}, $1::jsonb)`, [
    JSON.stringify(entry.snapshot),
  ]);
};

const deleteBinEntry = async (userId, id) =>
  (await pool.query(`DELETE FROM recycle_bin WHERE id = $1 AND user_id = $2`, [id, userId])).rowCount > 0;

const emptyBin = async (userId) => (await pool.query(`DELETE FROM recycle_bin WHERE user_id = $1`, [userId])).rowCount;

module.exports = {
  RETENTION_DAYS,
  ENTITIES,
  createRecycleBinTable,
  addToBin,
  deleteToBin,
  listBin,
  findBinEntry,
  restoreSimple,
  deleteBinEntry,
  emptyBin,
};
