const crypto = require("crypto");
const { pool } = require("../config/db");

/**
 * Platform-wide data for the Super Admin panel.
 * - A company is a row in `businesses`, owned by a `users` row (the owner login).
 * - Team members are users with owner_user_id = the owner.
 * - users.is_blocked is the Super Admin suspension flag. It is separate from users.is_active,
 *   which business owners use for their own team, so neither side overwrites the other.
 *   Blocking an owner suspends the whole company (authMiddleware checks the owner's flag too).
 * - branches belong to a company.
 */
const createSuperAdminDataTables = async () => {
  await pool.query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS is_blocked BOOLEAN DEFAULT FALSE`);
  await pool.query(`ALTER TABLE businesses ADD COLUMN IF NOT EXISTS website VARCHAR(255)`);
  await pool.query(`
    CREATE TABLE IF NOT EXISTS branches (
      id SERIAL PRIMARY KEY,
      business_id INTEGER NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
      code VARCHAR(40) NOT NULL,
      name VARCHAR(160) NOT NULL,
      address TEXT NOT NULL,
      city VARCHAR(120) NOT NULL,
      phone VARCHAR(30) NOT NULL,
      status VARCHAR(20) NOT NULL DEFAULT 'active',
      logo TEXT,
      created_at TIMESTAMP DEFAULT NOW(),
      updated_at TIMESTAMP DEFAULT NOW()
    );
  `);
  await pool.query(
    `CREATE UNIQUE INDEX IF NOT EXISTS branches_business_code_idx ON branches (business_id, LOWER(code))`
  );
  const userColumns = [
    "branch_id INTEGER REFERENCES branches(id) ON DELETE SET NULL",
    "password_expiry_days INTEGER", // NULL = password never expires
    "password_changed_at TIMESTAMP DEFAULT NOW()",
    "sms_alerts BOOLEAN DEFAULT FALSE", // preference only; no SMS provider is configured
    "last_seen_at TIMESTAMP",
    "failed_login_count INTEGER DEFAULT 0",
    "locked_until TIMESTAMP",
  ];
  for (const column of userColumns) {
    await pool.query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS ${column}`);
  }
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

/* ---------------- dashboard ---------------- */

const getDashboard = async ({ warningDays = 14 } = {}) => {
  const { rows: [totals] } = await pool.query(`
    SELECT
      (SELECT COUNT(*) FROM businesses)::int AS companies,
      (SELECT COUNT(*) FROM businesses b JOIN users u ON u.user_id = b.user_id
        WHERE NOT COALESCE(u.is_blocked, FALSE))::int AS active_companies,
      (SELECT COUNT(*) FROM businesses b JOIN users u ON u.user_id = b.user_id
        WHERE COALESCE(u.is_blocked, FALSE))::int AS blocked_companies,
      (SELECT COUNT(*) FROM users)::int AS users,
      (SELECT COUNT(*) FROM users WHERE NOT COALESCE(is_verified, FALSE))::int AS pending_verifications,
      (SELECT COUNT(*) FROM users WHERE approval_status = 'pending')::int AS pending_approvals,
      (SELECT COUNT(*) FROM branches)::int AS branches,
      (SELECT COUNT(*) FROM businesses WHERE created_at >= date_trunc('month', NOW()))::int AS companies_this_month,
      (SELECT COUNT(*) FROM businesses WHERE created_at >= date_trunc('month', NOW()) - INTERVAL '1 month'
        AND created_at < date_trunc('month', NOW()))::int AS companies_last_month,
      (SELECT COUNT(*) FROM users WHERE created_at >= date_trunc('month', NOW()))::int AS users_this_month,
      (SELECT COUNT(*) FROM users WHERE created_at >= date_trunc('month', NOW()) - INTERVAL '1 month'
        AND created_at < date_trunc('month', NOW()))::int AS users_last_month,
      (SELECT COUNT(*) FROM businesses WHERE created_at >= date_trunc('quarter', NOW()))::int AS companies_this_quarter,
      (SELECT COUNT(*) FROM businesses WHERE created_at >= date_trunc('year', NOW()))::int AS companies_this_year,
      (SELECT COUNT(*) FROM licenses WHERE revoked_at IS NULL AND (user_id IS NOT NULL OR device_id IS NOT NULL)
        AND expires_at >= platform_today())::int AS active_licenses,
      (SELECT COUNT(*) FROM licenses WHERE created_at >= date_trunc('month', NOW()))::int AS licenses_this_month,
      (SELECT COUNT(*) FROM licenses WHERE created_at >= date_trunc('month', NOW()) - INTERVAL '1 month'
        AND created_at < date_trunc('month', NOW()))::int AS licenses_last_month,
      (SELECT COUNT(*) FROM payments WHERE status = 'pending')::int AS pending_payments,
      (SELECT COUNT(*) FROM payments WHERE status = 'pending' AND created_at < NOW() - INTERVAL '3 days')::int AS urgent_payments,
      (SELECT COUNT(*) FROM support_tickets WHERE status IN ('open', 'in_progress'))::int AS open_tickets,
      (SELECT COALESCE(SUM(amount), 0) FROM payments WHERE status = 'verified'
        AND payment_date >= date_trunc('month', platform_today()))::float AS revenue_month,
      (SELECT COALESCE(SUM(amount), 0) FROM payments WHERE status = 'verified'
        AND payment_date >= date_trunc('quarter', platform_today()))::float AS revenue_quarter,
      (SELECT COALESCE(SUM(amount), 0) FROM payments WHERE status = 'verified'
        AND payment_date >= date_trunc('year', platform_today()))::float AS revenue_year,
      (SELECT COALESCE(SUM(amount), 0) FROM payments WHERE status = 'pending')::float AS revenue_pending
  `);

  const { rows: expiringLicenses } = await pool.query(
    `SELECT l.id, l.license_key, l.license_type, TO_CHAR(l.expires_at, 'YYYY-MM-DD') AS expires_at,
            (l.expires_at - platform_today())::int AS days_left, b.name AS company_name
     FROM licenses l JOIN businesses b ON b.id = l.business_id
     WHERE l.revoked_at IS NULL AND (l.user_id IS NOT NULL OR l.device_id IS NOT NULL)
       AND l.expires_at BETWEEN platform_today() AND platform_today() + $1::int
     ORDER BY l.expires_at ASC LIMIT 5`,
    [warningDays]
  );

  const { rows: pendingPayments } = await pool.query(`
    SELECT p.id, 'PAY-' || LPAD(p.id::text, 5, '0') AS payment_code, p.amount, p.created_at,
           b.name AS company_name, l.license_type
    FROM payments p JOIN businesses b ON b.id = p.business_id LEFT JOIN licenses l ON l.id = p.license_id
    WHERE p.status = 'pending'
    ORDER BY p.created_at ASC LIMIT 5
  `);

  const { rows: recentCompanies } = await pool.query(`
    SELECT b.id, b.name, b.created_at, COALESCE(u.is_blocked, FALSE) AS is_blocked
    FROM businesses b JOIN users u ON u.user_id = b.user_id
    ORDER BY b.created_at DESC NULLS LAST, b.id DESC LIMIT 5
  `);

  const { rows: pendingUsers } = await pool.query(`
    SELECT u.id, u.name, u.email, COALESCE(u.role, 'owner') AS role, u.created_at,
           COALESCE(b.name, ob.name) AS company_name
    FROM users u
    LEFT JOIN LATERAL (SELECT name FROM businesses WHERE user_id = u.user_id ORDER BY id DESC LIMIT 1) b ON TRUE
    LEFT JOIN LATERAL (SELECT name FROM businesses WHERE user_id = u.owner_user_id ORDER BY id DESC LIMIT 1) ob ON TRUE
    WHERE NOT COALESCE(u.is_verified, FALSE)
    ORDER BY u.created_at DESC NULLS LAST, u.id DESC LIMIT 5
  `);

  // Latest platform events, newest first.
  const { rows: activity } = await pool.query(`
    SELECT * FROM (
      SELECT 'company_registered' AS type, b.name AS title, 'Company registered' AS detail, b.created_at AS at
      FROM businesses b
      UNION ALL
      SELECT CASE WHEN COALESCE(u.is_verified, FALSE) THEN 'user_joined' ELSE 'user_pending' END,
             u.name,
             CASE WHEN COALESCE(u.is_verified, FALSE)
                  THEN CONCAT(INITCAP(COALESCE(u.role, 'owner')), ' account created')
                  ELSE 'Email verification pending' END,
             u.created_at
      FROM users u
      UNION ALL
      SELECT 'branch_added', br.name, CONCAT('Branch added to ', b.name), br.created_at
      FROM branches br JOIN businesses b ON b.id = br.business_id
      UNION ALL
      SELECT CASE p.status WHEN 'verified' THEN 'payment_verified' WHEN 'rejected' THEN 'payment_rejected' ELSE 'payment_pending' END,
             b.name,
             CONCAT('Payment PAY-', LPAD(p.id::text, 5, '0'), CASE p.status WHEN 'verified' THEN ' verified'
                    WHEN 'rejected' THEN ' rejected' ELSE ' awaiting verification' END),
             COALESCE(p.reviewed_at, p.created_at)
      FROM payments p JOIN businesses b ON b.id = p.business_id
      UNION ALL
      SELECT 'license_assigned', b.name, CONCAT(INITCAP(l.license_type), ' license assigned'), l.created_at
      FROM licenses l JOIN businesses b ON b.id = l.business_id WHERE l.assigned_at IS NOT NULL
      UNION ALL
      SELECT CASE WHEN t.status IN ('resolved', 'closed') THEN 'ticket_resolved' ELSE 'ticket_opened' END,
             t.subject,
             CONCAT('Ticket SR-', LPAD(t.id::text, 5, '0'), CASE WHEN t.status IN ('resolved', 'closed') THEN ' resolved' ELSE ' opened' END),
             COALESCE(t.resolved_at, t.created_at)
      FROM support_tickets t
    ) events
    WHERE at IS NOT NULL
    ORDER BY at DESC LIMIT 6
  `);

  return {
    totals,
    recent_companies: recentCompanies,
    pending_users: pendingUsers,
    expiring_licenses: expiringLicenses,
    pending_payments: pendingPayments,
    activity,
  };
};

/* ---------------- companies ---------------- */

const COMPANY_SELECT = `
  SELECT b.id, b.name, b.email, b.type, b.category, b.person_name, b.address, b.description,
         b.mobile_number, b.website, b.business_logo, b.created_at, b.updated_at,
         u.user_id AS owner_user_id, u.name AS owner_name, u.email AS owner_email,
         COALESCE(u.is_verified, FALSE) AS owner_verified,
         COALESCE(u.is_blocked, FALSE) AS is_blocked,
         (SELECT COUNT(*) FROM users t WHERE t.owner_user_id = b.user_id)::int AS team_count,
         (SELECT COUNT(*) FROM branches br WHERE br.business_id = b.id)::int AS branch_count
  FROM businesses b
  JOIN users u ON u.user_id = b.user_id
`;

const companyStatusSql = `CASE
  WHEN COALESCE(u.is_blocked, FALSE) THEN 'blocked'
  WHEN NOT COALESCE(u.is_verified, FALSE) THEN 'unverified'
  ELSE 'active' END`;

const listCompanies = async ({ search, status, page, limit }) => {
  const p = paging({ page, limit });
  const params = [likeParam(search), status || null];
  const where = `
    WHERE ($1::text IS NULL OR b.name ILIKE $1 OR b.email ILIKE $1 OR b.mobile_number ILIKE $1
           OR b.address ILIKE $1 OR u.email ILIKE $1 OR u.name ILIKE $1)
      AND ($2::text IS NULL OR ${companyStatusSql} = $2)`;
  const { rows: [{ total }] } = await pool.query(
    `SELECT COUNT(*)::int AS total FROM businesses b JOIN users u ON u.user_id = b.user_id ${where}`,
    params
  );
  const { rows } = await pool.query(
    `${COMPANY_SELECT} ${where} ORDER BY b.created_at DESC NULLS LAST, b.id DESC LIMIT $3 OFFSET $4`,
    [...params, p.limit, p.offset]
  );
  const { rows: [summary] } = await pool.query(`
    SELECT COUNT(*)::int AS total,
           COUNT(*) FILTER (WHERE ${companyStatusSql} = 'active')::int AS active,
           COUNT(*) FILTER (WHERE ${companyStatusSql} = 'blocked')::int AS blocked,
           COUNT(*) FILTER (WHERE ${companyStatusSql} = 'unverified')::int AS unverified,
           COUNT(*) FILTER (WHERE b.created_at >= date_trunc('month', NOW()))::int AS this_month
    FROM businesses b JOIN users u ON u.user_id = b.user_id
  `);
  return { rows, total, page: p.page, limit: p.limit, summary };
};

const findCompanyById = async (id) => (await pool.query(`${COMPANY_SELECT} WHERE b.id = $1`, [id])).rows[0] || null;

/**
 * Creates the company and, unless the owner email already belongs to an owner without a company,
 * its owner login (verified, since the Super Admin vouches for it). All in one transaction.
 */
const createCompany = async ({ company, owner }) => {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const { rows: existingRows } = await client.query(
      `SELECT user_id, owner_user_id, (SELECT COUNT(*) FROM businesses WHERE user_id = users.user_id)::int AS companies
       FROM users WHERE LOWER(email) = LOWER($1) FOR UPDATE`,
      [owner.email]
    );
    const existing = existingRows[0];
    let ownerUserId;
    if (existing) {
      if (existing.owner_user_id) throw httpError(409, "That email belongs to a team member of another company");
      if (existing.companies > 0) throw httpError(409, "That owner already has a company");
      ownerUserId = existing.user_id;
      await client.query(`UPDATE users SET is_verified = TRUE, updated_at = NOW() WHERE user_id = $1`, [ownerUserId]);
    } else {
      if (!owner.passwordHash) throw httpError(400, "Set a password for the new owner login");
      ownerUserId = crypto.randomUUID();
      await client.query(
        `INSERT INTO users (user_id, name, email, password_hash, is_verified, role)
         VALUES ($1, $2, $3, $4, TRUE, 'owner')`,
        [ownerUserId, owner.name, owner.email, owner.passwordHash]
      );
    }
    const { rows } = await client.query(
      `INSERT INTO businesses (user_id, name, email, type, category, person_name, address, description,
                               mobile_number, website, business_logo)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING id`,
      [
        ownerUserId,
        company.name,
        company.email,
        company.type,
        company.category,
        owner.name,
        company.address,
        company.description,
        company.mobileNumber,
        company.website || null,
        company.logo || null,
      ]
    );
    await client.query("COMMIT");
    return { id: rows[0].id, ownerCreated: !existing };
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
};

const updateCompany = async (id, fields) => {
  const { rows } = await pool.query(
    `UPDATE businesses SET
       name = COALESCE($2, name),
       email = COALESCE($3, email),
       type = COALESCE($4, type),
       category = COALESCE($5, category),
       address = COALESCE($6, address),
       description = COALESCE($7, description),
       mobile_number = COALESCE($8, mobile_number),
       website = CASE WHEN $9::text IS NULL THEN website ELSE NULLIF($9, '') END,
       business_logo = CASE WHEN $10::boolean THEN $11 ELSE business_logo END,
       updated_at = NOW()
     WHERE id = $1 RETURNING id`,
    [
      id,
      fields.name ?? null,
      fields.email ?? null,
      fields.type ?? null,
      fields.category ?? null,
      fields.address ?? null,
      fields.description ?? null,
      fields.mobileNumber ?? null,
      fields.website ?? null,
      fields.logo !== undefined,
      fields.logo ?? null,
    ]
  );
  return rows[0] || null;
};

/** Suspends / restores the owner, which suspends / restores the whole company. */
const setCompanyBlocked = async (id, blocked) => {
  const { rows } = await pool.query(
    `UPDATE users u SET is_blocked = $2, updated_at = NOW()
     FROM businesses b WHERE b.id = $1 AND u.user_id = b.user_id RETURNING u.user_id`,
    [id, blocked]
  );
  return rows[0] || null;
};

/**
 * Deletes the company. When it is the owner's only company, the owner login and team go too
 * (every business table cascades from users). Returns what was removed.
 */
const deleteCompany = async (id) => {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const { rows } = await client.query(
      `SELECT b.user_id, (SELECT COUNT(*) FROM businesses o WHERE o.user_id = b.user_id)::int AS companies
       FROM businesses b WHERE b.id = $1 FOR UPDATE`,
      [id]
    );
    const company = rows[0];
    if (!company) {
      await client.query("ROLLBACK");
      return null;
    }
    // Receipt files live outside the database; collect them before the rows cascade away.
    const { rows: receipts } = await client.query(
      `SELECT attachment FROM payments WHERE attachment IS NOT NULL AND business_id IN (
         SELECT id FROM businesses WHERE ($1::boolean AND user_id = $2) OR id = $3)`,
      [company.companies <= 1, company.user_id, id]
    );
    let removedAccount = false;
    if (company.companies > 1) {
      await client.query(`DELETE FROM businesses WHERE id = $1`, [id]);
    } else {
      await client.query(`DELETE FROM users WHERE owner_user_id = $1`, [company.user_id]);
      await client.query(`DELETE FROM users WHERE user_id = $1`, [company.user_id]);
      removedAccount = true;
    }
    await client.query("COMMIT");
    return { removedAccount, receipts: receipts.map((r) => r.attachment) };
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
};

/* ---------------- branches ---------------- */

const BRANCH_SELECT = `
  SELECT br.*, b.name AS company_name
  FROM branches br JOIN businesses b ON b.id = br.business_id
`;

const listBranches = async ({ search, companyId, status, page, limit }) => {
  const p = paging({ page, limit });
  const params = [likeParam(search), companyId || null, status || null];
  const where = `
    WHERE ($1::text IS NULL OR br.name ILIKE $1 OR br.code ILIKE $1 OR br.city ILIKE $1
           OR br.address ILIKE $1 OR br.phone ILIKE $1 OR b.name ILIKE $1)
      AND ($2::int IS NULL OR br.business_id = $2)
      AND ($3::text IS NULL OR br.status = $3)`;
  const { rows: [{ total }] } = await pool.query(
    `SELECT COUNT(*)::int AS total FROM branches br JOIN businesses b ON b.id = br.business_id ${where}`,
    params
  );
  const { rows } = await pool.query(
    `${BRANCH_SELECT} ${where} ORDER BY br.created_at DESC, br.id DESC LIMIT $4 OFFSET $5`,
    [...params, p.limit, p.offset]
  );
  return { rows, total, page: p.page, limit: p.limit };
};

const findBranchById = async (id) => (await pool.query(`${BRANCH_SELECT} WHERE br.id = $1`, [id])).rows[0] || null;

const companyExists = async (id) =>
  (await pool.query(`SELECT 1 FROM businesses WHERE id = $1`, [id])).rowCount > 0;

const duplicateBranchCode = (error) => {
  if (error && error.code === "23505") return httpError(409, "This branch code is already used in that company");
  return error;
};

const createBranch = async (branch) => {
  try {
    const { rows } = await pool.query(
      `INSERT INTO branches (business_id, code, name, address, city, phone, status, logo)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`,
      [branch.businessId, branch.code, branch.name, branch.address, branch.city, branch.phone, branch.status, branch.logo || null]
    );
    return rows[0];
  } catch (error) {
    throw duplicateBranchCode(error);
  }
};

const updateBranch = async (id, branch) => {
  try {
    const { rows } = await pool.query(
      `UPDATE branches SET
         business_id = COALESCE($2, business_id),
         code = COALESCE($3, code),
         name = COALESCE($4, name),
         address = COALESCE($5, address),
         city = COALESCE($6, city),
         phone = COALESCE($7, phone),
         status = COALESCE($8, status),
         logo = CASE WHEN $9::boolean THEN $10 ELSE logo END,
         updated_at = NOW()
       WHERE id = $1 RETURNING id`,
      [
        id,
        branch.businessId ?? null,
        branch.code ?? null,
        branch.name ?? null,
        branch.address ?? null,
        branch.city ?? null,
        branch.phone ?? null,
        branch.status ?? null,
        branch.logo !== undefined,
        branch.logo ?? null,
      ]
    );
    return rows[0] || null;
  } catch (error) {
    throw duplicateBranchCode(error);
  }
};

const deleteBranch = async (id) => (await pool.query(`DELETE FROM branches WHERE id = $1`, [id])).rowCount > 0;

/* ---------------- users ---------------- */

// Approval (self-registered accounts) outranks email verification: a pending signup shows as
// "pending" even before its email is verified, so the Super Admin can review it straight away.
const userStatusSql = `CASE
  WHEN COALESCE(u.is_blocked, FALSE) OR COALESCE(o.is_blocked, FALSE) THEN 'blocked'
  WHEN COALESCE(u.approval_status, 'approved') = 'rejected' THEN 'rejected'
  WHEN COALESCE(u.approval_status, 'approved') = 'pending' THEN 'pending'
  WHEN NOT COALESCE(u.is_verified, FALSE) THEN 'unverified'
  WHEN NOT COALESCE(u.is_active, TRUE) THEN 'inactive'
  ELSE 'active' END`;

const USER_FROM = `
  FROM users u
  LEFT JOIN users o ON o.user_id = u.owner_user_id
  LEFT JOIN LATERAL (
    SELECT id, name FROM businesses WHERE user_id = COALESCE(u.owner_user_id, u.user_id) ORDER BY id DESC LIMIT 1
  ) b ON TRUE
`;

const listUsers = async ({ search, role, status, page, limit }) => {
  const p = paging({ page, limit });
  const params = [likeParam(search), role || null, status || null];
  const where = `
    WHERE ($1::text IS NULL OR u.name ILIKE $1 OR u.email ILIKE $1 OR u.phone ILIKE $1 OR b.name ILIKE $1)
      AND ($2::text IS NULL OR COALESCE(u.role, 'owner') = $2)
      AND ($3::text IS NULL OR ${userStatusSql} = $3)`;
  const { rows: [{ total }] } = await pool.query(`SELECT COUNT(*)::int AS total ${USER_FROM} ${where}`, params);
  const { rows } = await pool.query(
    `SELECT u.id, u.user_id, u.name, u.email, u.phone, COALESCE(u.role, 'owner') AS role,
            u.branch_id, ubr.code AS branch_code, ubr.name AS branch_name, u.last_seen_at,
            COALESCE(u.sms_alerts, FALSE) AS sms_alerts, u.password_expiry_days,
            (u.password_expiry_days IS NOT NULL AND COALESCE(u.password_changed_at, u.created_at)
               + (u.password_expiry_days || ' days')::interval < NOW()) AS password_expired,
            (u.locked_until IS NOT NULL AND u.locked_until > NOW()) AS is_locked,
            COALESCE(u.is_verified, FALSE) AS is_verified, COALESCE(u.is_active, TRUE) AS is_active,
            COALESCE(u.is_blocked, FALSE) AS is_blocked, COALESCE(o.is_blocked, FALSE) AS company_blocked,
            COALESCE(u.approval_status, 'approved') AS approval_status, u.approval_reviewed_at, u.rejection_reason,
            ${userStatusSql} AS status, u.created_at, b.id AS company_id, b.name AS company_name
     ${USER_FROM} LEFT JOIN branches ubr ON ubr.id = u.branch_id ${where}
     ORDER BY u.created_at DESC NULLS LAST, u.id DESC LIMIT $4 OFFSET $5`,
    [...params, p.limit, p.offset]
  );
  const { rows: [summary] } = await pool.query(`
    SELECT COUNT(*)::int AS total,
           COUNT(*) FILTER (WHERE ${userStatusSql} = 'active')::int AS active,
           COUNT(*) FILTER (WHERE ${userStatusSql} = 'blocked')::int AS blocked,
           COUNT(*) FILTER (WHERE ${userStatusSql} = 'unverified')::int AS unverified,
           COUNT(*) FILTER (WHERE COALESCE(u.approval_status, 'approved') = 'pending')::int AS pending,
           COUNT(*) FILTER (WHERE COALESCE(u.approval_status, 'approved') = 'rejected')::int AS rejected,
           COUNT(*) FILTER (WHERE u.last_seen_at > NOW() - INTERVAL '15 minutes')::int AS online,
           COUNT(*) FILTER (WHERE u.created_at >= date_trunc('month', NOW()))::int AS this_month,
           (SELECT COUNT(*) FROM security_events WHERE created_at > NOW() - INTERVAL '24 hours')::int AS security_alerts,
           (SELECT COUNT(*) FROM security_events WHERE created_at > NOW() - INTERVAL '24 hours'
              AND type IN ('account_locked', 'suspended_login', 'unlicensed_login'))::int AS urgent_alerts
    ${USER_FROM}
  `);
  return { rows, total, page: p.page, limit: p.limit, summary };
};

/** Branch (and so company) a new or edited user belongs to; null when the branch does not exist. */
const branchOwner = async (db, branchId) =>
  (
    await db.query(
      `SELECT br.id, br.business_id, b.user_id AS owner_user_id FROM branches br JOIN businesses b ON b.id = br.business_id
       WHERE br.id = $1`,
      [branchId]
    )
  ).rows[0] || null;

const emailTaken = async (db, email, exceptId = null) =>
  (await db.query(`SELECT 1 FROM users WHERE LOWER(email) = LOWER($1) AND ($2::int IS NULL OR id <> $2)`, [email, exceptId]))
    .rowCount > 0;

/**
 * Creates a login. Verified and approved at once, since the Super Admin created it.
 * - role "owner": a standalone business user with their own account (no company yet; they set
 *   up their business after their first sign-in, like a self-registered user).
 * - role manager/staff: a team login for the company that owns `branchId`
 *   (Administrator → manager, Standard User → staff).
 */
const createPlatformUser = async ({ branchId, name, email, passwordHash, role, isActive, passwordExpiryDays, smsAlerts, phone }, reviewerId = null) => {
  const standalone = role === "owner";
  const branch = standalone ? null : await branchOwner(pool, branchId);
  if (!standalone && !branch) throw httpError(400, "Select a branch", { branch_id: "Branch not found" });
  if (await emailTaken(pool, email)) {
    const error = httpError(409, "An account with this email already exists");
    error.errors = { email: "Already in use" };
    throw error;
  }
  try {
    const { rows } = await pool.query(
      `INSERT INTO users (user_id, name, email, phone, password_hash, is_verified, role, owner_user_id, is_active,
                          branch_id, password_expiry_days, password_changed_at, sms_alerts,
                          approval_status, approval_reviewed_at, approval_reviewed_by)
       VALUES ($1,$2,$3,$4,$5,TRUE,$6,$7,$8,$9,$10,NOW(),$11,'approved',NOW(),$12) RETURNING id`,
      [
        crypto.randomUUID(),
        name,
        email,
        phone || null,
        passwordHash,
        role,
        standalone ? null : branch.owner_user_id,
        isActive,
        standalone ? null : branchId,
        passwordExpiryDays,
        smsAlerts,
        reviewerId,
      ]
    );
    return rows[0];
  } catch (error) {
    // A concurrent create with the same email or phone (both are UNIQUE).
    if (error.code === "23505") {
      const field = /phone/i.test(error.constraint || error.detail || "") ? "phone" : "email";
      throw httpError(409, `An account with this ${field} already exists`, { [field]: "Already in use" });
    }
    throw error;
  }
};

/**
 * Approves or rejects an account. Only pending accounts can be rejected (block an approved user
 * instead); pending and rejected accounts can be approved. Returns the user, or null if missing.
 */
const setUserApproval = async (id, { approve, reason, reviewerId }) => {
  const { rows } = await pool.query(
    `SELECT id, name, email, COALESCE(approval_status, 'approved') AS approval_status FROM users WHERE id = $1`,
    [id]
  );
  const user = rows[0];
  if (!user) return null;
  if (approve && user.approval_status === "approved") throw httpError(409, "This account is already approved");
  if (!approve && user.approval_status !== "pending") {
    throw httpError(409, user.approval_status === "rejected" ? "This account is already rejected" : "Only pending accounts can be rejected. Block the user instead.");
  }
  await pool.query(
    `UPDATE users SET approval_status = $2, approval_reviewed_at = NOW(), approval_reviewed_by = $3,
            rejection_reason = $4, updated_at = NOW()
     WHERE id = $1`,
    [id, approve ? "approved" : "rejected", reviewerId, approve ? null : reason || null]
  );
  return { ...user, approval_status: approve ? "approved" : "rejected" };
};

/** Edits any user. Owners keep their role and company; a new password also unlocks the account. */
const updatePlatformUser = async (id, fields) => {
  const { rows } = await pool.query(`SELECT id, user_id, owner_user_id, COALESCE(role, 'owner') AS role FROM users WHERE id = $1`, [id]);
  const user = rows[0];
  if (!user) return null;
  const ownerUserId = user.owner_user_id || user.user_id;
  const errors = {};
  if (fields.branchId) {
    const branch = await branchOwner(pool, fields.branchId);
    if (!branch || branch.owner_user_id !== ownerUserId) errors.branch_id = "Choose a branch of this user's company";
  }
  if (fields.role !== undefined && user.role === "owner" && fields.role !== "owner") errors.role = "The company owner's role cannot change";
  if (fields.role !== undefined && user.role !== "owner" && !["manager", "staff"].includes(fields.role)) errors.role = "Choose Administrator or Standard User";
  if (fields.email && (await emailTaken(pool, fields.email, id))) errors.email = "Already in use";
  if (Object.keys(errors).length) throw httpError(errors.email ? 409 : 400, Object.values(errors)[0], errors);

  await pool.query(
    `UPDATE users SET
       name = COALESCE($2, name),
       email = COALESCE($3, email),
       role = CASE WHEN $4::text IS NULL OR COALESCE(role, 'owner') = 'owner' THEN role ELSE $4 END,
       branch_id = CASE WHEN $5::boolean THEN $6 ELSE branch_id END,
       is_active = COALESCE($7, is_active),
       password_hash = COALESCE($8, password_hash),
       password_changed_at = CASE WHEN $8::text IS NULL THEN password_changed_at ELSE NOW() END,
       failed_login_count = CASE WHEN $8::text IS NULL THEN failed_login_count ELSE 0 END,
       locked_until = CASE WHEN $8::text IS NULL AND $11::boolean IS NOT TRUE THEN locked_until ELSE NULL END,
       password_expiry_days = CASE WHEN $9::boolean THEN $10 ELSE password_expiry_days END,
       sms_alerts = COALESCE($12, sms_alerts),
       phone = CASE WHEN $13::text IS NULL THEN phone ELSE NULLIF($13, '') END,
       updated_at = NOW()
     WHERE id = $1`,
    [
      id,
      fields.name ?? null,
      fields.email ?? null,
      fields.role ?? null,
      fields.branchId !== undefined,
      fields.branchId || null,
      fields.isActive ?? null,
      fields.passwordHash ?? null,
      fields.passwordExpiryDays !== undefined,
      fields.passwordExpiryDays ?? null,
      fields.unlock ?? null,
      fields.smsAlerts ?? null,
      fields.phone ?? null,
    ]
  );
  return { id };
};

/**
 * Deletes a team member, or an owner account that never set up a company (e.g. a rejected
 * signup). Owners of a company are removed by deleting the company.
 */
const deletePlatformUser = async (id) => {
  const { rows } = await pool.query(
    `SELECT u.owner_user_id,
            EXISTS (SELECT 1 FROM businesses b WHERE b.user_id = u.user_id) AS has_company,
            EXISTS (SELECT 1 FROM users m WHERE m.owner_user_id = u.user_id) AS has_team
     FROM users u WHERE u.id = $1`,
    [id]
  );
  if (!rows[0]) return null;
  const { owner_user_id: ownerUserId, has_company: hasCompany, has_team: hasTeam } = rows[0];
  if (!ownerUserId && (hasCompany || hasTeam)) throw httpError(400, "Company owners are removed by deleting the company");
  try {
    await pool.query(`DELETE FROM users WHERE id = $1`, [id]);
  } catch (error) {
    if (error.code === "23503") throw httpError(409, "This account still has data linked to it. Block it instead.");
    throw error;
  }
  return { id };
};

/** Recent users (cards) and the user-related activity feed for User Management. */
const getUserOverview = async () => {
  const { rows: recentUsers } = await pool.query(
    `SELECT u.id, u.name, u.email, COALESCE(u.role, 'owner') AS role, u.last_seen_at, u.created_at,
            ${userStatusSql} AS status, b.name AS company_name,
            (SELECT COUNT(*) FROM support_tickets t WHERE t.user_id = u.id)::int AS tickets
     ${USER_FROM}
     ORDER BY COALESCE(u.last_seen_at, u.created_at) DESC NULLS LAST LIMIT 4`
  );
  const { rows: activity } = await pool.query(`
    SELECT * FROM (
      SELECT CONCAT('security:', e.type) AS type, COALESCE(e.email, 'Unknown') AS title,
             COALESCE(e.detail, e.type) AS detail, e.created_at AS at
      FROM security_events e
      UNION ALL
      SELECT 'user_created', u.name, CONCAT(INITCAP(COALESCE(u.role, 'owner')), ' account created'), u.created_at
      FROM users u
    ) x WHERE at IS NOT NULL ORDER BY at DESC LIMIT 6
  `);
  return { recent_users: recentUsers, activity };
};

/* ---------------- reports ---------------- */

const REPORT_RANGES = {
  "7d": { days: 7, bucket: "day" },
  "30d": { days: 30, bucket: "day" },
  "6m": { months: 6, bucket: "month" },
  "12m": { months: 12, bucket: "month" },
};

/** Revenue series (verified payments), headline numbers and the user distribution. */
const getReportOverview = async ({ range = "7d", distribution = "company" }) => {
  const r = REPORT_RANGES[range] || REPORT_RANGES["7d"];
  const series = r.bucket === "day"
    ? (
        await pool.query(
          `SELECT TO_CHAR(d, 'YYYY-MM-DD') AS period, COALESCE(SUM(p.amount), 0)::float AS revenue
           FROM generate_series(platform_today() - ($1::int - 1), platform_today(), INTERVAL '1 day') d
           LEFT JOIN payments p ON p.status = 'verified' AND p.payment_date = d::date
           GROUP BY d ORDER BY d`,
          [r.days]
        )
      ).rows
    : (
        await pool.query(
          `SELECT TO_CHAR(m, 'YYYY-MM') AS period, COALESCE(SUM(p.amount), 0)::float AS revenue
           FROM generate_series(date_trunc('month', platform_today()) - (($1::int - 1) || ' months')::interval,
                                date_trunc('month', platform_today()), INTERVAL '1 month') m
           LEFT JOIN payments p ON p.status = 'verified' AND date_trunc('month', p.payment_date) = m
           GROUP BY m ORDER BY m`,
          [r.months]
        )
      ).rows;

  const { rows: [totals] } = await pool.query(`
    SELECT (SELECT COUNT(*) FROM businesses)::int AS companies,
           (SELECT COUNT(*) FROM users u LEFT JOIN users o ON o.user_id = u.owner_user_id
             WHERE COALESCE(u.is_verified, FALSE) AND COALESCE(u.is_active, TRUE)
               AND NOT COALESCE(u.is_blocked, FALSE) AND NOT COALESCE(o.is_blocked, FALSE))::int AS active_users,
           (SELECT COALESCE(SUM(amount), 0) FROM payments WHERE status = 'verified'
             AND payment_date >= date_trunc('month', platform_today()))::float AS monthly_revenue,
           (SELECT COUNT(*) FROM support_tickets WHERE status IN ('open', 'in_progress'))::int AS pending_support
  `);

  const groupSql = {
    company: `COALESCE(b.name, 'No company')`,
    role: `INITCAP(COALESCE(u.role, 'owner'))`,
    category: `COALESCE(b.category, 'Other')`,
  }[distribution] || `COALESCE(b.name, 'No company')`;
  const { rows: grouped } = await pool.query(
    `SELECT ${groupSql} AS label, COUNT(*)::int AS value ${USER_FROM} GROUP BY 1 ORDER BY 2 DESC, 1`
  );
  // Top five slices plus "Other", so the chart stays readable.
  const top = grouped.slice(0, 5);
  const rest = grouped.slice(5).reduce((sum, g) => sum + g.value, 0);
  if (rest) top.push({ label: "Other", value: rest });

  return { range: REPORT_RANGES[range] ? range : "7d", series, totals, distribution: top };
};

const ACTIVITY_RANGES = { today: "1 day", "7d": "7 days", "30d": "30 days" };

const getReportActivity = async ({ range = "today" }) => {
  const interval = ACTIVITY_RANGES[range] || ACTIVITY_RANGES.today;
  const since = range === "today" ? `date_trunc('day', NOW())` : `NOW() - INTERVAL '${interval}'`;
  const { rows } = await pool.query(`
    SELECT * FROM (
      SELECT 'company_registered' AS type, 'New company registered' AS title, CONCAT(b.name, ' has been added to the system') AS detail, b.created_at AS at
      FROM businesses b
      UNION ALL
      SELECT 'user_created', 'User account created', CONCAT(u.name, ' was added', COALESCE(' to ' || ob.name, '')), u.created_at
      FROM users u LEFT JOIN LATERAL (SELECT name FROM businesses WHERE user_id = COALESCE(u.owner_user_id, u.user_id) ORDER BY id DESC LIMIT 1) ob ON TRUE
      UNION ALL
      SELECT 'ticket_resolved', 'Support ticket resolved', CONCAT('Ticket SR-', LPAD(t.id::text, 5, '0'), ' has been marked as resolved'), t.resolved_at
      FROM support_tickets t WHERE t.resolved_at IS NOT NULL
      UNION ALL
      SELECT 'ticket_opened', 'Support ticket opened', CONCAT('Ticket SR-', LPAD(t.id::text, 5, '0'), ': ', t.subject), t.created_at
      FROM support_tickets t
      UNION ALL
      SELECT 'payment_verified', 'Payment verified', CONCAT('PAY-', LPAD(p.id::text, 5, '0'), ' from ', b.name), p.reviewed_at
      FROM payments p JOIN businesses b ON b.id = p.business_id WHERE p.status = 'verified'
    ) x WHERE at >= ${since} ORDER BY at DESC LIMIT 20
  `);
  return { range: ACTIVITY_RANGES[range] ? range : "today", items: rows };
};

const setUserBlocked = async (id, blocked) =>
  (await pool.query(`UPDATE users SET is_blocked = $2, updated_at = NOW() WHERE id = $1 RETURNING id`, [id, blocked]))
    .rows[0] || null;

const verifyUser = async (id) =>
  (
    await pool.query(
      `UPDATE users SET is_verified = TRUE, otp_code = NULL, otp_expires_at = NULL, otp_purpose = NULL, updated_at = NOW()
       WHERE id = $1 RETURNING id`,
      [id]
    )
  ).rows[0] || null;

module.exports = {
  createSuperAdminDataTables,
  getDashboard,
  listCompanies,
  findCompanyById,
  createCompany,
  updateCompany,
  setCompanyBlocked,
  deleteCompany,
  listBranches,
  findBranchById,
  companyExists,
  createBranch,
  updateBranch,
  deleteBranch,
  listUsers,
  createPlatformUser,
  updatePlatformUser,
  deletePlatformUser,
  getUserOverview,
  getReportOverview,
  getReportActivity,
  setUserBlocked,
  verifyUser,
  setUserApproval,
};
