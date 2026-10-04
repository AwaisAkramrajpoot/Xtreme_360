const { pool } = require("../config/db");

/**
 * Payment verification (license payments recorded / verified by the Super Admin) and support
 * tickets (raised by business users from the app, handled in the Super Admin panel).
 * Codes (PAY-00001, SR-00001) come from the row id, so they are unique and never reused.
 */
const PAYMENT_STATUSES = ["pending", "verified", "rejected"];
const TICKET_STATUSES = ["open", "in_progress", "resolved", "closed"];
const TICKET_PRIORITIES = ["low", "medium", "high"];

const createPaymentSupportTables = async () => {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS payments (
      id SERIAL PRIMARY KEY,
      business_id INTEGER NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
      branch_id INTEGER REFERENCES branches(id) ON DELETE SET NULL,
      license_id INTEGER REFERENCES licenses(id) ON DELETE SET NULL,
      amount NUMERIC(14,2) NOT NULL,
      payment_date DATE NOT NULL DEFAULT CURRENT_DATE,
      status VARCHAR(20) NOT NULL DEFAULT 'pending',
      remarks TEXT,
      attachment TEXT,
      attachment_name VARCHAR(255),
      reviewed_by INTEGER REFERENCES super_admins(id) ON DELETE SET NULL,
      reviewed_at TIMESTAMP,
      reminder_sent_at TIMESTAMP,
      created_at TIMESTAMP DEFAULT NOW(),
      updated_at TIMESTAMP DEFAULT NOW()
    );
  `);
  await pool.query(`CREATE INDEX IF NOT EXISTS idx_payments_status ON payments (status)`);
  await pool.query(`
    CREATE TABLE IF NOT EXISTS support_tickets (
      id SERIAL PRIMARY KEY,
      business_id INTEGER REFERENCES businesses(id) ON DELETE SET NULL,
      user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
      requester_name VARCHAR(160) NOT NULL,
      requester_email VARCHAR(160) NOT NULL,
      requester_phone VARCHAR(30),
      subject VARCHAR(200) NOT NULL,
      description TEXT NOT NULL,
      priority VARCHAR(10) NOT NULL DEFAULT 'medium',
      status VARCHAR(20) NOT NULL DEFAULT 'open',
      admin_response TEXT,
      responded_at TIMESTAMP,
      resolved_at TIMESTAMP,
      created_at TIMESTAMP DEFAULT NOW(),
      updated_at TIMESTAMP DEFAULT NOW()
    );
  `);
  await pool.query(`CREATE INDEX IF NOT EXISTS idx_support_tickets_user ON support_tickets (user_id)`);
};

const httpError = (statusCode, message, errors) => {
  const error = new Error(message);
  error.statusCode = statusCode;
  if (errors) error.errors = errors;
  return error;
};

const paging = ({ page, limit }) => {
  const safeLimit = Math.min(Math.max(Number(limit) || 10, 1), 100);
  const safePage = Math.max(Number(page) || 1, 1);
  return { limit: safeLimit, offset: (safePage - 1) * safeLimit, page: safePage };
};

const likeParam = (search) => {
  const value = String(search || "").trim();
  return value ? `%${value.replace(/[\\%_]/g, (c) => `\\${c}`)}%` : null;
};

/* ---------------- payments ---------------- */

const PAYMENT_SELECT = `
  SELECT p.id, 'PAY-' || LPAD(p.id::text, 5, '0') AS payment_code, p.business_id, p.branch_id, p.license_id,
         p.amount, TO_CHAR(p.payment_date, 'YYYY-MM-DD') AS payment_date, p.status, p.remarks,
         (p.attachment IS NOT NULL) AS has_attachment, p.attachment_name,
         p.reviewed_at, a.name AS reviewed_by_name, p.created_at,
         b.name AS company_name, br.name AS branch_name, l.license_key
  FROM payments p
  JOIN businesses b ON b.id = p.business_id
  LEFT JOIN branches br ON br.id = p.branch_id
  LEFT JOIN licenses l ON l.id = p.license_id
  LEFT JOIN super_admins a ON a.id = p.reviewed_by
`;

const listPayments = async ({ search, status, companyId, page, limit }) => {
  const p = paging({ page, limit });
  const params = [likeParam(search), status || null, companyId || null];
  const where = `
    WHERE ($1::text IS NULL OR b.name ILIKE $1 OR br.name ILIKE $1 OR p.remarks ILIKE $1
           OR ('PAY-' || LPAD(p.id::text, 5, '0')) ILIKE $1 OR l.license_key ILIKE $1)
      AND ($2::text IS NULL OR p.status = $2)
      AND ($3::int IS NULL OR p.business_id = $3)`;
  const from = `FROM payments p JOIN businesses b ON b.id = p.business_id LEFT JOIN branches br ON br.id = p.branch_id
                LEFT JOIN licenses l ON l.id = p.license_id`;
  const { rows: [{ total }] } = await pool.query(`SELECT COUNT(*)::int AS total ${from} ${where}`, params);
  const { rows } = await pool.query(`${PAYMENT_SELECT} ${where} ORDER BY p.payment_date DESC, p.id DESC LIMIT $4 OFFSET $5`, [
    ...params,
    p.limit,
    p.offset,
  ]);
  const { rows: [summary] } = await pool.query(`
    SELECT COUNT(*)::int AS total,
           COUNT(*) FILTER (WHERE created_at >= date_trunc('month', NOW()))::int AS this_month,
           COUNT(*) FILTER (WHERE status = 'pending')::int AS pending,
           COUNT(*) FILTER (WHERE status = 'verified')::int AS verified,
           COUNT(*) FILTER (WHERE status = 'rejected')::int AS rejected,
           COALESCE(SUM(amount) FILTER (WHERE status = 'verified'), 0)::float AS verified_amount,
           COALESCE(SUM(amount) FILTER (WHERE status = 'pending'), 0)::float AS pending_amount
    FROM payments
  `);
  return { rows, total, page: p.page, limit: p.limit, summary };
};

const findPaymentById = async (id) => (await pool.query(`${PAYMENT_SELECT} WHERE p.id = $1`, [id])).rows[0] || null;

const findPaymentAttachment = async (id) =>
  (await pool.query(`SELECT attachment, attachment_name FROM payments WHERE id = $1`, [id])).rows[0] || null;

const assertPaymentRefs = async ({ businessId, branchId, licenseId }) => {
  const errors = {};
  const biz = await pool.query(`SELECT 1 FROM businesses WHERE id = $1`, [businessId]);
  if (!biz.rowCount) errors.company_id = "Company not found";
  if (branchId && !(await pool.query(`SELECT 1 FROM branches WHERE id = $1 AND business_id = $2`, [branchId, businessId])).rowCount) {
    errors.branch_id = "That branch is not in this company";
  }
  if (licenseId && !(await pool.query(`SELECT 1 FROM licenses WHERE id = $1 AND business_id = $2`, [licenseId, businessId])).rowCount) {
    errors.license_id = "That license is not in this company";
  }
  if (Object.keys(errors).length) throw httpError(400, Object.values(errors)[0], errors);
};

const createPayment = async (payment) => {
  await assertPaymentRefs(payment);
  const { rows } = await pool.query(
    `INSERT INTO payments (business_id, branch_id, license_id, amount, payment_date, status, remarks, attachment, attachment_name)
     VALUES ($1,$2,$3,$4,$5,'pending',$6,$7,$8) RETURNING id`,
    [
      payment.businessId,
      payment.branchId || null,
      payment.licenseId || null,
      payment.amount,
      payment.paymentDate,
      payment.remarks || null,
      payment.attachment || null,
      payment.attachmentName || null,
    ]
  );
  return rows[0];
};

/** Edits details only; status changes go through reviewPayment so they are recorded properly. */
const updatePayment = async (id, fields) => {
  const { rows: current } = await pool.query(`SELECT * FROM payments WHERE id = $1`, [id]);
  if (!current[0]) return null;
  const c = current[0];
  const next = {
    businessId: fields.businessId ?? c.business_id,
    branchId: fields.branchId !== undefined ? fields.branchId : c.branch_id,
    licenseId: fields.licenseId !== undefined ? fields.licenseId : c.license_id,
  };
  if (next.businessId !== c.business_id) {
    if (fields.branchId === undefined) next.branchId = null;
    if (fields.licenseId === undefined) next.licenseId = null;
  }
  await assertPaymentRefs(next);
  const { rows } = await pool.query(
    `UPDATE payments SET business_id = $2, branch_id = $3, license_id = $4,
       amount = COALESCE($5, amount), payment_date = COALESCE($6, payment_date),
       remarks = CASE WHEN $7::text IS NULL THEN remarks ELSE NULLIF($7, '') END,
       attachment = CASE WHEN $8::boolean THEN $9 ELSE attachment END,
       attachment_name = CASE WHEN $8::boolean THEN $10 ELSE attachment_name END,
       updated_at = NOW()
     WHERE id = $1 RETURNING id, attachment`,
    [
      id,
      next.businessId,
      next.branchId || null,
      next.licenseId || null,
      fields.amount ?? null,
      fields.paymentDate ?? null,
      fields.remarks ?? null,
      fields.attachment !== undefined,
      fields.attachment ?? null,
      fields.attachmentName ?? null,
    ]
  );
  return rows[0] ? { id, previousAttachment: fields.attachment !== undefined ? c.attachment : null } : null;
};

/**
 * Verifies / rejects / reopens a payment. With `renewMonths`, verifying also renews the linked
 * license in the same transaction (the "automatic" renewal rule).
 */
const reviewPayment = async ({ id, status, adminId, renewMonths }) => {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const { rows } = await client.query(`SELECT id, status, license_id FROM payments WHERE id = $1 FOR UPDATE`, [id]);
    const payment = rows[0];
    if (!payment) {
      await client.query("ROLLBACK");
      return null;
    }
    await client.query(
      `UPDATE payments SET status = $2::text,
         reviewed_by = CASE WHEN $2::text = 'pending' THEN NULL ELSE $3::int END,
         reviewed_at = CASE WHEN $2::text = 'pending' THEN NULL ELSE NOW() END,
         updated_at = NOW()
       WHERE id = $1`,
      [id, status, adminId]
    );
    let renewed = false;
    if (status === "verified" && payment.status !== "verified" && renewMonths && payment.license_id) {
      const { rowCount } = await client.query(
        `UPDATE licenses SET
           expires_at = (GREATEST(COALESCE(expires_at, platform_today()), platform_today()) + ($2 || ' months')::interval)::date,
           assigned_at = COALESCE(assigned_at, platform_today()), revoked_at = NULL, expiry_alert_sent_at = NULL, updated_at = NOW()
         WHERE id = $1`,
        [payment.license_id, String(renewMonths)]
      );
      renewed = rowCount > 0;
    }
    await client.query("COMMIT");
    return { renewed };
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
};

const deletePayment = async (id) =>
  (await pool.query(`DELETE FROM payments WHERE id = $1 RETURNING attachment`, [id])).rows[0] || null;

/* ---------------- support tickets ---------------- */

const TICKET_SELECT = `
  SELECT t.id, 'SR-' || LPAD(t.id::text, 5, '0') AS ticket_code, t.business_id, t.user_id,
         t.requester_name, t.requester_email, t.requester_phone, t.subject, t.description,
         t.priority, t.status, t.admin_response, t.responded_at, t.resolved_at, t.created_at, t.updated_at,
         b.name AS company_name
  FROM support_tickets t
  LEFT JOIN businesses b ON b.id = t.business_id
`;

const listTickets = async ({ search, status, priority, page, limit }) => {
  const p = paging({ page, limit });
  const params = [likeParam(search), status || null, priority || null];
  const where = `
    WHERE ($1::text IS NULL OR t.subject ILIKE $1 OR t.requester_email ILIKE $1 OR t.requester_name ILIKE $1
           OR b.name ILIKE $1 OR ('SR-' || LPAD(t.id::text, 5, '0')) ILIKE $1)
      AND ($2::text IS NULL OR t.status = $2)
      AND ($3::text IS NULL OR t.priority = $3)`;
  const { rows: [{ total }] } = await pool.query(
    `SELECT COUNT(*)::int AS total FROM support_tickets t LEFT JOIN businesses b ON b.id = t.business_id ${where}`,
    params
  );
  const { rows } = await pool.query(
    `${TICKET_SELECT} ${where}
     ORDER BY CASE t.status WHEN 'open' THEN 0 WHEN 'in_progress' THEN 1 ELSE 2 END,
              CASE t.priority WHEN 'high' THEN 0 WHEN 'medium' THEN 1 ELSE 2 END, t.created_at DESC
     LIMIT $4 OFFSET $5`,
    [...params, p.limit, p.offset]
  );
  const { rows: [summary] } = await pool.query(`
    SELECT COUNT(*)::int AS total,
           COUNT(*) FILTER (WHERE status = 'open')::int AS open,
           COUNT(*) FILTER (WHERE status = 'in_progress')::int AS in_progress,
           COUNT(*) FILTER (WHERE status IN ('resolved', 'closed'))::int AS resolved,
           COUNT(*) FILTER (WHERE priority = 'high' AND status IN ('open', 'in_progress'))::int AS urgent
    FROM support_tickets
  `);
  return { rows, total, page: p.page, limit: p.limit, summary };
};

const findTicketById = async (id) => (await pool.query(`${TICKET_SELECT} WHERE t.id = $1`, [id])).rows[0] || null;

const updateTicket = async (id, { status, priority, adminResponse }) => {
  const { rows } = await pool.query(
    `UPDATE support_tickets SET
       status = COALESCE($2::text, status),
       priority = COALESCE($3::text, priority),
       admin_response = CASE WHEN $4::text IS NULL THEN admin_response ELSE NULLIF($4::text, '') END,
       responded_at = CASE WHEN $4::text IS NOT NULL AND $4::text <> '' AND $4::text IS DISTINCT FROM admin_response THEN NOW() ELSE responded_at END,
       resolved_at = CASE WHEN COALESCE($2::text, status) IN ('resolved', 'closed') THEN COALESCE(resolved_at, NOW()) ELSE NULL END,
       updated_at = NOW()
     WHERE id = $1 RETURNING id`,
    [id, status ?? null, priority ?? null, adminResponse ?? null]
  );
  return rows[0] || null;
};

/* business-user side */

const createTicketForUser = async ({ userId, subject, description, priority, phone }) => {
  const { rows: users } = await pool.query(
    `SELECT u.id, u.name, u.email, u.phone,
            (SELECT id FROM businesses WHERE user_id = COALESCE(u.owner_user_id, u.user_id) ORDER BY id DESC LIMIT 1) AS business_id
     FROM users u WHERE u.user_id = $1`,
    [userId]
  );
  const user = users[0];
  if (!user) throw httpError(404, "Account not found");
  const { rows } = await pool.query(
    `INSERT INTO support_tickets (business_id, user_id, requester_name, requester_email, requester_phone, subject, description, priority)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`,
    [user.business_id, user.id, user.name, user.email, phone || user.phone || null, subject, description, priority]
  );
  return findTicketById(rows[0].id);
};

const listTicketsForUser = async (userId) =>
  (
    await pool.query(
      `${TICKET_SELECT} JOIN users u ON u.id = t.user_id WHERE u.user_id = $1 ORDER BY t.created_at DESC LIMIT 100`,
      [userId]
    )
  ).rows;

module.exports = {
  PAYMENT_STATUSES,
  TICKET_STATUSES,
  TICKET_PRIORITIES,
  createPaymentSupportTables,
  listPayments,
  findPaymentById,
  findPaymentAttachment,
  createPayment,
  updatePayment,
  reviewPayment,
  deletePayment,
  listTickets,
  findTicketById,
  updateTicket,
  createTicketForUser,
  listTicketsForUser,
};
