const crypto = require("crypto");
const { pool } = require("../config/db");
const { platformToday } = require("./platformModel");

/**
 * Devices and licenses (Super Admin).
 * - A license key belongs to a company. It is "available" until it is assigned to a user or a
 *   device; assigning sets the expiry date. Renewing extends it; expiring revokes it.
 * - Status is derived, never stored, so it is always current:
 *   revoked → available (unassigned) → expired → expiring (within the warning window) → active.
 */
const DEVICE_TYPES = ["POS Terminal", "Scanner", "Printer", "Display", "Tablet", "Other"];
const LICENSE_TYPES = ["basic", "standard", "premium", "enterprise"];

const createLicenseTables = async () => {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS devices (
      id SERIAL PRIMARY KEY,
      business_id INTEGER NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
      branch_id INTEGER REFERENCES branches(id) ON DELETE SET NULL,
      name VARCHAR(160) NOT NULL,
      device_type VARCHAR(40) NOT NULL DEFAULT 'POS Terminal',
      serial_number VARCHAR(120),
      status VARCHAR(20) NOT NULL DEFAULT 'active',
      created_at TIMESTAMP DEFAULT NOW(),
      updated_at TIMESTAMP DEFAULT NOW()
    );
  `);
  await pool.query(`
    CREATE UNIQUE INDEX IF NOT EXISTS devices_business_serial_idx
      ON devices (business_id, LOWER(serial_number)) WHERE serial_number IS NOT NULL AND serial_number <> ''
  `);
  await pool.query(`
    CREATE TABLE IF NOT EXISTS licenses (
      id SERIAL PRIMARY KEY,
      license_key VARCHAR(40) UNIQUE NOT NULL,
      business_id INTEGER NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
      branch_id INTEGER REFERENCES branches(id) ON DELETE SET NULL,
      device_id INTEGER REFERENCES devices(id) ON DELETE SET NULL,
      user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
      license_type VARCHAR(20) NOT NULL DEFAULT 'basic',
      assigned_at DATE,
      expires_at DATE,
      revoked_at TIMESTAMP,
      expiry_alert_sent_at TIMESTAMP,
      created_at TIMESTAMP DEFAULT NOW(),
      updated_at TIMESTAMP DEFAULT NOW()
    );
  `);
  await pool.query(`CREATE INDEX IF NOT EXISTS idx_licenses_business ON licenses (business_id)`);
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

/* ---------------- ownership checks ---------------- */

/** Throws 400 with field errors unless branch / device / user all belong to the company. */
const assertBelongsToCompany = async (db, { businessId, branchId, deviceId, userId }) => {
  const { rows } = await db.query(`SELECT id, user_id FROM businesses WHERE id = $1`, [businessId]);
  if (!rows[0]) throw httpError(400, "Company not found", { company_id: "Company not found" });
  const ownerUserId = rows[0].user_id;
  const errors = {};
  if (branchId) {
    const ok = await db.query(`SELECT 1 FROM branches WHERE id = $1 AND business_id = $2`, [branchId, businessId]);
    if (!ok.rowCount) errors.branch_id = "That branch is not in this company";
  }
  if (deviceId) {
    const ok = await db.query(`SELECT 1 FROM devices WHERE id = $1 AND business_id = $2`, [deviceId, businessId]);
    if (!ok.rowCount) errors.device_id = "That device is not in this company";
  }
  if (userId) {
    const ok = await db.query(
      `SELECT 1 FROM users WHERE id = $1 AND (user_id = $2 OR owner_user_id = $2)`,
      [userId, ownerUserId]
    );
    if (!ok.rowCount) errors.user_id = "That user is not in this company";
  }
  if (Object.keys(errors).length) throw httpError(400, Object.values(errors)[0], errors);
};

/* ---------------- devices ---------------- */

const DEVICE_SELECT = `
  SELECT d.*, b.name AS company_name, br.name AS branch_name, br.code AS branch_code,
         (SELECT l.license_key FROM licenses l WHERE l.device_id = d.id AND l.revoked_at IS NULL
            ORDER BY l.expires_at DESC NULLS LAST LIMIT 1) AS license_key
  FROM devices d
  JOIN businesses b ON b.id = d.business_id
  LEFT JOIN branches br ON br.id = d.branch_id
`;

const listDevices = async ({ search, companyId, status, type, page, limit }) => {
  const p = paging({ page, limit });
  const params = [likeParam(search), companyId || null, status || null, type || null];
  const where = `
    WHERE ($1::text IS NULL OR d.name ILIKE $1 OR d.serial_number ILIKE $1 OR b.name ILIKE $1 OR br.name ILIKE $1)
      AND ($2::int IS NULL OR d.business_id = $2)
      AND ($3::text IS NULL OR d.status = $3)
      AND ($4::text IS NULL OR d.device_type = $4)`;
  const { rows: [{ total }] } = await pool.query(
    `SELECT COUNT(*)::int AS total FROM devices d JOIN businesses b ON b.id = d.business_id
     LEFT JOIN branches br ON br.id = d.branch_id ${where}`,
    params
  );
  const { rows } = await pool.query(`${DEVICE_SELECT} ${where} ORDER BY d.created_at DESC, d.id DESC LIMIT $5 OFFSET $6`, [
    ...params,
    p.limit,
    p.offset,
  ]);
  const { rows: [summary] } = await pool.query(`
    SELECT COUNT(*)::int AS total,
           COUNT(*) FILTER (WHERE status = 'active')::int AS active,
           COUNT(*) FILTER (WHERE status = 'inactive')::int AS inactive,
           COUNT(*) FILTER (WHERE EXISTS (SELECT 1 FROM licenses l WHERE l.device_id = devices.id AND l.revoked_at IS NULL))::int AS licensed
    FROM devices
  `);
  return { rows, total, page: p.page, limit: p.limit, summary };
};

const findDeviceById = async (id) => (await pool.query(`${DEVICE_SELECT} WHERE d.id = $1`, [id])).rows[0] || null;

const deviceConflict = (error) =>
  error && error.code === "23505"
    ? httpError(409, "A device with this serial number already exists in that company", { serial_number: "Already used" })
    : error;

const createDevice = async (device) => {
  await assertBelongsToCompany(pool, { businessId: device.businessId, branchId: device.branchId });
  try {
    const { rows } = await pool.query(
      `INSERT INTO devices (business_id, branch_id, name, device_type, serial_number, status)
       VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`,
      [device.businessId, device.branchId || null, device.name, device.deviceType, device.serialNumber || null, device.status]
    );
    return rows[0];
  } catch (error) {
    throw deviceConflict(error);
  }
};

const updateDevice = async (id, device) => {
  const { rows: current } = await pool.query(`SELECT business_id, branch_id FROM devices WHERE id = $1`, [id]);
  if (!current[0]) return null;
  const businessId = device.businessId ?? current[0].business_id;
  const branchId = device.branchId !== undefined ? device.branchId : current[0].branch_id;
  await assertBelongsToCompany(pool, { businessId, branchId });
  try {
    const { rows } = await pool.query(
      `UPDATE devices SET business_id = $2, branch_id = $3,
         name = COALESCE($4, name), device_type = COALESCE($5, device_type),
         serial_number = CASE WHEN $6::text IS NULL THEN serial_number ELSE NULLIF($6, '') END,
         status = COALESCE($7, status), updated_at = NOW()
       WHERE id = $1 RETURNING id`,
      [id, businessId, branchId || null, device.name ?? null, device.deviceType ?? null, device.serialNumber ?? null, device.status ?? null]
    );
    return rows[0] || null;
  } catch (error) {
    throw deviceConflict(error);
  }
};

const deleteDevice = async (id) => (await pool.query(`DELETE FROM devices WHERE id = $1`, [id])).rowCount > 0;

/* ---------------- licenses ---------------- */

// Crockford-style alphabet: no 0/O or 1/I/L to misread.
const KEY_ALPHABET = "23456789ABCDEFGHJKMNPQRSTUVWXYZ";
const generateLicenseKey = () => {
  const block = () => Array.from(crypto.randomBytes(4), (b) => KEY_ALPHABET[b % KEY_ALPHABET.length]).join("");
  return `X360-${block()}-${block()}-${block()}`;
};

/** SQL status expression; $warn is the expiry-warning window in days. */
const statusSql = (warnParam) => `CASE
  WHEN l.revoked_at IS NOT NULL THEN 'revoked'
  WHEN l.user_id IS NULL AND l.device_id IS NULL THEN 'available'
  WHEN l.expires_at IS NOT NULL AND l.expires_at < platform_today() THEN 'expired'
  WHEN l.expires_at IS NOT NULL AND l.expires_at <= platform_today() + ${warnParam}::int THEN 'expiring'
  ELSE 'active' END`;

const LICENSE_FROM = `
  FROM licenses l
  JOIN businesses b ON b.id = l.business_id
  LEFT JOIN branches br ON br.id = l.branch_id
  LEFT JOIN devices d ON d.id = l.device_id
  LEFT JOIN users u ON u.id = l.user_id
`;

const licenseColumns = (warnParam) => `
  l.id, l.license_key, l.business_id, l.branch_id, l.device_id, l.user_id, l.license_type,
  TO_CHAR(l.assigned_at, 'YYYY-MM-DD') AS assigned_at, TO_CHAR(l.expires_at, 'YYYY-MM-DD') AS expires_at,
  l.revoked_at, l.created_at,
  b.name AS company_name, br.name AS branch_name, br.code AS branch_code, d.name AS device_name,
  u.name AS user_name, u.email AS user_email,
  (l.expires_at - platform_today())::int AS days_left,
  ${statusSql(warnParam)} AS status`;

const listLicenses = async ({ search, companyId, status, type, page, limit, warningDays }) => {
  const p = paging({ page, limit });
  const params = [likeParam(search), companyId || null, status || null, type || null, warningDays];
  const where = `
    WHERE ($1::text IS NULL OR l.license_key ILIKE $1 OR b.name ILIKE $1 OR u.name ILIKE $1 OR u.email ILIKE $1
           OR d.name ILIKE $1 OR br.name ILIKE $1)
      AND ($2::int IS NULL OR l.business_id = $2)
      AND ($3::text IS NULL OR ${statusSql("$5")} = $3)
      AND ($4::text IS NULL OR l.license_type = $4)`;
  const { rows: [{ total }] } = await pool.query(`SELECT COUNT(*)::int AS total ${LICENSE_FROM} ${where}`, params);
  const { rows } = await pool.query(
    `SELECT ${licenseColumns("$5")} ${LICENSE_FROM} ${where}
     ORDER BY l.created_at DESC, l.id DESC LIMIT $6 OFFSET $7`,
    [...params, p.limit, p.offset]
  );
  const { rows: [summary] } = await pool.query(
    `SELECT COUNT(*)::int AS total,
            COUNT(*) FILTER (WHERE s = 'active')::int AS active,
            COUNT(*) FILTER (WHERE s = 'expiring')::int AS expiring,
            COUNT(*) FILTER (WHERE s = 'expired' OR s = 'revoked')::int AS expired,
            COUNT(*) FILTER (WHERE s = 'available')::int AS available,
            COUNT(*) FILTER (WHERE created_at >= date_trunc('month', NOW()))::int AS this_month,
            COUNT(*) FILTER (WHERE s = 'expiring' AND days_left <= 3)::int AS urgent
     FROM (SELECT ${statusSql("$1")} AS s, l.created_at, (l.expires_at - platform_today())::int AS days_left FROM licenses l) x`,
    [warningDays]
  );
  return { rows, total, page: p.page, limit: p.limit, summary };
};

const findLicenseById = async (id, warningDays) =>
  (await pool.query(`SELECT ${licenseColumns("$2")} ${LICENSE_FROM} WHERE l.id = $1`, [id, warningDays])).rows[0] || null;

/** Inserts with a fresh key, retrying the (astronomically unlikely) key collision. */
const insertLicense = async (db, values) => {
  for (let attempt = 0; attempt < 5; attempt += 1) {
    try {
      const { rows } = await db.query(
        `INSERT INTO licenses (license_key, business_id, branch_id, device_id, user_id, license_type, assigned_at, expires_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`,
        [generateLicenseKey(), ...values]
      );
      return rows[0];
    } catch (error) {
      if (error.code !== "23505") throw error;
    }
  }
  throw httpError(500, "Could not generate a unique license key");
};

/** Creates a license already assigned to a user and/or device (the "Assign" form). */
const assignNewLicense = async ({ businessId, branchId, deviceId, userId, licenseType, expiresAt }) => {
  if (!userId && !deviceId) throw httpError(400, "Assign the license to a user or a device", { user_id: "Select a user or device" });
  await assertBelongsToCompany(pool, { businessId, branchId, deviceId, userId });
  return insertLicense(pool, [businessId, branchId || null, deviceId || null, userId || null, licenseType, await platformToday(), expiresAt]);
};

/** Generates unassigned keys for a company (Settings › License Keys). */
const generateLicenseKeys = async ({ businessId, branchId, licenseType, quantity }) => {
  await assertBelongsToCompany(pool, { businessId, branchId });
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const ids = [];
    for (let i = 0; i < quantity; i += 1) {
      ids.push((await insertLicense(client, [businessId, branchId || null, null, null, licenseType, null, null])).id);
    }
    await client.query("COMMIT");
    return ids;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
};

/**
 * Edits a license. Assigning an available key to a user/device stamps assigned_at and, when no
 * expiry is given, sets it from `defaultExpiry`.
 */
const updateLicense = async (id, fields, { defaultExpiry }) => {
  const { rows } = await pool.query(`SELECT * FROM licenses WHERE id = $1`, [id]);
  const current = rows[0];
  if (!current) return null;
  const next = {
    businessId: fields.businessId ?? current.business_id,
    branchId: fields.branchId !== undefined ? fields.branchId : current.branch_id,
    deviceId: fields.deviceId !== undefined ? fields.deviceId : current.device_id,
    userId: fields.userId !== undefined ? fields.userId : current.user_id,
    licenseType: fields.licenseType ?? current.license_type,
    expiresAt: fields.expiresAt !== undefined ? fields.expiresAt : current.expires_at,
  };
  if (next.businessId !== current.business_id) {
    // Moving a key to another company drops assignments from the old one unless new ones are given.
    if (fields.branchId === undefined) next.branchId = null;
    if (fields.deviceId === undefined) next.deviceId = null;
    if (fields.userId === undefined) next.userId = null;
  }
  await assertBelongsToCompany(pool, next);
  const assigned = Boolean(next.userId || next.deviceId);
  const wasAssigned = Boolean(current.user_id || current.device_id);
  let assignedAt = current.assigned_at;
  let expiresAt = next.expiresAt;
  if (assigned && !wasAssigned) assignedAt = await platformToday();
  // An assigned license always has an expiry: keep the current one, or use the default duration.
  if (assigned && !expiresAt) expiresAt = current.expires_at || defaultExpiry;
  if (!assigned) {
    assignedAt = null;
    expiresAt = null;
  }
  await pool.query(
    `UPDATE licenses SET business_id = $2, branch_id = $3, device_id = $4, user_id = $5, license_type = $6,
       assigned_at = $7, expires_at = $8, expiry_alert_sent_at = CASE WHEN $8::date IS DISTINCT FROM expires_at THEN NULL ELSE expiry_alert_sent_at END,
       updated_at = NOW()
     WHERE id = $1`,
    [id, next.businessId, next.branchId || null, next.deviceId || null, next.userId || null, next.licenseType, assignedAt, expiresAt]
  );
  return { id };
};

/** Extends from the later of today and the current expiry; clears a revoke. */
const renewLicense = async (id, months, db = pool) => {
  const { rows } = await db.query(
    `UPDATE licenses SET
       expires_at = (GREATEST(COALESCE(expires_at, platform_today()), platform_today()) + ($2 || ' months')::interval)::date,
       assigned_at = COALESCE(assigned_at, platform_today()),
       revoked_at = NULL, expiry_alert_sent_at = NULL, updated_at = NOW()
     WHERE id = $1 RETURNING id`,
    [id, String(months)]
  );
  return rows[0] || null;
};

const revokeLicense = async (id) =>
  (await pool.query(`UPDATE licenses SET revoked_at = NOW(), updated_at = NOW() WHERE id = $1 RETURNING id`, [id])).rows[0] || null;

const deleteLicense = async (id) => (await pool.query(`DELETE FROM licenses WHERE id = $1`, [id])).rowCount > 0;

/** Branches, devices and users of one company, for the license / device forms. */
const companyAssignables = async (businessId) => {
  const { rows: biz } = await pool.query(`SELECT user_id FROM businesses WHERE id = $1`, [businessId]);
  if (!biz[0]) return null;
  const [branches, devices, users] = await Promise.all([
    pool.query(`SELECT id, code, name FROM branches WHERE business_id = $1 ORDER BY name`, [businessId]),
    pool.query(`SELECT id, name, device_type, branch_id FROM devices WHERE business_id = $1 ORDER BY name`, [businessId]),
    pool.query(
      `SELECT id, name, email, COALESCE(role, 'owner') AS role, branch_id FROM users
       WHERE user_id = $1 OR owner_user_id = $1 ORDER BY (owner_user_id IS NULL) DESC, name`,
      [biz[0].user_id]
    ),
  ]);
  return { branches: branches.rows, devices: devices.rows, users: users.rows };
};

/**
 * True when the company must be treated as unlicensed: it has at least one assigned license and
 * none is still valid once the grace period is counted. Companies without licenses are never
 * affected, so turning on auto-deactivation cannot lock out companies that were never licensed.
 */
const companyLicenseLapsed = async (ownerUserId, graceDays) => {
  const { rows } = await pool.query(
    `SELECT
       EXISTS (SELECT 1 FROM licenses l JOIN businesses b ON b.id = l.business_id
               WHERE b.user_id = $1 AND (l.user_id IS NOT NULL OR l.device_id IS NOT NULL)) AS has_licenses,
       EXISTS (SELECT 1 FROM licenses l JOIN businesses b ON b.id = l.business_id
               WHERE b.user_id = $1 AND l.revoked_at IS NULL AND (l.user_id IS NOT NULL OR l.device_id IS NOT NULL)
                 AND (l.expires_at IS NULL OR l.expires_at + $2::int >= platform_today())) AS has_valid`,
    [ownerUserId, graceDays]
  );
  return rows[0].has_licenses && !rows[0].has_valid;
};

module.exports = {
  DEVICE_TYPES,
  LICENSE_TYPES,
  createLicenseTables,
  listDevices,
  findDeviceById,
  createDevice,
  updateDevice,
  deleteDevice,
  listLicenses,
  findLicenseById,
  assignNewLicense,
  generateLicenseKeys,
  updateLicense,
  renewLicense,
  revokeLicense,
  deleteLicense,
  companyAssignables,
  companyLicenseLapsed,
};
