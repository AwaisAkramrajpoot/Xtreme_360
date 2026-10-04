const { pool } = require("../config/db");

/**
 * Financial years
 * Closing a year locks its books: no transaction dated on or before the year's end date can be
 * created, edited, deleted or restored until the year is reopened. Years are closed in order
 * (oldest first) and reopened in reverse, so the locked period is always one continuous range.
 */

const createFinancialYearsTable = async () => {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS financial_years (
      id SERIAL PRIMARY KEY,
      user_id VARCHAR(36) NOT NULL REFERENCES users(user_id) ON DELETE CASCADE,
      start_date DATE NOT NULL,
      end_date DATE NOT NULL,
      closed_at TIMESTAMP NOT NULL DEFAULT NOW(),
      UNIQUE (user_id, start_date)
    );
  `);
};

const iso = (d) => (d instanceof Date ? d.toISOString().slice(0, 10) : String(d).slice(0, 10));
const pad = (n) => String(n).padStart(2, "0");

/** Last locked date (YYYY-MM-DD) or null when no year is closed. */
const getLockDate = async (userId, client = pool) => {
  const { rows } = await client.query(
    `SELECT TO_CHAR(MAX(end_date), 'YYYY-MM-DD') AS lock_date FROM financial_years WHERE user_id = $1`,
    [userId]
  );
  return rows[0]?.lock_date || null;
};

/** Parses YYYY-MM-DD, DD/MM/YYYY or DD-MM-YYYY (expense dates are free text). */
const toIsoDate = (value) => {
  if (!value) return null;
  if (value instanceof Date) return iso(value);
  const v = String(value).trim();
  let m = /^(\d{4})-(\d{2})-(\d{2})/.exec(v);
  if (m) return `${m[1]}-${m[2]}-${m[3]}`;
  m = /^(\d{1,2})[/-](\d{1,2})[/-](\d{4})$/.exec(v);
  if (m) return `${m[3]}-${pad(m[2])}-${pad(m[1])}`;
  return null;
};

const formatDisplay = (isoDate) => {
  const [y, m, d] = isoDate.split("-");
  return `${d}/${m}/${y}`;
};

/**
 * Throws a 423 error when any of the given dates falls inside a closed financial year.
 * Dates that cannot be parsed are ignored.
 */
const assertPeriodOpen = async (userId, ...dates) => {
  const lockDate = await getLockDate(userId);
  if (!lockDate) return;
  for (const date of dates) {
    const value = toIsoDate(date);
    if (value && value <= lockDate) {
      const error = new Error(
        `Books are closed up to ${formatDisplay(lockDate)}. Reopen that financial year to add or change entries dated ${formatDisplay(value)}.`
      );
      error.statusCode = 423;
      throw error;
    }
  }
};

/** Start of the financial year containing `date`, for a year starting in `startMonth` (1-12). */
const fyStart = (date, startMonth) => {
  const year = date.getMonth() + 1 >= startMonth ? date.getFullYear() : date.getFullYear() - 1;
  return new Date(Date.UTC(year, startMonth - 1, 1));
};

const addYears = (date, years) => new Date(Date.UTC(date.getUTCFullYear() + years, date.getUTCMonth(), 1));
const dayBefore = (date) => new Date(date.getTime() - 86400000);

/** Every financial year from the first recorded transaction to the current one, with status and totals. */
const listFinancialYears = async (userId, startMonth, periodTotals) => {
  const { rows } = await pool.query(
    `
      SELECT LEAST(
        (SELECT MIN(doc_date) FROM sales_documents WHERE user_id = $1),
        (SELECT MIN(income_date) FROM other_incomes WHERE user_id = $1),
        (SELECT MIN(created_at)::date FROM expenses WHERE user_id = $1)
      ) AS first_date
    `,
    [userId]
  );
  const closed = (
    await pool.query(
      `SELECT TO_CHAR(start_date, 'YYYY-MM-DD') AS start_date, TO_CHAR(end_date, 'YYYY-MM-DD') AS end_date, closed_at
       FROM financial_years WHERE user_id = $1 ORDER BY start_date`,
      [userId]
    )
  ).rows;

  const today = new Date();
  const first = rows[0]?.first_date ? new Date(rows[0].first_date) : today;
  let start = fyStart(first, startMonth);
  // Closed years may use an older start month; begin from the earliest closed year if earlier.
  if (closed[0] && new Date(closed[0].start_date) < start) start = new Date(`${closed[0].start_date}T00:00:00Z`);
  const current = fyStart(today, startMonth);
  const lockDate = closed.length ? closed[closed.length - 1].end_date : null;
  const todayIso = iso(today);

  const years = [];
  for (let s = start; s <= current; s = addYears(s, 1)) {
    const startDate = iso(s);
    const endDate = iso(dayBefore(addYears(s, 1)));
    const closedRow = closed.find((c) => c.start_date === startDate);
    const totals = await periodTotals({ userId, from: startDate, to: endDate });
    const netProfit =
      totals.sales - totals.sales_returns - (totals.purchases - totals.purchase_returns) + totals.other_income - totals.expenses;
    years.push({
      label: `FY ${s.getUTCFullYear()}${startMonth === 1 ? "" : `-${String(s.getUTCFullYear() + 1).slice(-2)}`}`,
      start_date: startDate,
      end_date: endDate,
      status: closedRow ? "closed" : endDate < todayIso ? "ended" : "current",
      closed_at: closedRow?.closed_at || null,
      totals: {
        sales: totals.sales,
        purchases: totals.purchases,
        expenses: totals.expenses,
        other_income: totals.other_income,
        net_profit: Number(netProfit.toFixed(2)),
      },
    });
  }

  // Only the oldest unclosed year that has ended can be closed; only the newest closed year can be reopened.
  const nextToClose = years.find((y) => y.status !== "closed");
  for (const y of years) {
    y.can_close = Boolean(nextToClose && y === nextToClose && y.status === "ended");
    y.can_reopen = y.status === "closed" && y.end_date === lockDate;
  }
  return { lock_date: lockDate, start_month: startMonth, years: years.reverse() };
};

const closeFinancialYear = async (userId, startDate, endDate) => {
  const lockDate = await getLockDate(userId);
  if (lockDate) {
    const expectedStart = iso(new Date(new Date(`${lockDate}T00:00:00Z`).getTime() + 86400000));
    if (startDate !== expectedStart) {
      const error = new Error("Close financial years in order, starting with the oldest open year.");
      error.statusCode = 409;
      throw error;
    }
  }
  if (endDate >= iso(new Date())) {
    const error = new Error("A financial year can only be closed after it has ended.");
    error.statusCode = 409;
    throw error;
  }
  await pool.query(`INSERT INTO financial_years (user_id, start_date, end_date) VALUES ($1, $2, $3)`, [userId, startDate, endDate]);
};

const reopenLatestFinancialYear = async (userId) => {
  const { rowCount } = await pool.query(
    `DELETE FROM financial_years WHERE id = (
       SELECT id FROM financial_years WHERE user_id = $1 ORDER BY end_date DESC LIMIT 1
     )`,
    [userId]
  );
  return rowCount > 0;
};

module.exports = {
  createFinancialYearsTable,
  getLockDate,
  assertPeriodOpen,
  toIsoDate,
  listFinancialYears,
  closeFinancialYear,
  reopenLatestFinancialYear,
};
