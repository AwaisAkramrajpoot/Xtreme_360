const { pool } = require("../config/db");

const createExpenseCategoriesTable = async () => {
  const query = `
    CREATE TABLE IF NOT EXISTS expense_categories (
      id SERIAL PRIMARY KEY,
      user_id VARCHAR(36) NOT NULL REFERENCES users(user_id) ON DELETE CASCADE,
      name VARCHAR(160) NOT NULL,
      created_at TIMESTAMP DEFAULT NOW(),
      updated_at TIMESTAMP DEFAULT NOW()
    );
  `;
  await pool.query(query);
};

const createExpensesTable = async () => {
  const query = `
    CREATE TABLE IF NOT EXISTS expenses (
      id SERIAL PRIMARY KEY,
      user_id VARCHAR(36) NOT NULL REFERENCES users(user_id) ON DELETE CASCADE,
      expense_no VARCHAR(40),
      date VARCHAR(20),
      category VARCHAR(160),
      total_amount NUMERIC(14,2) DEFAULT 0,
      notes TEXT,
      created_at TIMESTAMP DEFAULT NOW(),
      updated_at TIMESTAMP DEFAULT NOW()
    );
  `;
  await pool.query(query);
  // How the expense was paid, like Other Income: Cash, or Bank / Cheque / Online from bank_account.
  // Rows saved before this existed have NULL and are treated as Cash.
  await pool.query(`ALTER TABLE expenses ADD COLUMN IF NOT EXISTS payment_mode VARCHAR(20) DEFAULT 'Cash'`);
  await pool.query(`ALTER TABLE expenses ADD COLUMN IF NOT EXISTS bank_account VARCHAR(160)`);
};

/** Next "EXP-00001" style number, following the Other Income numbering. */
const nextExpenseNo = async (userId) => {
  const { rows } = await pool.query(
    `SELECT COALESCE(MAX(NULLIF(REGEXP_REPLACE(expense_no, '\\D', '', 'g'), '')::int), 0) AS max
     FROM expenses WHERE user_id = $1 AND expense_no ~ '^EXP-[0-9]+$'`,
    [userId]
  );
  return `EXP-${String(Number(rows[0].max) + 1).padStart(5, "0")}`;
};

/* ---------- expense categories ---------- */

const createExpenseCategory = async ({ userId, name }) => {
  const { rows } = await pool.query(
    `INSERT INTO expense_categories (user_id, name)
     VALUES ($1, $2)
     RETURNING *`,
    [userId, name]
  );
  return rows[0] || null;
};

const findExpenseCategoriesByUserId = async (userId) => {
  const { rows } = await pool.query(
    `SELECT * FROM expense_categories WHERE user_id = $1 ORDER BY name ASC`,
    [userId]
  );
  return rows;
};

const deleteExpenseCategoryByIdAndUserId = async ({ id, userId }) => {
  const { rows } = await pool.query(
    `DELETE FROM expense_categories WHERE id = $1 AND user_id = $2 RETURNING id`,
    [id, userId]
  );
  return rows[0] || null;
};

/* ---------- expenses ---------- */

const createExpense = async ({ userId, expenseNo, date, category, totalAmount, notes, paymentMode, bankAccount }) => {
  const { rows } = await pool.query(
    `INSERT INTO expenses (user_id, expense_no, date, category, total_amount, notes, payment_mode, bank_account)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
     RETURNING *`,
    [
      userId,
      expenseNo || (await nextExpenseNo(userId)),
      date || null,
      category || null,
      Number(totalAmount) || 0,
      notes || null,
      paymentMode || "Cash",
      bankAccount || null,
    ]
  );
  return rows[0] || null;
};

const findExpensesByUserId = async (userId) => {
  const { rows } = await pool.query(
    `SELECT * FROM expenses WHERE user_id = $1 ORDER BY id DESC`,
    [userId]
  );
  return rows;
};

const updateExpenseByIdAndUserId = async ({
  id,
  userId,
  expenseNo,
  date,
  category,
  totalAmount,
  notes,
  paymentMode,
  bankAccount,
}) => {
  const { rows } = await pool.query(
    `UPDATE expenses
     SET expense_no   = COALESCE($3, expense_no),
         date         = COALESCE($4, date),
         category     = COALESCE($5, category),
         total_amount = COALESCE($6, total_amount),
         notes        = COALESCE($7, notes),
         payment_mode = COALESCE($8, payment_mode),
         bank_account = CASE WHEN $8::text IS NULL THEN bank_account ELSE $9 END,
         updated_at   = NOW()
     WHERE id = $1 AND user_id = $2
     RETURNING *`,
    [
      id,
      userId,
      expenseNo || null,
      date || null,
      category || null,
      totalAmount !== undefined && totalAmount !== "" ? Number(totalAmount) : null,
      notes || null,
      paymentMode || null,
      bankAccount || null,
    ]
  );
  return rows[0] || null;
};

const deleteExpenseByIdAndUserId = async ({ id, userId }) => {
  const { rows } = await pool.query(
    `DELETE FROM expenses WHERE id = $1 AND user_id = $2 RETURNING id`,
    [id, userId]
  );
  return rows[0] || null;
};

module.exports = {
  createExpenseCategoriesTable,
  createExpensesTable,
  createExpenseCategory,
  findExpenseCategoriesByUserId,
  deleteExpenseCategoryByIdAndUserId,
  createExpense,
  nextExpenseNo,
  findExpensesByUserId,
  updateExpenseByIdAndUserId,
  deleteExpenseByIdAndUserId,
};
