const { pool } = require("../config/db");

const createOtherIncomeTable = async () => {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS other_incomes (
      id SERIAL PRIMARY KEY,
      user_id VARCHAR(36) NOT NULL REFERENCES users(user_id) ON DELETE CASCADE,
      income_no VARCHAR(40) NOT NULL,
      income_date DATE NOT NULL DEFAULT CURRENT_DATE,
      category VARCHAR(120) NOT NULL,
      amount NUMERIC(14,2) NOT NULL,
      payment_mode VARCHAR(40) NOT NULL DEFAULT 'Cash',
      bank_account VARCHAR(160),
      notes TEXT,
      created_at TIMESTAMP DEFAULT NOW(),
      updated_at TIMESTAMP DEFAULT NOW()
    );
  `);
  await pool.query(`CREATE INDEX IF NOT EXISTS idx_other_incomes_user_date ON other_incomes (user_id, income_date)`);
};

const SELECT = `
  SELECT id, income_no, TO_CHAR(income_date, 'YYYY-MM-DD') AS income_date, category, amount,
         payment_mode, bank_account, notes, created_at, updated_at
  FROM other_incomes
`;

const nextIncomeNo = async (userId) => {
  const { rows } = await pool.query(
    `SELECT COALESCE(MAX(NULLIF(REGEXP_REPLACE(income_no, '\\D', '', 'g'), '')::int), 0) AS max
     FROM other_incomes WHERE user_id = $1 AND income_no ~ '^OI-[0-9]+$'`,
    [userId]
  );
  return `OI-${String(Number(rows[0].max) + 1).padStart(5, "0")}`;
};

const findOtherIncomes = async (userId) => (await pool.query(`${SELECT} WHERE user_id = $1 ORDER BY income_date DESC, id DESC`, [userId])).rows;

const findOtherIncomeById = async ({ userId, id }) =>
  (await pool.query(`${SELECT} WHERE user_id = $1 AND id = $2`, [userId, id])).rows[0] || null;

const createOtherIncome = async ({ userId, incomeDate, category, amount, paymentMode, bankAccount, notes }) => {
  const incomeNo = await nextIncomeNo(userId);
  const { rows } = await pool.query(
    `INSERT INTO other_incomes (user_id, income_no, income_date, category, amount, payment_mode, bank_account, notes)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`,
    [userId, incomeNo, incomeDate, category, amount, paymentMode, bankAccount || null, notes || null]
  );
  return findOtherIncomeById({ userId, id: rows[0].id });
};

const updateOtherIncome = async ({ userId, id, incomeDate, category, amount, paymentMode, bankAccount, notes }) => {
  const { rowCount } = await pool.query(
    `UPDATE other_incomes
     SET income_date = $3, category = $4, amount = $5, payment_mode = $6, bank_account = $7, notes = $8, updated_at = NOW()
     WHERE id = $1 AND user_id = $2`,
    [id, userId, incomeDate, category, amount, paymentMode, bankAccount || null, notes || null]
  );
  return rowCount ? findOtherIncomeById({ userId, id }) : null;
};

const deleteOtherIncome = async ({ userId, id }) =>
  (await pool.query(`DELETE FROM other_incomes WHERE id = $1 AND user_id = $2`, [id, userId])).rowCount > 0;

module.exports = {
  createOtherIncomeTable,
  nextIncomeNo,
  findOtherIncomes,
  createOtherIncome,
  updateOtherIncome,
  deleteOtherIncome,
};
