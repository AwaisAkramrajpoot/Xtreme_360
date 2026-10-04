const { pool } = require("../config/db");

/**
 * Cash & Bank
 * - bank_accounts: bank accounts and loan accounts (account_type 'bank' | 'loan').
 * - cash_bank_transactions: transfers between cash and accounts, and balance adjustments.
 *
 * Balances are derived, never stored (other income counts like a payment in):
 *   bank = opening + transfers in − transfers out ± adjustments
 *          + Payment In − Payment Out made through that account (non-cash payment modes)
 *          − expenses paid from that account (non-cash payment modes)
 *   cash = Payment In (Cash) + POS cash sales − Payment Out (Cash) − expenses (Cash)
 *          + bank→cash − cash→bank ± cash adjustments
 *   loan = opening (amount borrowed) ± adjustments (repayments reduce it)
 */

const TXN_TYPES = ["bank_to_cash", "cash_to_bank", "bank_to_bank", "adjust_bank", "adjust_cash"];
const ACCOUNT_TYPES = ["bank", "loan"];

const createCashBankTables = async () => {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS bank_accounts (
      id SERIAL PRIMARY KEY,
      user_id VARCHAR(36) NOT NULL REFERENCES users(user_id) ON DELETE CASCADE,
      account_type VARCHAR(20) NOT NULL DEFAULT 'bank',
      account_name VARCHAR(160) NOT NULL,
      bank_name VARCHAR(160),
      account_number VARCHAR(80),
      opening_balance NUMERIC(14,2) DEFAULT 0,
      as_of_date DATE,
      notes TEXT,
      created_at TIMESTAMP DEFAULT NOW(),
      updated_at TIMESTAMP DEFAULT NOW()
    );
  `);
  await pool.query(`
    CREATE TABLE IF NOT EXISTS cash_bank_transactions (
      id SERIAL PRIMARY KEY,
      user_id VARCHAR(36) NOT NULL REFERENCES users(user_id) ON DELETE CASCADE,
      txn_type VARCHAR(30) NOT NULL,
      from_account_id INTEGER REFERENCES bank_accounts(id) ON DELETE CASCADE,
      to_account_id INTEGER REFERENCES bank_accounts(id) ON DELETE CASCADE,
      amount NUMERIC(14,2) NOT NULL,
      txn_date DATE NOT NULL DEFAULT CURRENT_DATE,
      description TEXT,
      created_at TIMESTAMP DEFAULT NOW()
    );
  `);
  await pool.query(`
    CREATE INDEX IF NOT EXISTS idx_cash_bank_txn_user ON cash_bank_transactions (user_id, txn_date);
  `);
};

/* ---------- accounts ---------- */

// Balance per account. Adjustments store a signed amount (+ add, − reduce).
const ACCOUNT_BALANCE_SQL = `
  SELECT
    a.*,
    (
      COALESCE(a.opening_balance, 0)
      + COALESCE((SELECT SUM(t.amount) FROM cash_bank_transactions t
                  WHERE t.user_id = a.user_id AND t.to_account_id = a.id), 0)
      - COALESCE((SELECT SUM(t.amount) FROM cash_bank_transactions t
                  WHERE t.user_id = a.user_id AND t.from_account_id = a.id), 0)
      + CASE WHEN a.account_type = 'bank' THEN
          COALESCE((SELECT SUM(CASE WHEN d.doc_type = 'payment_in' THEN d.total_amount ELSE -d.total_amount END)
                    FROM sales_documents d
                    WHERE d.user_id = a.user_id
                      AND d.doc_type IN ('payment_in', 'payment_out')
                      AND COALESCE(d.status, '') <> 'cancelled'
                      AND LOWER(COALESCE(d.payment_mode, '')) <> 'cash'
                      AND LOWER(TRIM(COALESCE(d.bank_account, ''))) = LOWER(TRIM(a.account_name))), 0)
        + COALESCE((SELECT SUM(o.amount) FROM other_incomes o
                    WHERE o.user_id = a.user_id AND LOWER(o.payment_mode) <> 'cash'
                      AND LOWER(TRIM(COALESCE(o.bank_account, ''))) = LOWER(TRIM(a.account_name))), 0)
        - COALESCE((SELECT SUM(e.total_amount) FROM expenses e
                    WHERE e.user_id = a.user_id AND LOWER(COALESCE(e.payment_mode, 'cash')) <> 'cash'
                      AND LOWER(TRIM(COALESCE(e.bank_account, ''))) = LOWER(TRIM(a.account_name))), 0)
        ELSE 0 END
    )::NUMERIC(14,2) AS current_balance
  FROM bank_accounts a
`;

const findAccounts = async ({ userId, accountType }) => {
  const params = [userId];
  let where = "a.user_id = $1";
  if (accountType) {
    params.push(accountType);
    where += ` AND a.account_type = $${params.length}`;
  }
  const { rows } = await pool.query(`${ACCOUNT_BALANCE_SQL} WHERE ${where} ORDER BY a.id DESC`, params);
  return rows;
};

const findAccountById = async ({ userId, id }) => {
  const { rows } = await pool.query(`${ACCOUNT_BALANCE_SQL} WHERE a.user_id = $1 AND a.id = $2`, [userId, id]);
  return rows[0] || null;
};

const isAccountNameTaken = async ({ userId, accountName, excludeId = null }) => {
  const params = [userId, accountName];
  let sql = `SELECT id FROM bank_accounts WHERE user_id = $1 AND LOWER(TRIM(account_name)) = LOWER(TRIM($2))`;
  if (excludeId) {
    params.push(excludeId);
    sql += ` AND id <> $3`;
  }
  const { rows } = await pool.query(`${sql} LIMIT 1`, params);
  return rows.length > 0;
};

const createAccount = async ({ userId, accountType, accountName, bankName, accountNumber, openingBalance, asOfDate, notes }) => {
  const { rows } = await pool.query(
    `
      INSERT INTO bank_accounts (user_id, account_type, account_name, bank_name, account_number, opening_balance, as_of_date, notes)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
      RETURNING id
    `,
    [userId, accountType, accountName, bankName || null, accountNumber || null, openingBalance || 0, asOfDate || null, notes || null]
  );
  return findAccountById({ userId, id: rows[0].id });
};

const updateAccount = async ({ userId, id, accountName, bankName, accountNumber, openingBalance, asOfDate, notes }) => {
  const { rowCount } = await pool.query(
    `
      UPDATE bank_accounts
      SET account_name = COALESCE($3, account_name),
          bank_name = $4,
          account_number = $5,
          opening_balance = COALESCE($6, opening_balance),
          as_of_date = $7,
          notes = $8,
          updated_at = NOW()
      WHERE id = $1 AND user_id = $2
    `,
    [id, userId, accountName || null, bankName || null, accountNumber || null, openingBalance, asOfDate || null, notes || null]
  );
  return rowCount ? findAccountById({ userId, id }) : null;
};

const deleteAccount = async ({ userId, id }) => {
  const { rowCount } = await pool.query(`DELETE FROM bank_accounts WHERE id = $1 AND user_id = $2`, [id, userId]);
  return rowCount > 0;
};

/* ---------- transactions ---------- */

const createTransaction = async ({ userId, txnType, fromAccountId, toAccountId, amount, txnDate, description }) => {
  const { rows } = await pool.query(
    `
      INSERT INTO cash_bank_transactions (user_id, txn_type, from_account_id, to_account_id, amount, txn_date, description)
      VALUES ($1,$2,$3,$4,$5,COALESCE($6::date, CURRENT_DATE),$7)
      RETURNING *
    `,
    [userId, txnType, fromAccountId || null, toAccountId || null, amount, txnDate || null, description || null]
  );
  return rows[0];
};

const findTransactions = async ({ userId, txnType }) => {
  const params = [userId];
  let where = "t.user_id = $1";
  if (txnType) {
    params.push(txnType);
    where += ` AND t.txn_type = $2`;
  }
  const { rows } = await pool.query(
    `
      SELECT t.*, fa.account_name AS from_account_name, ta.account_name AS to_account_name
      FROM cash_bank_transactions t
      LEFT JOIN bank_accounts fa ON fa.id = t.from_account_id
      LEFT JOIN bank_accounts ta ON ta.id = t.to_account_id
      WHERE ${where}
      ORDER BY t.txn_date DESC, t.id DESC
    `,
    params
  );
  return rows;
};

const deleteTransaction = async ({ userId, id }) => {
  const { rowCount } = await pool.query(`DELETE FROM cash_bank_transactions WHERE id = $1 AND user_id = $2`, [id, userId]);
  return rowCount > 0;
};

/* ---------- cash in hand ---------- */

/** Every cash movement, newest first. Amount is signed: + money in, − money out. */
const findCashLedger = async (userId) => {
  const { rows } = await pool.query(
    `
      SELECT * FROM (
        SELECT 'payment_in' AS source, d.id::text AS ref_id, d.doc_date AS entry_date,
               CONCAT('Payment In ', COALESCE(d.doc_no, ''), ' · ', COALESCE(d.party_name, '')) AS description,
               d.total_amount AS amount
        FROM sales_documents d
        WHERE d.user_id = $1 AND d.doc_type = 'payment_in' AND COALESCE(d.status, '') <> 'cancelled'
          AND LOWER(COALESCE(d.payment_mode, 'cash')) = 'cash'
        UNION ALL
        SELECT 'pos', d.id::text, d.doc_date,
               CONCAT('POS sale ', COALESCE(d.doc_no, '')),
               pos_cash.amount
        FROM sales_documents d
        CROSS JOIN LATERAL (
          SELECT LEAST(
            COALESCE(d.received_amount, 0),
            CASE
              WHEN COALESCE(d.payments_json, '') LIKE '[%' THEN COALESCE((
                SELECT SUM((p->>'amount')::numeric)
                FROM jsonb_array_elements(d.payments_json::jsonb) p
                WHERE LOWER(COALESCE(p->>'mode', '')) = 'cash'
              ), 0)
              WHEN LOWER(COALESCE(d.payment_mode, 'cash')) = 'cash' THEN COALESCE(d.received_amount, 0)
              ELSE 0
            END
          ) AS amount
        ) pos_cash
        WHERE d.user_id = $1 AND d.doc_type = 'sales_invoice' AND d.channel = 'pos'
          AND COALESCE(d.status, '') NOT IN ('held', 'cancelled')
          AND pos_cash.amount > 0
        UNION ALL
        SELECT 'payment_out', d.id::text, d.doc_date,
               CONCAT('Payment Out ', COALESCE(d.doc_no, ''), ' · ', COALESCE(d.party_name, '')),
               -d.total_amount
        FROM sales_documents d
        WHERE d.user_id = $1 AND d.doc_type = 'payment_out' AND COALESCE(d.status, '') <> 'cancelled'
          AND LOWER(COALESCE(d.payment_mode, 'cash')) = 'cash'
        UNION ALL
        SELECT 'other_income', o.id::text, o.income_date,
               CONCAT('Other income ', o.income_no, ' · ', o.category),
               o.amount
        FROM other_incomes o
        WHERE o.user_id = $1 AND LOWER(o.payment_mode) = 'cash'
        UNION ALL
        SELECT 'expense', e.id::text, e.created_at::date,
               CONCAT('Expense ', COALESCE(e.expense_no, ''), ' · ', COALESCE(e.category, '')),
               -e.total_amount
        FROM expenses e
        WHERE e.user_id = $1 AND LOWER(COALESCE(e.payment_mode, 'cash')) = 'cash'
        UNION ALL
        SELECT t.txn_type, t.id::text, t.txn_date,
               COALESCE(NULLIF(t.description, ''), CASE t.txn_type
                 WHEN 'bank_to_cash' THEN 'Bank to cash transfer'
                 WHEN 'cash_to_bank' THEN 'Cash to bank transfer'
                 ELSE 'Cash adjustment'
               END),
               CASE t.txn_type
                 WHEN 'bank_to_cash' THEN t.amount
                 WHEN 'cash_to_bank' THEN -t.amount
                 ELSE t.amount
               END
        FROM cash_bank_transactions t
        WHERE t.user_id = $1 AND t.txn_type IN ('bank_to_cash', 'cash_to_bank', 'adjust_cash')
      ) ledger
      ORDER BY entry_date DESC NULLS LAST
    `,
    [userId]
  );
  const balance = rows.reduce((sum, row) => sum + Number(row.amount || 0), 0);
  return { balance: Number(balance.toFixed(2)), entries: rows };
};

/* ---------- cheques ---------- */

const findCheques = async (userId) => {
  const { rows } = await pool.query(
    `
      SELECT id, doc_type, doc_no, party_name, doc_date, total_amount, reference_no, bank_account, status
      FROM sales_documents
      WHERE user_id = $1 AND doc_type IN ('payment_in', 'payment_out') AND LOWER(COALESCE(payment_mode, '')) = 'cheque'
      ORDER BY doc_date DESC NULLS LAST, id DESC
    `,
    [userId]
  );
  return rows;
};

const getBankBalanceTotal = async (userId) => {
  const accounts = await findAccounts({ userId, accountType: "bank" });
  return accounts.reduce((sum, a) => sum + Number(a.current_balance || 0), 0);
};

module.exports = {
  TXN_TYPES,
  ACCOUNT_TYPES,
  createCashBankTables,
  findAccounts,
  findAccountById,
  isAccountNameTaken,
  createAccount,
  updateAccount,
  deleteAccount,
  createTransaction,
  findTransactions,
  deleteTransaction,
  findCashLedger,
  findCheques,
  getBankBalanceTotal,
};
