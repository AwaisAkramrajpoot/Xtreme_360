const { pool } = require("../config/db");
const { findAccounts, findAccountById, findCashLedger } = require("./cashBankModel");

/**
 * Reports engine.
 *
 * Every report returns the same shape so the frontend can render any of them:
 *   { summary: [{ label, value, type }], columns: [{ key, label, type }], rows: [...],
 *     totals: { [columnKey]: number } | null, note?: string }
 * Column / summary types: "text" | "date" | "money" | "number" | "percent".
 *
 * Shared rules:
 * - Held POS bills and cancelled documents never count toward amounts.
 * - Expense dates are free text in the expenses table; they are parsed when they look like
 *   YYYY-MM-DD or DD/MM/YYYY, otherwise the creation date is used.
 */

const ACTIVE = `COALESCE(d.status, '') NOT IN ('cancelled', 'held')`;
const EXPENSE_DATE = `(CASE
  WHEN e.date ~ '^\\d{4}-\\d{2}-\\d{2}$' THEN e.date::date
  WHEN e.date ~ '^\\d{2}/\\d{2}/\\d{4}$' THEN to_date(e.date, 'DD/MM/YYYY')
  ELSE e.created_at::date
END)`;
const PARTY_OPENING = `(CASE WHEN TRIM(COALESCE(p.opening_balance, '')) ~ '^-?[0-9]+(\\.[0-9]+)?$'
  THEN TRIM(p.opening_balance)::numeric ELSE 0 END)`;
// Taxable value of a line (before tax), and its cost at the item's purchase price.
const LINE_VALUE = `(COALESCE(si.quantity, 0) * COALESCE(si.rate, 0) - COALESCE(si.discount, 0))`;
const LINE_COST = `(COALESCE(si.quantity, 0) * COALESCE(ic.purchase_price, 0))`;

const DOC_LABELS = {
  quotation: "Quotation",
  sale_order: "Sale Order",
  sales_invoice: "Sale",
  payment_in: "Payment In",
  sales_return: "Sale Return",
  delivery_note: "Delivery Note",
  purchase_order: "Purchase Order",
  purchase_bill: "Purchase",
  payment_out: "Payment Out",
  purchase_return: "Purchase Return",
};

const n = (value) => Number(Number(value || 0).toFixed(2));
const sum = (rows, key) => n(rows.reduce((total, row) => total + Number(row[key] || 0), 0));
const col = (key, label, type = "text") => ({ key, label, type });
const card = (label, value, type = "money") => ({ label, value, type });
const q = async (sql, params) => (await pool.query(sql, params)).rows;

const totalsFor = (rows, keys) => Object.fromEntries(keys.map((k) => [k, sum(rows, k)]));

/* ------------------------------------------------------------------ */
/* Document lists                                                      */
/* ------------------------------------------------------------------ */

const documentList = (docType, { withPayments }) => async ({ userId, from, to, partyId }) => {
  const params = [userId, docType, from, to];
  let where = `d.user_id = $1 AND d.doc_type = $2 AND d.doc_date BETWEEN $3 AND $4 AND COALESCE(d.status, '') <> 'held'`;
  if (partyId) {
    params.push(partyId);
    where += ` AND d.party_id = $${params.length}`;
  }
  const rows = (
    await q(
      `
        SELECT TO_CHAR(d.doc_date, 'YYYY-MM-DD') AS date, d.doc_no, COALESCE(d.party_name, '—') AS party,
               COALESCE(d.status, '') AS status, d.total_amount AS total,
               d.received_amount AS received, d.balance_due AS balance
        FROM sales_documents d
        WHERE ${where}
        ORDER BY d.doc_date DESC, d.id DESC
      `,
      params
    )
  ).map((r) => ({ ...r, total: n(r.total), received: n(r.received), balance: n(r.balance) }));

  const counted = rows.filter((r) => r.status !== "cancelled");
  const columns = [
    col("date", "Date", "date"),
    col("doc_no", "Number"),
    col("party", "Party"),
    col("status", "Status"),
    col("total", "Total", "money"),
  ];
  const summary = [card("Documents", counted.length, "number"), card("Total", sum(counted, "total"))];
  if (withPayments) {
    columns.push(col("received", docType === "purchase_bill" ? "Paid" : "Received", "money"), col("balance", "Balance", "money"));
    summary.push(
      card(docType === "purchase_bill" ? "Paid" : "Received", sum(counted, "received")),
      card("Balance due", sum(counted, "balance"))
    );
  }
  return {
    summary,
    columns,
    rows,
    totals: totalsFor(counted, withPayments ? ["total", "received", "balance"] : ["total"]),
    note: "Cancelled documents are listed but not included in totals.",
  };
};

/* ------------------------------------------------------------------ */
/* Day book / all transactions / cash flow                             */
/* ------------------------------------------------------------------ */

const transactionRows = async ({ userId, from, to }) => {
  const rows = await q(
    `
      SELECT * FROM (
        SELECT d.doc_date AS entry_date, d.id AS sort_id, d.doc_type AS type, d.doc_no AS number,
               COALESCE(d.party_name, '—') AS party, d.total_amount AS amount,
               CASE
                 WHEN d.doc_type = 'payment_in' THEN d.total_amount
                 WHEN d.doc_type = 'sales_invoice' AND d.channel = 'pos' THEN d.received_amount
                 ELSE 0
               END AS money_in,
               CASE WHEN d.doc_type = 'payment_out' THEN d.total_amount ELSE 0 END AS money_out
        FROM sales_documents d
        WHERE d.user_id = $1 AND ${ACTIVE} AND d.doc_date BETWEEN $2 AND $3
          AND d.doc_type NOT IN ('quotation', 'delivery_note', 'sale_order', 'purchase_order')
        UNION ALL
        SELECT ${EXPENSE_DATE}, e.id, 'expense', e.expense_no, COALESCE(NULLIF(e.category, ''), 'Expense'),
               e.total_amount, 0, e.total_amount
        FROM expenses e
        WHERE e.user_id = $1 AND ${EXPENSE_DATE} BETWEEN $2 AND $3
        UNION ALL
        SELECT o.income_date, o.id, 'other_income', o.income_no, o.category, o.amount, o.amount, 0
        FROM other_incomes o
        WHERE o.user_id = $1 AND o.income_date BETWEEN $2 AND $3
      ) t
      ORDER BY entry_date DESC, sort_id DESC
    `,
    [userId, from, to]
  );
  return rows.map((r) => ({
    date: r.entry_date ? new Date(r.entry_date).toISOString().slice(0, 10) : null,
    type: r.type === "expense" ? "Expense" : r.type === "other_income" ? "Other Income" : DOC_LABELS[r.type] || r.type,
    number: r.number || "—",
    party: r.party,
    amount: n(r.amount),
    money_in: n(r.money_in),
    money_out: n(r.money_out),
  }));
};

const transactionReport = async (filters) => {
  const rows = await transactionRows(filters);
  const moneyIn = sum(rows, "money_in");
  const moneyOut = sum(rows, "money_out");
  return {
    summary: [
      card("Transactions", rows.length, "number"),
      card("Money in", moneyIn),
      card("Money out", moneyOut),
      card("Net", n(moneyIn - moneyOut)),
    ],
    columns: [
      col("date", "Date", "date"),
      col("type", "Type"),
      col("number", "Number"),
      col("party", "Party / Details"),
      col("amount", "Amount", "money"),
      col("money_in", "Money In", "money"),
      col("money_out", "Money Out", "money"),
    ],
    rows,
    totals: totalsFor(rows, ["money_in", "money_out"]),
    note: "Money in/out counts payments, POS takings, other income and expenses. Credit sales and purchases show only their amount.",
  };
};

const cashFlowReport = async (filters) => {
  const rows = await transactionRows(filters);
  const byDate = new Map();
  for (const r of rows) {
    if (!r.money_in && !r.money_out) continue;
    const entry = byDate.get(r.date) || { date: r.date, inflow: 0, outflow: 0 };
    entry.inflow += r.money_in;
    entry.outflow += r.money_out;
    byDate.set(r.date, entry);
  }
  let running = 0;
  const ordered = [...byDate.values()].sort((a, b) => (a.date < b.date ? -1 : 1));
  const withRunning = ordered.map((r) => {
    running += r.inflow - r.outflow;
    return { date: r.date, inflow: n(r.inflow), outflow: n(r.outflow), net: n(r.inflow - r.outflow), running: n(running) };
  });
  const inflow = sum(withRunning, "inflow");
  const outflow = sum(withRunning, "outflow");
  return {
    summary: [card("Cash in", inflow), card("Cash out", outflow), card("Net cash flow", n(inflow - outflow))],
    columns: [
      col("date", "Date", "date"),
      col("inflow", "Inflow", "money"),
      col("outflow", "Outflow", "money"),
      col("net", "Net", "money"),
      col("running", "Cumulative", "money"),
    ],
    rows: withRunning.reverse(),
    totals: totalsFor(withRunning, ["inflow", "outflow", "net"]),
    note: "Inflow: payments received, POS takings and other income. Outflow: payments made and expenses. Transfers between cash and bank are excluded.",
  };
};

/* ------------------------------------------------------------------ */
/* Profit & loss, balance sheet, trial balance, overview               */
/* ------------------------------------------------------------------ */

const periodTotals = async ({ userId, from, to }) => {
  const [docs] = await q(
    `
      SELECT
        COALESCE(SUM(d.total_amount) FILTER (WHERE d.doc_type = 'sales_invoice'), 0) AS sales,
        COALESCE(SUM(d.total_amount) FILTER (WHERE d.doc_type = 'sales_return'), 0) AS sales_returns,
        COALESCE(SUM(d.total_amount) FILTER (WHERE d.doc_type = 'purchase_bill'), 0) AS purchases,
        COALESCE(SUM(d.total_amount) FILTER (WHERE d.doc_type = 'purchase_return'), 0) AS purchase_returns,
        COALESCE(SUM(d.total_amount) FILTER (WHERE d.doc_type = 'payment_in'), 0) AS payments_in,
        COALESCE(SUM(d.total_amount) FILTER (WHERE d.doc_type = 'payment_out'), 0) AS payments_out
      FROM sales_documents d
      WHERE d.user_id = $1 AND ${ACTIVE} AND d.doc_date BETWEEN $2 AND $3
    `,
    [userId, from, to]
  );
  const expenses = await q(
    `
      SELECT COALESCE(NULLIF(e.category, ''), 'Uncategorised') AS category, SUM(e.total_amount) AS total
      FROM expenses e
      WHERE e.user_id = $1 AND ${EXPENSE_DATE} BETWEEN $2 AND $3
      GROUP BY 1 ORDER BY 2 DESC
    `,
    [userId, from, to]
  );
  const [income] = await q(
    `SELECT COALESCE(SUM(amount), 0) AS total FROM other_incomes WHERE user_id = $1 AND income_date BETWEEN $2 AND $3`,
    [userId, from, to]
  );
  const t = Object.fromEntries(Object.entries(docs).map(([k, v]) => [k, n(v)]));
  t.other_income = n(income.total);
  t.expenses = sum(expenses, "total");
  t.expenseLines = expenses.map((e) => ({ category: e.category, total: n(e.total) }));
  return t;
};

const currentBalances = async (userId) => {
  const [[docs], [stock], banks, loans, cash] = await Promise.all([
    q(
      `
        SELECT
          COALESCE(SUM(d.balance_due) FILTER (WHERE d.doc_type = 'sales_invoice'), 0) AS receivable,
          COALESCE(SUM(d.balance_due) FILTER (WHERE d.doc_type = 'purchase_bill'), 0) AS payable
        FROM sales_documents d WHERE d.user_id = $1 AND ${ACTIVE}
      `,
      [userId]
    ),
    q(
      `
        SELECT COALESCE(SUM(GREATEST(COALESCE(opening_stock, 0), 0) * COALESCE(purchase_price, 0)), 0) AS value
        FROM item_catalog WHERE user_id = $1 AND COALESCE(item_type, 'product') = 'product'
      `,
      [userId]
    ),
    findAccounts({ userId, accountType: "bank" }),
    findAccounts({ userId, accountType: "loan" }),
    findCashLedger(userId),
  ]);
  return {
    receivable: n(docs.receivable),
    payable: n(docs.payable),
    stock: n(stock.value),
    cash: n(cash.balance),
    banks: banks.map((a) => ({ name: a.account_name, balance: n(a.current_balance) })),
    loans: loans.map((a) => ({ name: a.account_name, balance: n(a.current_balance) })),
  };
};

const profitLossReport = async (filters) => {
  const t = await periodTotals(filters);
  const netSales = n(t.sales - t.sales_returns);
  const netPurchases = n(t.purchases - t.purchase_returns);
  const grossProfit = n(netSales - netPurchases);
  const netProfit = n(grossProfit + t.other_income - t.expenses);
  const rows = [
    { section: "Income", particular: "Sales", amount: t.sales },
    { section: "Income", particular: "Less: Sales returns", amount: -t.sales_returns },
    { section: "Income", particular: "Net sales", amount: netSales, emphasis: true },
    { section: "Cost", particular: "Purchases", amount: t.purchases },
    { section: "Cost", particular: "Less: Purchase returns", amount: -t.purchase_returns },
    { section: "Cost", particular: "Net purchases", amount: netPurchases, emphasis: true },
    { section: "Result", particular: "Gross profit", amount: grossProfit, emphasis: true },
    { section: "Income", particular: "Other income", amount: t.other_income },
    ...t.expenseLines.map((e) => ({ section: "Expenses", particular: e.category, amount: e.total })),
    { section: "Expenses", particular: "Total expenses", amount: t.expenses, emphasis: true },
    { section: "Result", particular: "Net profit", amount: netProfit, emphasis: true },
  ];
  return {
    summary: [card("Net sales", netSales), card("Gross profit", grossProfit), card("Expenses", t.expenses), card("Net profit", netProfit)],
    columns: [col("section", "Section"), col("particular", "Particulars"), col("amount", "Amount", "money")],
    rows,
    totals: null,
    note: "Cost is based on purchases made in the period; changes in stock value are not included.",
  };
};

const balanceSheetReport = async ({ userId }) => {
  const b = await currentBalances(userId);
  const assets = [
    { section: "Assets", particular: "Cash in hand", amount: b.cash },
    ...b.banks.map((a) => ({ section: "Assets", particular: `Bank · ${a.name}`, amount: a.balance })),
    { section: "Assets", particular: "Receivables (unpaid invoices)", amount: b.receivable },
    { section: "Assets", particular: "Closing stock (at purchase price)", amount: b.stock },
  ];
  const liabilities = [
    { section: "Liabilities", particular: "Payables (unpaid bills)", amount: b.payable },
    ...b.loans.map((a) => ({ section: "Liabilities", particular: `Loan · ${a.name}`, amount: a.balance })),
  ];
  const totalAssets = sum(assets, "amount");
  const totalLiabilities = sum(liabilities, "amount");
  const equity = n(totalAssets - totalLiabilities);
  return {
    summary: [card("Total assets", totalAssets), card("Total liabilities", totalLiabilities), card("Owner's equity", equity)],
    columns: [col("section", "Section"), col("particular", "Particulars"), col("amount", "Amount", "money")],
    rows: [
      ...assets,
      { section: "Assets", particular: "Total assets", amount: totalAssets, emphasis: true },
      ...liabilities,
      { section: "Liabilities", particular: "Total liabilities", amount: totalLiabilities, emphasis: true },
      { section: "Equity", particular: "Owner's equity (assets − liabilities)", amount: equity, emphasis: true },
    ],
    totals: null,
    note: "Balances as of today.",
  };
};

const trialBalanceReport = async ({ userId }) => {
  const [t, b] = await Promise.all([periodTotals({ userId, from: "1900-01-01", to: "2999-12-31" }), currentBalances(userId)]);
  const rows = [
    { account: "Cash in hand", debit: Math.max(b.cash, 0), credit: Math.max(-b.cash, 0) },
    ...b.banks.map((a) => ({ account: `Bank · ${a.name}`, debit: Math.max(a.balance, 0), credit: Math.max(-a.balance, 0) })),
    { account: "Receivables", debit: b.receivable, credit: 0 },
    { account: "Closing stock", debit: b.stock, credit: 0 },
    { account: "Payables", debit: 0, credit: b.payable },
    ...b.loans.map((a) => ({ account: `Loan · ${a.name}`, debit: 0, credit: a.balance })),
    { account: "Sales", debit: 0, credit: t.sales },
    { account: "Sales returns", debit: t.sales_returns, credit: 0 },
    { account: "Purchases", debit: t.purchases, credit: 0 },
    { account: "Purchase returns", debit: 0, credit: t.purchase_returns },
    { account: "Other income", debit: 0, credit: t.other_income },
    { account: "Expenses", debit: t.expenses, credit: 0 },
  ].map((r) => ({ ...r, debit: n(r.debit), credit: n(r.credit) }));
  const diff = n(sum(rows, "debit") - sum(rows, "credit"));
  if (diff) {
    rows.push({ account: "Capital & opening balances (balancing figure)", debit: diff < 0 ? -diff : 0, credit: diff > 0 ? diff : 0 });
  }
  return {
    summary: [card("Total debit", sum(rows, "debit")), card("Total credit", sum(rows, "credit"))],
    columns: [col("account", "Account"), col("debit", "Debit", "money"), col("credit", "Credit", "money")],
    rows,
    totals: totalsFor(rows, ["debit", "credit"]),
    note: "All-time balances. Opening capital is not recorded separately, so it appears as the balancing figure.",
  };
};

const businessOverviewReport = async (filters) => {
  const [t, b] = await Promise.all([periodTotals(filters), currentBalances(filters.userId)]);
  const netProfit = n(t.sales - t.sales_returns - (t.purchases - t.purchase_returns) + t.other_income - t.expenses);
  const bank = sum(b.banks, "balance");
  const rows = [
    { metric: "Sales", period: "Selected period", value: t.sales },
    { metric: "Sales returns", period: "Selected period", value: t.sales_returns },
    { metric: "Purchases", period: "Selected period", value: t.purchases },
    { metric: "Purchase returns", period: "Selected period", value: t.purchase_returns },
    { metric: "Other income", period: "Selected period", value: t.other_income },
    { metric: "Expenses", period: "Selected period", value: t.expenses },
    { metric: "Net profit", period: "Selected period", value: netProfit },
    { metric: "Payments received", period: "Selected period", value: t.payments_in },
    { metric: "Payments made", period: "Selected period", value: t.payments_out },
    { metric: "Receivables", period: "Today", value: b.receivable },
    { metric: "Payables", period: "Today", value: b.payable },
    { metric: "Cash in hand", period: "Today", value: b.cash },
    { metric: "Bank balance", period: "Today", value: bank },
    { metric: "Stock value", period: "Today", value: b.stock },
  ];
  return {
    summary: [card("Sales", t.sales), card("Net profit", netProfit), card("Cash + bank", n(b.cash + bank)), card("Receivables", b.receivable)],
    columns: [col("metric", "Metric"), col("period", "Period"), col("value", "Value", "money")],
    rows,
    totals: null,
  };
};

/* ------------------------------------------------------------------ */
/* Party reports                                                       */
/* ------------------------------------------------------------------ */

const partyStatementReport = async ({ userId, from, to, partyId }) => {
  const [party] = await q(`SELECT p.*, ${PARTY_OPENING} AS opening FROM parties p WHERE p.id = $1 AND p.user_id = $2`, [partyId, userId]);
  if (!party) throw Object.assign(new Error("Party not found"), { statusCode: 404 });

  // Debit increases what the party owes you; credit reduces it.
  const entries = await q(
    `
      SELECT d.doc_date, d.id, d.doc_type, d.doc_no,
        CASE d.doc_type
          WHEN 'sales_invoice' THEN d.total_amount
          WHEN 'payment_out' THEN d.total_amount
          WHEN 'purchase_return' THEN d.total_amount
          ELSE 0 END AS debit,
        CASE d.doc_type
          WHEN 'payment_in' THEN d.total_amount
          WHEN 'sales_return' THEN d.total_amount
          WHEN 'purchase_bill' THEN d.total_amount
          WHEN 'sales_invoice' THEN CASE WHEN d.channel = 'pos' THEN d.received_amount ELSE 0 END
          ELSE 0 END AS credit
      FROM sales_documents d
      WHERE d.user_id = $1 AND d.party_id = $2 AND ${ACTIVE}
        AND d.doc_type IN ('sales_invoice', 'payment_in', 'sales_return', 'purchase_bill', 'payment_out', 'purchase_return')
        AND d.doc_date <= $3
      ORDER BY d.doc_date ASC, d.id ASC
    `,
    [userId, partyId, to]
  );

  let balance = Number(party.opening || 0);
  for (const e of entries) {
    if (e.doc_date && new Date(e.doc_date).toISOString().slice(0, 10) < from) balance += Number(e.debit) - Number(e.credit);
  }
  const opening = n(balance);
  const rows = [{ date: from, type: "Opening balance", number: "", debit: 0, credit: 0, balance: opening }];
  for (const e of entries) {
    const date = new Date(e.doc_date).toISOString().slice(0, 10);
    if (date < from) continue;
    balance += Number(e.debit) - Number(e.credit);
    rows.push({ date, type: DOC_LABELS[e.doc_type], number: e.doc_no || "—", debit: n(e.debit), credit: n(e.credit), balance: n(balance) });
  }
  return {
    summary: [
      card("Opening balance", opening),
      card("Total debit", sum(rows, "debit")),
      card("Total credit", sum(rows, "credit")),
      card(balance >= 0 ? "Closing (receivable)" : "Closing (payable)", n(Math.abs(balance))),
    ],
    columns: [
      col("date", "Date", "date"),
      col("type", "Type"),
      col("number", "Number"),
      col("debit", "Debit", "money"),
      col("credit", "Credit", "money"),
      col("balance", "Balance", "money"),
    ],
    rows,
    totals: totalsFor(rows, ["debit", "credit"]),
    note: "Positive balance = party owes you; negative = you owe the party.",
  };
};

const partyWiseProfitReport = async ({ userId, from, to }) => {
  const rows = (
    await q(
      `
        SELECT COALESCE(d.party_name, 'Walk-in') AS party,
               SUM(${LINE_VALUE}) AS sales, SUM(${LINE_COST}) AS cost
        FROM sales_documents d
        JOIN sales_document_items si ON si.document_id = d.id
        LEFT JOIN item_catalog ic ON ic.id = si.item_id AND ic.user_id = d.user_id
        WHERE d.user_id = $1 AND d.doc_type = 'sales_invoice' AND ${ACTIVE} AND d.doc_date BETWEEN $2 AND $3
        GROUP BY 1 ORDER BY 2 DESC
      `,
      [userId, from, to]
    )
  ).map((r) => {
    const sales = n(r.sales);
    const cost = n(r.cost);
    return { party: r.party, sales, cost, profit: n(sales - cost), margin: sales ? n(((sales - cost) / sales) * 100) : 0 };
  });
  return {
    summary: [card("Sales", sum(rows, "sales")), card("Cost", sum(rows, "cost")), card("Profit", sum(rows, "profit"))],
    columns: [
      col("party", "Party"),
      col("sales", "Sales (excl. tax)", "money"),
      col("cost", "Cost", "money"),
      col("profit", "Profit", "money"),
      col("margin", "Margin", "percent"),
    ],
    rows,
    totals: totalsFor(rows, ["sales", "cost", "profit"]),
    note: "Cost uses each item's current purchase price.",
  };
};

const itemPartyMatrix = async ({ userId, from, to, groupBy, filterColumn, filterValue }) => {
  const groupExpr = groupBy === "item" ? "si.item_name" : "COALESCE(d.party_name, 'Walk-in')";
  const rows = (
    await q(
      `
        SELECT ${groupExpr} AS name,
          COALESCE(SUM(si.quantity) FILTER (WHERE d.doc_type = 'sales_invoice'), 0) AS sale_qty,
          COALESCE(SUM(si.amount) FILTER (WHERE d.doc_type = 'sales_invoice'), 0) AS sale_amount,
          COALESCE(SUM(si.quantity) FILTER (WHERE d.doc_type = 'purchase_bill'), 0) AS purchase_qty,
          COALESCE(SUM(si.amount) FILTER (WHERE d.doc_type = 'purchase_bill'), 0) AS purchase_amount
        FROM sales_documents d
        JOIN sales_document_items si ON si.document_id = d.id
        WHERE d.user_id = $1 AND ${ACTIVE} AND d.doc_date BETWEEN $2 AND $3
          AND d.doc_type IN ('sales_invoice', 'purchase_bill') AND ${filterColumn} = $4
        GROUP BY 1 ORDER BY 1
      `,
      [userId, from, to, filterValue]
    )
  ).map((r) => ({
    name: r.name,
    sale_qty: n(r.sale_qty),
    sale_amount: n(r.sale_amount),
    purchase_qty: n(r.purchase_qty),
    purchase_amount: n(r.purchase_amount),
  }));
  return {
    summary: [card("Sale amount", sum(rows, "sale_amount")), card("Purchase amount", sum(rows, "purchase_amount"))],
    columns: [
      col("name", groupBy === "item" ? "Item" : "Party"),
      col("sale_qty", "Sale Qty", "number"),
      col("sale_amount", "Sale Amount", "money"),
      col("purchase_qty", "Purchase Qty", "number"),
      col("purchase_amount", "Purchase Amount", "money"),
    ],
    rows,
    totals: totalsFor(rows, ["sale_qty", "sale_amount", "purchase_qty", "purchase_amount"]),
  };
};

const partyOutstandingReport = async ({ userId }) => {
  const rows = (
    await q(
      `
        SELECT p.party_name AS party, COALESCE(p.party_type, '') AS type, ${PARTY_OPENING} AS opening,
          COALESCE(SUM(d.balance_due) FILTER (WHERE d.doc_type = 'sales_invoice'), 0) AS receivable,
          COALESCE(SUM(d.balance_due) FILTER (WHERE d.doc_type = 'purchase_bill'), 0) AS payable
        FROM parties p
        LEFT JOIN sales_documents d ON d.party_id = p.id AND d.user_id = p.user_id AND ${ACTIVE}
        WHERE p.user_id = $1
        GROUP BY p.id
        ORDER BY p.party_name
      `,
      [userId]
    )
  )
    .map((r) => ({
      party: r.party,
      type: r.type || "—",
      opening: n(r.opening),
      receivable: n(r.receivable),
      payable: n(r.payable),
      net: n(Number(r.opening) + Number(r.receivable) - Number(r.payable)),
    }))
    .filter((r) => r.opening || r.receivable || r.payable);
  return {
    summary: [card("To receive", sum(rows, "receivable")), card("To pay", sum(rows, "payable")), card("Parties", rows.length, "number")],
    columns: [
      col("party", "Party"),
      col("type", "Type"),
      col("opening", "Opening", "money"),
      col("receivable", "Receivable", "money"),
      col("payable", "Payable", "money"),
      col("net", "Net", "money"),
    ],
    rows,
    totals: totalsFor(rows, ["opening", "receivable", "payable", "net"]),
    note: "Parties with no balance are hidden.",
  };
};

const partyWiseSalePurchaseReport = async ({ userId, from, to }) => {
  const rows = (
    await q(
      `
        SELECT COALESCE(d.party_name, 'Walk-in') AS party,
          COUNT(*) FILTER (WHERE d.doc_type = 'sales_invoice') AS sale_count,
          COALESCE(SUM(d.total_amount) FILTER (WHERE d.doc_type = 'sales_invoice'), 0) AS sales,
          COUNT(*) FILTER (WHERE d.doc_type = 'purchase_bill') AS purchase_count,
          COALESCE(SUM(d.total_amount) FILTER (WHERE d.doc_type = 'purchase_bill'), 0) AS purchases
        FROM sales_documents d
        WHERE d.user_id = $1 AND ${ACTIVE} AND d.doc_date BETWEEN $2 AND $3 AND d.doc_type IN ('sales_invoice', 'purchase_bill')
        GROUP BY 1 ORDER BY 3 DESC
      `,
      [userId, from, to]
    )
  ).map((r) => ({
    party: r.party,
    sale_count: Number(r.sale_count),
    sales: n(r.sales),
    purchase_count: Number(r.purchase_count),
    purchases: n(r.purchases),
  }));
  return {
    summary: [card("Sales", sum(rows, "sales")), card("Purchases", sum(rows, "purchases"))],
    columns: [
      col("party", "Party"),
      col("sale_count", "Invoices", "number"),
      col("sales", "Sales", "money"),
      col("purchase_count", "Bills", "number"),
      col("purchases", "Purchases", "money"),
    ],
    rows,
    totals: totalsFor(rows, ["sale_count", "sales", "purchase_count", "purchases"]),
  };
};

/* ------------------------------------------------------------------ */
/* Item / stock reports                                                */
/* ------------------------------------------------------------------ */

const PRODUCTS = `FROM item_catalog i WHERE i.user_id = $1 AND COALESCE(i.item_type, 'product') = 'product'`;

const stockSummaryReport = async ({ userId }) => {
  const rows = (
    await q(
      `SELECT i.item_name AS item, COALESCE(NULLIF(i.item_category, ''), '—') AS category, COALESCE(i.item_unit, '') AS unit,
              COALESCE(i.opening_stock, 0) AS qty, COALESCE(i.purchase_price, 0) AS purchase_price, COALESCE(i.sale_price, 0) AS sale_price
       ${PRODUCTS} ORDER BY i.item_name`,
      [userId]
    )
  ).map((r) => ({
    item: r.item,
    category: r.category,
    unit: r.unit || "—",
    qty: n(r.qty),
    purchase_price: n(r.purchase_price),
    sale_price: n(r.sale_price),
    stock_value: n(Math.max(Number(r.qty), 0) * Number(r.purchase_price)),
    sale_value: n(Math.max(Number(r.qty), 0) * Number(r.sale_price)),
  }));
  return {
    summary: [card("Products", rows.length, "number"), card("Stock value", sum(rows, "stock_value")), card("Sale value", sum(rows, "sale_value"))],
    columns: [
      col("item", "Item"),
      col("category", "Category"),
      col("unit", "Unit"),
      col("qty", "Stock Qty", "number"),
      col("purchase_price", "Purchase Price", "money"),
      col("sale_price", "Sale Price", "money"),
      col("stock_value", "Stock Value", "money"),
      col("sale_value", "Sale Value", "money"),
    ],
    rows,
    totals: totalsFor(rows, ["qty", "stock_value", "sale_value"]),
    note: "Stock value uses purchase price; sale value uses sale price.",
  };
};

const stockDetailReport = async ({ userId, from, to }) => {
  const rows = (
    await q(
      `
        SELECT i.item_name AS item, COALESCE(i.opening_stock, 0) AS current_qty,
          COALESCE(SUM(si.quantity) FILTER (WHERE d.doc_type IN ('purchase_bill', 'sales_return')), 0) AS qty_in,
          COALESCE(SUM(si.quantity) FILTER (WHERE d.doc_type = 'purchase_return'
            OR (d.doc_type = 'sales_invoice' AND d.channel = 'pos')), 0) AS qty_out,
          COALESCE(SUM(si.quantity) FILTER (WHERE d.doc_type = 'sales_invoice'), 0) AS qty_sold
        FROM item_catalog i
        LEFT JOIN sales_document_items si ON si.item_id = i.id
        LEFT JOIN sales_documents d ON d.id = si.document_id AND d.user_id = i.user_id
          AND ${ACTIVE} AND d.doc_date BETWEEN $2 AND $3
        WHERE i.user_id = $1 AND COALESCE(i.item_type, 'product') = 'product'
        GROUP BY i.id ORDER BY i.item_name
      `,
      [userId, from, to]
    )
  ).map((r) => ({ item: r.item, qty_in: n(r.qty_in), qty_out: n(r.qty_out), qty_sold: n(r.qty_sold), current_qty: n(r.current_qty) }));
  return {
    summary: [card("Qty in", sum(rows, "qty_in"), "number"), card("Qty out", sum(rows, "qty_out"), "number"), card("Qty sold", sum(rows, "qty_sold"), "number")],
    columns: [
      col("item", "Item"),
      col("qty_in", "Qty In", "number"),
      col("qty_out", "Stock Out", "number"),
      col("qty_sold", "Qty Sold", "number"),
      col("current_qty", "Current Stock", "number"),
    ],
    rows,
    totals: totalsFor(rows, ["qty_in", "qty_out", "qty_sold", "current_qty"]),
    note: "Qty in: purchase bills and sales returns. Stock out: purchase returns and POS sales (which update stock). Qty sold includes all invoices.",
  };
};

const lowStockReport = async ({ userId }) => {
  const rows = (
    await q(
      `SELECT i.item_name AS item, COALESCE(NULLIF(i.item_category, ''), '—') AS category,
              COALESCE(i.opening_stock, 0) AS qty, COALESCE(i.min_stock_qty, 0) AS min_qty, COALESCE(i.purchase_price, 0) AS price
       ${PRODUCTS} AND COALESCE(i.min_stock_qty, 0) > 0 AND COALESCE(i.opening_stock, 0) <= i.min_stock_qty
       ORDER BY (COALESCE(i.min_stock_qty, 0) - COALESCE(i.opening_stock, 0)) DESC`,
      [userId]
    )
  ).map((r) => {
    const shortfall = n(Number(r.min_qty) - Number(r.qty));
    return { item: r.item, category: r.category, qty: n(r.qty), min_qty: n(r.min_qty), shortfall, reorder_cost: n(shortfall * Number(r.price)) };
  });
  return {
    summary: [card("Items low on stock", rows.length, "number"), card("Cost to restock", sum(rows, "reorder_cost"))],
    columns: [
      col("item", "Item"),
      col("category", "Category"),
      col("qty", "Stock Qty", "number"),
      col("min_qty", "Min Stock", "number"),
      col("shortfall", "Shortfall", "number"),
      col("reorder_cost", "Cost to Restock", "money"),
    ],
    rows,
    totals: totalsFor(rows, ["reorder_cost"]),
    note: "Only items with a minimum stock quantity set are checked.",
  };
};

const itemDetailReport = async ({ userId, from, to, itemId }) => {
  const [item] = await q(`SELECT item_name FROM item_catalog WHERE id = $1 AND user_id = $2`, [itemId, userId]);
  if (!item) throw Object.assign(new Error("Item not found"), { statusCode: 404 });
  const rows = (
    await q(
      `
        SELECT TO_CHAR(d.doc_date, 'YYYY-MM-DD') AS date, d.doc_type, d.doc_no, COALESCE(d.party_name, '—') AS party,
               si.quantity, si.rate, si.amount
        FROM sales_document_items si
        JOIN sales_documents d ON d.id = si.document_id
        WHERE d.user_id = $1 AND si.item_id = $2 AND ${ACTIVE} AND d.doc_date BETWEEN $3 AND $4
          AND d.doc_type IN ('sales_invoice', 'sales_return', 'purchase_bill', 'purchase_return')
        ORDER BY d.doc_date DESC, d.id DESC
      `,
      [userId, itemId, from, to]
    )
  ).map((r) => {
    const inbound = r.doc_type === "purchase_bill" || r.doc_type === "sales_return";
    return {
      date: r.date,
      type: DOC_LABELS[r.doc_type],
      number: r.doc_no || "—",
      party: r.party,
      qty_in: inbound ? n(r.quantity) : 0,
      qty_out: inbound ? 0 : n(r.quantity),
      rate: n(r.rate),
      amount: n(r.amount),
    };
  });
  return {
    summary: [card("Qty in", sum(rows, "qty_in"), "number"), card("Qty out", sum(rows, "qty_out"), "number"), card("Transactions", rows.length, "number")],
    columns: [
      col("date", "Date", "date"),
      col("type", "Type"),
      col("number", "Number"),
      col("party", "Party"),
      col("qty_in", "Qty In", "number"),
      col("qty_out", "Qty Out", "number"),
      col("rate", "Rate", "money"),
      col("amount", "Amount", "money"),
    ],
    rows,
    totals: totalsFor(rows, ["qty_in", "qty_out", "amount"]),
  };
};

const stockByCategoryReport = async ({ userId }) => {
  const rows = (
    await q(
      `SELECT COALESCE(NULLIF(i.item_category, ''), 'Uncategorised') AS category, COUNT(*) AS items,
              SUM(COALESCE(i.opening_stock, 0)) AS qty,
              SUM(GREATEST(COALESCE(i.opening_stock, 0), 0) * COALESCE(i.purchase_price, 0)) AS value
       ${PRODUCTS} GROUP BY 1 ORDER BY 4 DESC`,
      [userId]
    )
  ).map((r) => ({ category: r.category, items: Number(r.items), qty: n(r.qty), value: n(r.value) }));
  return {
    summary: [card("Categories", rows.length, "number"), card("Stock value", sum(rows, "value"))],
    columns: [col("category", "Category"), col("items", "Items", "number"), col("qty", "Stock Qty", "number"), col("value", "Stock Value", "money")],
    rows,
    totals: totalsFor(rows, ["items", "qty", "value"]),
  };
};

const itemWiseProfitReport = async ({ userId, from, to }) => {
  const rows = (
    await q(
      `
        SELECT si.item_name AS item, SUM(si.quantity) AS qty, SUM(${LINE_VALUE}) AS sales, SUM(${LINE_COST}) AS cost
        FROM sales_documents d
        JOIN sales_document_items si ON si.document_id = d.id
        LEFT JOIN item_catalog ic ON ic.id = si.item_id AND ic.user_id = d.user_id
        WHERE d.user_id = $1 AND d.doc_type = 'sales_invoice' AND ${ACTIVE} AND d.doc_date BETWEEN $2 AND $3
        GROUP BY 1 ORDER BY 3 DESC
      `,
      [userId, from, to]
    )
  ).map((r) => {
    const sales = n(r.sales);
    const cost = n(r.cost);
    return { item: r.item, qty: n(r.qty), sales, cost, profit: n(sales - cost), margin: sales ? n(((sales - cost) / sales) * 100) : 0 };
  });
  return {
    summary: [card("Sales", sum(rows, "sales")), card("Cost", sum(rows, "cost")), card("Profit", sum(rows, "profit"))],
    columns: [
      col("item", "Item"),
      col("qty", "Qty Sold", "number"),
      col("sales", "Sales (excl. tax)", "money"),
      col("cost", "Cost", "money"),
      col("profit", "Profit", "money"),
      col("margin", "Margin", "percent"),
    ],
    rows,
    totals: totalsFor(rows, ["qty", "sales", "cost", "profit"]),
    note: "Cost uses each item's current purchase price.",
  };
};

/* ------------------------------------------------------------------ */
/* Bank / loan statements                                              */
/* ------------------------------------------------------------------ */

const accountStatement = (accountType) => async ({ userId, from, to, accountId }) => {
  const account = await findAccountById({ userId, id: accountId });
  if (!account || account.account_type !== accountType) {
    throw Object.assign(new Error(accountType === "loan" ? "Loan account not found" : "Bank account not found"), { statusCode: 404 });
  }
  const entries = await q(
    `
      SELECT * FROM (
        SELECT t.txn_date AS entry_date, t.id AS sort_id,
          CASE t.txn_type
            WHEN 'bank_to_cash' THEN 'Transfer to cash'
            WHEN 'cash_to_bank' THEN 'Deposit from cash'
            WHEN 'bank_to_bank' THEN CASE WHEN t.to_account_id = $2 THEN 'Transfer in' ELSE 'Transfer out' END
            ELSE CASE WHEN t.amount < 0 THEN $4::text ELSE 'Balance increase' END
          END AS description,
          COALESCE(t.description, '') AS details,
          CASE WHEN t.to_account_id = $2 THEN t.amount ELSE -t.amount END AS amount
        FROM cash_bank_transactions t
        WHERE t.user_id = $1 AND (t.to_account_id = $2 OR t.from_account_id = $2)
        UNION ALL
        SELECT d.doc_date, d.id + 1000000000,
          CASE WHEN d.doc_type = 'payment_in' THEN 'Payment in' ELSE 'Payment out' END,
          CONCAT(COALESCE(d.doc_no, ''), ' · ', COALESCE(d.party_name, '')),
          CASE WHEN d.doc_type = 'payment_in' THEN d.total_amount ELSE -d.total_amount END
        FROM sales_documents d
        WHERE $5::boolean AND d.user_id = $1 AND d.doc_type IN ('payment_in', 'payment_out')
          AND COALESCE(d.status, '') <> 'cancelled'
          AND LOWER(COALESCE(d.payment_mode, '')) <> 'cash'
          AND LOWER(TRIM(COALESCE(d.bank_account, ''))) = LOWER(TRIM($3))
      ) s
      ORDER BY entry_date ASC, sort_id ASC
    `,
    [userId, accountId, account.account_name, accountType === "loan" ? "Repayment" : "Balance decrease", accountType === "bank"]
  );

  let balance = Number(account.opening_balance || 0);
  const iso = (d) => (d ? new Date(d).toISOString().slice(0, 10) : "");
  for (const e of entries) if (iso(e.entry_date) < from) balance += Number(e.amount);
  const opening = n(balance);
  const rows = [{ date: from, description: "Opening balance", details: "", money_in: 0, money_out: 0, balance: opening }];
  for (const e of entries) {
    const date = iso(e.entry_date);
    if (date < from || date > to) continue;
    const amount = Number(e.amount);
    balance += amount;
    rows.push({
      date,
      description: e.description,
      details: e.details,
      money_in: amount > 0 ? n(amount) : 0,
      money_out: amount < 0 ? n(-amount) : 0,
      balance: n(balance),
    });
  }
  const isLoan = accountType === "loan";
  return {
    summary: [
      card("Opening", opening),
      card(isLoan ? "Borrowed" : "Money in", sum(rows, "money_in")),
      card(isLoan ? "Repaid" : "Money out", sum(rows, "money_out")),
      card(isLoan ? "Outstanding" : "Closing balance", n(balance)),
    ],
    columns: [
      col("date", "Date", "date"),
      col("description", "Description"),
      col("details", "Details"),
      col("money_in", isLoan ? "Increase" : "Money In", "money"),
      col("money_out", isLoan ? "Repayment" : "Money Out", "money"),
      col("balance", isLoan ? "Outstanding" : "Balance", "money"),
    ],
    rows,
    totals: totalsFor(rows, ["money_in", "money_out"]),
  };
};

/* ------------------------------------------------------------------ */
/* Expenses                                                            */
/* ------------------------------------------------------------------ */

const expenseReport = async ({ userId, from, to }) => {
  const rows = (
    await q(
      `SELECT TO_CHAR(${EXPENSE_DATE}, 'YYYY-MM-DD') AS date, COALESCE(e.expense_no, '—') AS number,
              COALESCE(NULLIF(e.category, ''), 'Uncategorised') AS category, e.total_amount AS amount, COALESCE(e.notes, '') AS notes
       FROM expenses e WHERE e.user_id = $1 AND ${EXPENSE_DATE} BETWEEN $2 AND $3
       ORDER BY ${EXPENSE_DATE} DESC, e.id DESC`,
      [userId, from, to]
    )
  ).map((r) => ({ ...r, amount: n(r.amount) }));
  return {
    summary: [card("Expenses", rows.length, "number"), card("Total", sum(rows, "amount"))],
    columns: [col("date", "Date", "date"), col("number", "Number"), col("category", "Category"), col("amount", "Amount", "money"), col("notes", "Notes")],
    rows,
    totals: totalsFor(rows, ["amount"]),
  };
};

const expenseCategoryReport = async ({ userId, from, to }) => {
  const raw = await q(
    `SELECT COALESCE(NULLIF(e.category, ''), 'Uncategorised') AS category, COUNT(*) AS count, SUM(e.total_amount) AS amount
     FROM expenses e WHERE e.user_id = $1 AND ${EXPENSE_DATE} BETWEEN $2 AND $3
     GROUP BY 1 ORDER BY 3 DESC`,
    [userId, from, to]
  );
  const total = sum(raw, "amount");
  const rows = raw.map((r) => ({
    category: r.category,
    count: Number(r.count),
    amount: n(r.amount),
    share: total ? n((Number(r.amount) / total) * 100) : 0,
  }));
  return {
    summary: [card("Categories", rows.length, "number"), card("Total", total)],
    columns: [col("category", "Category"), col("count", "Expenses", "number"), col("amount", "Amount", "money"), col("share", "Share", "percent")],
    rows,
    totals: totalsFor(rows, ["count", "amount"]),
  };
};

/* ------------------------------------------------------------------ */
/* Other income                                                        */
/* ------------------------------------------------------------------ */

const otherIncomeReport = async ({ userId, from, to }) => {
  const rows = (
    await q(
      `SELECT TO_CHAR(o.income_date, 'YYYY-MM-DD') AS date, o.income_no AS number, o.category,
              o.payment_mode AS mode, o.amount, COALESCE(o.notes, '') AS notes
       FROM other_incomes o WHERE o.user_id = $1 AND o.income_date BETWEEN $2 AND $3
       ORDER BY o.income_date DESC, o.id DESC`,
      [userId, from, to]
    )
  ).map((r) => ({ ...r, amount: n(r.amount) }));
  return {
    summary: [card("Entries", rows.length, "number"), card("Total", sum(rows, "amount"))],
    columns: [
      col("date", "Date", "date"),
      col("number", "Number"),
      col("category", "Category"),
      col("mode", "Received In"),
      col("amount", "Amount", "money"),
      col("notes", "Notes"),
    ],
    rows,
    totals: totalsFor(rows, ["amount"]),
  };
};

const otherIncomeCategoryReport = async ({ userId, from, to }) => {
  const raw = await q(
    `SELECT o.category, COUNT(*) AS count, SUM(o.amount) AS amount
     FROM other_incomes o WHERE o.user_id = $1 AND o.income_date BETWEEN $2 AND $3
     GROUP BY 1 ORDER BY 3 DESC`,
    [userId, from, to]
  );
  const total = sum(raw, "amount");
  const rows = raw.map((r) => ({
    category: r.category,
    count: Number(r.count),
    amount: n(r.amount),
    share: total ? n((Number(r.amount) / total) * 100) : 0,
  }));
  return {
    summary: [card("Categories", rows.length, "number"), card("Total", total)],
    columns: [col("category", "Category"), col("count", "Entries", "number"), col("amount", "Amount", "money"), col("share", "Share", "percent")],
    rows,
    totals: totalsFor(rows, ["count", "amount"]),
  };
};

/* ------------------------------------------------------------------ */
/* Catalog                                                             */
/* ------------------------------------------------------------------ */

// filters: date = date range, asOf = no dates (current balances), party/item/account = required selector
const REPORT_GROUPS = [
  {
    key: "transaction",
    title: "Transaction",
    icon: "receipt_long",
    reports: [
      { key: "sale-report", title: "Sale Report", description: "Sales invoices with amounts received and due.", filters: ["date", "partyOptional"], run: documentList("sales_invoice", { withPayments: true }) },
      { key: "purchase-report", title: "Purchase Report", description: "Purchase bills with amounts paid and due.", filters: ["date", "partyOptional"], run: documentList("purchase_bill", { withPayments: true }) },
      { key: "day-book", title: "Day Book", description: "Every transaction for a single day.", filters: ["day"], run: transactionReport },
      { key: "all-transactions", title: "All Transactions", description: "Every sale, purchase, payment, return and expense.", filters: ["date"], run: transactionReport },
      { key: "profit-loss", title: "Profit & Loss", description: "Income, costs and expenses for a period.", filters: ["date"], run: profitLossReport },
      { key: "balance-sheet", title: "Balance Sheet", description: "Assets, liabilities and equity as of today.", filters: [], run: balanceSheetReport },
      { key: "trial-balance", title: "Trial Balance", description: "Debit and credit balances of every account.", filters: [], run: trialBalanceReport },
      { key: "cash-flow", title: "Cash Flow", description: "Money in and out by day.", filters: ["date"], run: cashFlowReport },
    ],
  },
  {
    key: "party",
    title: "Party Reports",
    icon: "groups",
    reports: [
      { key: "party-statement", title: "Party Statement", description: "Ledger of one party with running balance.", filters: ["date", "party"], run: partyStatementReport },
      { key: "party-wise-profit", title: "Party Wise Profit", description: "Profit earned from each customer.", filters: ["date"], run: partyWiseProfitReport },
      { key: "party-report-by-item", title: "Party Report by Item", description: "Items sold to / bought from one party.", filters: ["date", "party"], run: (f) => itemPartyMatrix({ ...f, groupBy: "item", filterColumn: "d.party_id", filterValue: f.partyId }) },
      { key: "party-outstanding", title: "Party Outstanding", description: "What each party owes you or you owe them.", filters: [], run: partyOutstandingReport },
      { key: "party-wise-sale-purchase", title: "Party Wise Sale / Purchase", description: "Sales and purchases per party.", filters: ["date"], run: partyWiseSalePurchaseReport },
    ],
  },
  {
    key: "stock",
    title: "Item / Stock Reports",
    icon: "inventory_2",
    reports: [
      { key: "stock-summary", title: "Stock Summary", description: "Current stock and value of every product.", filters: [], run: stockSummaryReport },
      { key: "stock-detail", title: "Stock Detail", description: "Stock movement per product for a period.", filters: ["date"], run: stockDetailReport },
      { key: "item-report-by-party", title: "Item Report by Party", description: "Who bought or supplied one item.", filters: ["date", "item"], run: (f) => itemPartyMatrix({ ...f, groupBy: "party", filterColumn: "si.item_id", filterValue: f.itemId }) },
      { key: "low-stock-summary", title: "Low Stock Summary", description: "Products at or below minimum stock.", filters: [], run: lowStockReport },
      { key: "item-detail", title: "Item Detail", description: "Every transaction of one item.", filters: ["date", "item"], run: itemDetailReport },
      { key: "stock-by-category", title: "Stock Summary by Category", description: "Stock quantity and value per category.", filters: [], run: stockByCategoryReport },
      { key: "item-wise-profit", title: "Item Wise Profit & Loss", description: "Profit earned on each item.", filters: ["date"], run: itemWiseProfitReport },
    ],
  },
  {
    key: "business",
    title: "Business Status",
    icon: "insights",
    reports: [
      { key: "business-overview", title: "Business Overview", description: "Key figures for a period at a glance.", filters: ["date"], run: businessOverviewReport },
      { key: "bank-statement", title: "Bank Statement", description: "Transactions and running balance of a bank account.", filters: ["date", "bankAccount"], run: accountStatement("bank") },
    ],
  },
  {
    key: "expense",
    title: "Expense Reports",
    icon: "payments",
    reports: [
      { key: "expense-report", title: "Expense Report", description: "Every expense in a period.", filters: ["date"], run: expenseReport },
      { key: "expense-category-report", title: "Expense Category Report", description: "Expense totals by category.", filters: ["date"], run: expenseCategoryReport },
    ],
  },
  {
    key: "orders",
    title: "Sale / Purchase Order Reports",
    icon: "assignment",
    reports: [
      { key: "sale-order-report", title: "Sale Order Report", description: "Sales orders and their status.", filters: ["date", "partyOptional"], run: documentList("sale_order", { withPayments: false }) },
      { key: "purchase-order-report", title: "Purchase Order Report", description: "Purchase orders and their status.", filters: ["date", "partyOptional"], run: documentList("purchase_order", { withPayments: false }) },
    ],
  },
  {
    key: "other-income",
    title: "Other Income",
    icon: "trending_up",
    reports: [
      { key: "other-income-report", title: "Other Income Report", description: "Every other-income entry in a period.", filters: ["date"], run: otherIncomeReport },
      { key: "other-income-category-report", title: "Other Income Category Report", description: "Other income totals by category.", filters: ["date"], run: otherIncomeCategoryReport },
    ],
  },
  {
    key: "loan",
    title: "Loan Reports",
    icon: "account_balance",
    reports: [
      { key: "loan-statement", title: "Loan Statement", description: "Borrowing and repayments of a loan account.", filters: ["date", "loanAccount"], run: accountStatement("loan") },
    ],
  },
];

const REPORTS = Object.fromEntries(REPORT_GROUPS.flatMap((g) => g.reports.map((r) => [r.key, { ...r, group: g.title }])));

const getCatalog = () =>
  REPORT_GROUPS.map((g) => ({
    key: g.key,
    title: g.title,
    icon: g.icon,
    reports: g.reports.map(({ key, title, description, filters }) => ({ key, title, description, filters })),
  }));

module.exports = { REPORTS, getCatalog, periodTotals };
