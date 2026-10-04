const { pool } = require("../config/db");
const { getBankBalanceTotal } = require("./cashBankModel");

const num = (value) => Number(Number(value || 0).toFixed(2));

/** Documents that count toward totals (held POS bills and cancelled documents do not). */
const ACTIVE_DOC = `COALESCE(status, '') NOT IN ('cancelled', 'held')`;
const THIS_MONTH = `doc_date >= date_trunc('month', CURRENT_DATE)`;
const LAST_MONTH = `doc_date >= date_trunc('month', CURRENT_DATE) - INTERVAL '1 month'
                    AND doc_date < date_trunc('month', CURRENT_DATE)`;

const getDashboardSummary = async (userId) => {
  const [flows, balances, quotations, cancelled, cashFlow, inventory, monthly, bankBalance] = await Promise.all([
    // This month vs last month per document type
    pool.query(
      `
        SELECT doc_type,
               COALESCE(SUM(total_amount) FILTER (WHERE ${THIS_MONTH}), 0) AS current,
               COALESCE(SUM(total_amount) FILTER (WHERE ${LAST_MONTH}), 0) AS previous
        FROM sales_documents
        WHERE user_id = $1 AND ${ACTIVE_DOC}
          AND doc_type IN ('sales_invoice', 'sales_return', 'purchase_bill', 'purchase_return')
        GROUP BY doc_type
      `,
      [userId]
    ),
    // Outstanding balances (all time)
    pool.query(
      `
        SELECT
          COALESCE(SUM(balance_due) FILTER (WHERE doc_type = 'sales_invoice'), 0) AS receivable,
          COALESCE(SUM(balance_due) FILTER (WHERE doc_type = 'purchase_bill'), 0) AS payable
        FROM sales_documents
        WHERE user_id = $1 AND ${ACTIVE_DOC}
      `,
      [userId]
    ),
    // Quotations created this month by status
    pool.query(
      `
        SELECT
          COUNT(*) FILTER (WHERE status IN ('draft', 'sent')) AS pending,
          COUNT(*) FILTER (WHERE status = 'approved') AS approved,
          COUNT(*) FILTER (WHERE status = 'rejected') AS rejected,
          COUNT(*) AS total
        FROM sales_documents
        WHERE user_id = $1 AND doc_type = 'quotation' AND ${THIS_MONTH}
      `,
      [userId]
    ),
    pool.query(
      `
        SELECT COUNT(*) AS count, COALESCE(SUM(total_amount), 0) AS value
        FROM sales_documents
        WHERE user_id = $1 AND doc_type = 'sales_invoice' AND status = 'cancelled'
      `,
      [userId]
    ),
    // Cash flow: money received − money paid (payments, POS takings, other income, expenses)
    pool.query(
      `
        SELECT
          COALESCE(SUM(amount) FILTER (WHERE entry_date >= date_trunc('month', CURRENT_DATE)), 0) AS current,
          COALESCE(SUM(amount) FILTER (
            WHERE entry_date >= date_trunc('month', CURRENT_DATE) - INTERVAL '1 month'
              AND entry_date < date_trunc('month', CURRENT_DATE)
          ), 0) AS previous
        FROM (
          SELECT doc_date AS entry_date,
                 CASE WHEN doc_type = 'payment_out' THEN -total_amount ELSE total_amount END AS amount
          FROM sales_documents
          WHERE user_id = $1 AND doc_type IN ('payment_in', 'payment_out') AND ${ACTIVE_DOC}
          UNION ALL
          SELECT doc_date, received_amount
          FROM sales_documents
          WHERE user_id = $1 AND doc_type = 'sales_invoice' AND channel = 'pos' AND ${ACTIVE_DOC}
          UNION ALL
          SELECT created_at::date, -total_amount FROM expenses WHERE user_id = $1
          UNION ALL
          SELECT income_date, amount FROM other_incomes WHERE user_id = $1
        ) movements
      `,
      [userId]
    ),
    // Inventory: stocked products valued at purchase price
    pool.query(
      `
        WITH stock AS (
          SELECT i.id,
                 COALESCE(i.opening_stock, 0) AS qty,
                 COALESCE(i.opening_stock, 0) * COALESCE(i.purchase_price, 0) AS value,
                 COALESCE(i.min_stock_qty, 0) AS min_qty,
                 EXISTS (
                   SELECT 1
                   FROM sales_document_items si
                   JOIN sales_documents d ON d.id = si.document_id
                   WHERE si.item_id = i.id AND d.user_id = i.user_id
                     AND d.doc_type = 'sales_invoice' AND d.doc_date >= CURRENT_DATE - INTERVAL '90 days'
                 ) AS sold_recently
          FROM item_catalog i
          WHERE i.user_id = $1 AND COALESCE(i.item_type, 'product') = 'product'
        )
        SELECT
          COUNT(*) FILTER (WHERE qty > 0) AS in_stock_count,
          COALESCE(SUM(value) FILTER (WHERE qty > 0), 0) AS in_stock_value,
          COUNT(*) FILTER (WHERE min_qty > 0 AND qty <= min_qty) AS low_count,
          COALESCE(SUM(value) FILTER (WHERE min_qty > 0 AND qty <= min_qty), 0) AS low_value,
          COUNT(*) FILTER (WHERE qty > 0 AND NOT sold_recently) AS dead_count,
          COALESCE(SUM(value) FILTER (WHERE qty > 0 AND NOT sold_recently), 0) AS dead_value,
          COUNT(*) AS product_count
        FROM stock
      `,
      [userId]
    ),
    // Sales vs purchases for the last 6 months (including this one)
    pool.query(
      `
        SELECT TO_CHAR(m.month, 'YYYY-MM') AS month,
               COALESCE(SUM(d.total_amount) FILTER (WHERE d.doc_type = 'sales_invoice'), 0) AS sales,
               COALESCE(SUM(d.total_amount) FILTER (WHERE d.doc_type = 'purchase_bill'), 0) AS purchases
        FROM generate_series(
               date_trunc('month', CURRENT_DATE) - INTERVAL '5 months',
               date_trunc('month', CURRENT_DATE),
               INTERVAL '1 month'
             ) AS m(month)
        LEFT JOIN sales_documents d
          ON d.user_id = $1
         AND d.doc_type IN ('sales_invoice', 'purchase_bill')
         AND COALESCE(d.status, '') NOT IN ('cancelled', 'held')
         AND date_trunc('month', d.doc_date) = m.month
        GROUP BY m.month
        ORDER BY m.month
      `,
      [userId]
    ),
    getBankBalanceTotal(userId),
  ]);

  const byType = Object.fromEntries(flows.rows.map((r) => [r.doc_type, r]));
  const flow = (type) => ({ current: num(byType[type]?.current), previous: num(byType[type]?.previous) });
  const inv = inventory.rows[0] || {};
  const q = quotations.rows[0] || {};

  return {
    sales: flow("sales_invoice"),
    salesReturns: flow("sales_return"),
    purchases: flow("purchase_bill"),
    purchaseReturns: flow("purchase_return"),
    cashFlow: { current: num(cashFlow.rows[0]?.current), previous: num(cashFlow.rows[0]?.previous) },
    receivable: num(balances.rows[0]?.receivable),
    payable: num(balances.rows[0]?.payable),
    bankBalance: num(bankBalance),
    quotations: {
      pending: Number(q.pending || 0),
      approved: Number(q.approved || 0),
      rejected: Number(q.rejected || 0),
      total: Number(q.total || 0),
    },
    cancelledInvoices: {
      count: Number(cancelled.rows[0]?.count || 0),
      value: num(cancelled.rows[0]?.value),
    },
    inventory: {
      productCount: Number(inv.product_count || 0),
      inStock: { count: Number(inv.in_stock_count || 0), value: num(inv.in_stock_value) },
      lowStock: { count: Number(inv.low_count || 0), value: num(inv.low_value) },
      deadStock: { count: Number(inv.dead_count || 0), value: num(inv.dead_value) },
    },
    monthly: monthly.rows.map((r) => ({ month: r.month, sales: num(r.sales), purchases: num(r.purchases) })),
  };
};

module.exports = { getDashboardSummary };
