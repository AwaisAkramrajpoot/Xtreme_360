const { pool } = require("../config/db");

/**
 * Restaurant layer of the POS: tables, reservations and the order (kitchen) status.
 *
 * Orders are POS bills in `sales_documents` (channel 'pos'). An open order is a bill with
 * status 'held' (no stock moved, no payment yet); paying it goes through the normal POS checkout.
 * Table status is never stored — it is derived, so it can't drift:
 *   occupied  → an open order on the table, or a reservation that has been seated
 *   reserved  → a booked reservation starting within RESERVED_AHEAD_MIN (or started up to
 *               RESERVED_GRACE_MIN ago and not yet seated)
 *   free      → otherwise
 */

const ORDER_STATUSES = ["new", "preparing", "ready", "served", "out_for_delivery", "completed", "cancelled"];
const OPEN_ORDER_STATUSES = ["new", "preparing", "ready", "served", "out_for_delivery"];
const RESERVATION_STATUSES = ["booked", "seated", "completed", "cancelled", "no_show"];
const RESERVED_AHEAD_MIN = 120;
const RESERVED_GRACE_MIN = 60;
/** Two bookings on one table closer than this clash. */
const RESERVATION_SLOT_MIN = 120;

/**
 * created_at columns are TIMESTAMP (no zone) filled by NOW() in the database's zone. This turns one
 * back into the real instant, so clients show the right clock time and timers whatever the zone.
 */
const instant = (column) => `(${column} AT TIME ZONE current_setting('TimeZone'))`;

const httpError = (statusCode, message, errors) => {
  const error = new Error(message);
  error.statusCode = statusCode;
  if (errors) error.errors = errors;
  return error;
};

const createPosRestaurantTables = async () => {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS pos_tables (
      id SERIAL PRIMARY KEY,
      user_id VARCHAR(36) NOT NULL REFERENCES users(user_id) ON DELETE CASCADE,
      name VARCHAR(60) NOT NULL,
      area VARCHAR(80),
      capacity INTEGER NOT NULL DEFAULT 4,
      sort_order INTEGER NOT NULL DEFAULT 0,
      is_active BOOLEAN NOT NULL DEFAULT TRUE,
      created_at TIMESTAMP DEFAULT NOW(),
      updated_at TIMESTAMP DEFAULT NOW()
    )
  `);
  await pool.query(`CREATE UNIQUE INDEX IF NOT EXISTS pos_tables_user_name_idx ON pos_tables (user_id, LOWER(name))`);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS pos_reservations (
      id SERIAL PRIMARY KEY,
      user_id VARCHAR(36) NOT NULL REFERENCES users(user_id) ON DELETE CASCADE,
      table_id INTEGER REFERENCES pos_tables(id) ON DELETE SET NULL,
      party_id INTEGER,
      customer_name VARCHAR(180) NOT NULL,
      customer_phone VARCHAR(40),
      reservation_date DATE NOT NULL,
      reservation_time TIME NOT NULL,
      guests INTEGER NOT NULL DEFAULT 2,
      status VARCHAR(20) NOT NULL DEFAULT 'booked',
      notes TEXT,
      order_id INTEGER,
      seated_at TIMESTAMP,
      created_at TIMESTAMP DEFAULT NOW(),
      updated_at TIMESTAMP DEFAULT NOW()
    )
  `);
  await pool.query(
    `CREATE INDEX IF NOT EXISTS pos_reservations_user_date_idx ON pos_reservations (user_id, reservation_date)`
  );

  // POS order columns on the shared sales document (only POS bills use them).
  const columns = [
    "table_id INTEGER REFERENCES pos_tables(id) ON DELETE SET NULL",
    "reservation_id INTEGER REFERENCES pos_reservations(id) ON DELETE SET NULL",
    "guests INTEGER",
    "order_status VARCHAR(30)",
    "pos_meta JSONB",
  ];
  for (const column of columns) {
    await pool.query(`ALTER TABLE sales_documents ADD COLUMN IF NOT EXISTS ${column}`);
  }
  // One open order per table, guaranteed by the database (two cashiers can't both open table 5).
  await pool.query(`
    CREATE UNIQUE INDEX IF NOT EXISTS sales_documents_open_table_idx
    ON sales_documents (table_id)
    WHERE table_id IS NOT NULL AND status = 'held' AND channel = 'pos'
  `);
};

/* ---------------- tables ---------------- */

const readTable = (body, partial) => {
  const errors = {};
  const out = {};
  const has = (k) => Object.prototype.hasOwnProperty.call(body, k);
  if (!partial || has("name")) {
    out.name = String(body.name || "").trim().slice(0, 60);
    if (!out.name) errors.name = "Table name is required";
  }
  if (!partial || has("area")) out.area = String(body.area || "").trim().slice(0, 80) || null;
  if (!partial || has("capacity")) {
    out.capacity = Number(body.capacity ?? 4);
    if (!Number.isInteger(out.capacity) || out.capacity < 1 || out.capacity > 50) errors.capacity = "Seats must be 1 to 50";
  }
  if (has("sort_order")) out.sort_order = Number(body.sort_order) || 0;
  if (has("is_active")) out.is_active = body.is_active === true || body.is_active === "true";
  if (Object.keys(errors).length) throw httpError(400, Object.values(errors)[0], errors);
  return out;
};

const duplicateName = (error) => {
  if (error.code === "23505") return httpError(409, "A table with this name already exists", { name: "Already in use" });
  return error;
};

/**
 * Tables with their live status at the cashier's local date/time (`date` YYYY-MM-DD, `time` HH:MM),
 * the open order on each, and the reservation that makes it reserved (or the next one today).
 */
const listTables = async (userId, { date, time, includeInactive = false }) => {
  const { rows } = await pool.query(
    `
      SELECT t.id, t.name, t.area, t.capacity, t.sort_order, t.is_active,
             o.id AS order_id, o.doc_no AS order_no, o.total_amount AS order_total, o.guests AS order_guests,
             o.order_status, o.party_name AS order_party, o.opened_at AS order_opened_at,
             rs.id AS seated_reservation_id, rs.customer_name AS seated_customer,
             r.id AS reservation_id, r.customer_name AS reservation_customer, r.customer_phone AS reservation_phone,
             TO_CHAR(r.reservation_time, 'HH24:MI') AS reservation_time, r.guests AS reservation_guests,
             (r.id IS NOT NULL AND (r.reservation_date + r.reservation_time)
                <= ($2::date + $3::time) + make_interval(mins => $4)) AS reservation_due
      FROM pos_tables t
      LEFT JOIN LATERAL (
        SELECT d.id, d.doc_no, d.total_amount, d.guests, d.order_status, d.party_name, ${instant("d.created_at")} AS opened_at
        FROM sales_documents d
        WHERE d.user_id = t.user_id AND d.channel = 'pos' AND d.table_id = t.id AND d.status = 'held'
        ORDER BY d.id DESC LIMIT 1
      ) o ON TRUE
      LEFT JOIN LATERAL (
        SELECT x.id, x.customer_name FROM pos_reservations x
        WHERE x.user_id = t.user_id AND x.table_id = t.id AND x.status = 'seated' AND x.reservation_date = $2::date
        ORDER BY x.seated_at DESC NULLS LAST LIMIT 1
      ) rs ON TRUE
      LEFT JOIN LATERAL (
        SELECT x.* FROM pos_reservations x
        WHERE x.user_id = t.user_id AND x.table_id = t.id AND x.status = 'booked' AND x.reservation_date = $2::date
          AND (x.reservation_date + x.reservation_time) >= ($2::date + $3::time) - make_interval(mins => $5)
        ORDER BY x.reservation_time LIMIT 1
      ) r ON TRUE
      WHERE t.user_id = $1 AND ($6::boolean OR t.is_active)
      ORDER BY COALESCE(t.area, ''), t.sort_order, LENGTH(t.name), t.name
    `,
    [userId, date, time, RESERVED_AHEAD_MIN, RESERVED_GRACE_MIN, includeInactive]
  );
  return rows.map((row) => ({
    ...row,
    order_total: row.order_total === null ? null : Number(row.order_total),
    status: row.order_id || row.seated_reservation_id ? "occupied" : row.reservation_due ? "reserved" : "free",
  }));
};

const createTable = async (userId, body) => {
  const t = readTable(body, false);
  try {
    const { rows } = await pool.query(
      `INSERT INTO pos_tables (user_id, name, area, capacity, sort_order)
       VALUES ($1::varchar, $2, $3, $4,
               COALESCE($5::int, (SELECT COALESCE(MAX(sort_order), 0) + 1 FROM pos_tables WHERE user_id = $1::varchar)))
       RETURNING *`,
      [userId, t.name, t.area, t.capacity, t.sort_order ?? null]
    );
    return rows[0];
  } catch (error) {
    throw duplicateName(error);
  }
};

const updateTable = async (userId, id, body) => {
  const t = readTable(body, true);
  try {
    const { rows } = await pool.query(
      `UPDATE pos_tables SET
         name = COALESCE($3, name),
         area = CASE WHEN $4::boolean THEN $5 ELSE area END,
         capacity = COALESCE($6, capacity),
         sort_order = COALESCE($7, sort_order),
         is_active = COALESCE($8, is_active),
         updated_at = NOW()
       WHERE id = $1 AND user_id = $2 RETURNING *`,
      [id, userId, t.name ?? null, "area" in t, t.area ?? null, t.capacity ?? null, t.sort_order ?? null, t.is_active ?? null]
    );
    return rows[0] || null;
  } catch (error) {
    throw duplicateName(error);
  }
};

const deleteTable = async (userId, id) => {
  const { rows } = await pool.query(
    `SELECT EXISTS (SELECT 1 FROM sales_documents WHERE table_id = $1 AND status = 'held' AND channel = 'pos') AS busy
     FROM pos_tables WHERE id = $1 AND user_id = $2`,
    [id, userId]
  );
  if (!rows[0]) return false;
  if (rows[0].busy) throw httpError(409, "This table has an open order. Close or move the order first.");
  await pool.query(`DELETE FROM pos_tables WHERE id = $1 AND user_id = $2`, [id, userId]);
  return true;
};

const tableBelongsToUser = async (userId, tableId) =>
  (await pool.query(`SELECT id, name, is_active FROM pos_tables WHERE id = $1 AND user_id = $2`, [tableId, userId])).rows[0] || null;

/** The open order already on a table (other than `exceptId`), or null. */
const openOrderOnTable = async (userId, tableId, exceptId = null) =>
  (
    await pool.query(
      `SELECT id, doc_no FROM sales_documents
       WHERE user_id = $1 AND table_id = $2 AND status = 'held' AND channel = 'pos' AND ($3::int IS NULL OR id <> $3)
       LIMIT 1`,
      [userId, tableId, exceptId]
    )
  ).rows[0] || null;

/* ---------------- reservations ---------------- */

const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d(:[0-5]\d)?$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

const RESERVATION_SELECT = `
  SELECT r.id, r.table_id, t.name AS table_name, t.area AS table_area, t.capacity AS table_capacity,
         r.party_id, r.customer_name, r.customer_phone, r.reservation_date,
         TO_CHAR(r.reservation_time, 'HH24:MI') AS reservation_time, r.guests, r.status, r.notes,
         r.order_id, r.seated_at, r.created_at, r.updated_at
  FROM pos_reservations r LEFT JOIN pos_tables t ON t.id = r.table_id`;

const readReservation = (body, partial) => {
  const errors = {};
  const out = {};
  const has = (k) => Object.prototype.hasOwnProperty.call(body, k);
  if (!partial || has("customer_name")) {
    out.customer_name = String(body.customer_name || "").trim().slice(0, 180);
    if (!out.customer_name) errors.customer_name = "Customer name is required";
  }
  if (!partial || has("customer_phone")) out.customer_phone = String(body.customer_phone || "").trim().slice(0, 40) || null;
  if (!partial || has("reservation_date")) {
    out.reservation_date = String(body.reservation_date || "").trim();
    if (!DATE_RE.test(out.reservation_date)) errors.reservation_date = "Choose a date";
  }
  if (!partial || has("reservation_time")) {
    out.reservation_time = String(body.reservation_time || "").trim();
    if (!TIME_RE.test(out.reservation_time)) errors.reservation_time = "Choose a time";
  }
  if (!partial || has("guests")) {
    out.guests = Number(body.guests ?? 2);
    if (!Number.isInteger(out.guests) || out.guests < 1 || out.guests > 200) errors.guests = "Guests must be 1 to 200";
  }
  if (!partial || has("table_id")) out.table_id = Number(body.table_id) || null;
  if (!partial || has("party_id")) out.party_id = Number(body.party_id) || null;
  if (!partial || has("notes")) out.notes = String(body.notes || "").trim().slice(0, 500) || null;
  if (Object.keys(errors).length) throw httpError(400, Object.values(errors)[0], errors);
  return out;
};

/** Booked/seated reservations on the same table whose slots overlap. */
const reservationClash = async (userId, { tableId, date, time, exceptId = null }) =>
  (
    await pool.query(
      `SELECT r.id, r.customer_name, TO_CHAR(r.reservation_time, 'HH24:MI') AS reservation_time
       FROM pos_reservations r
       WHERE r.user_id = $1 AND r.table_id = $2 AND r.reservation_date = $3::date
         AND r.status IN ('booked', 'seated') AND ($5::int IS NULL OR r.id <> $5)
         AND ABS(EXTRACT(EPOCH FROM (r.reservation_time - $4::time))) < $6 * 60
       LIMIT 1`,
      [userId, tableId, date, time, exceptId, RESERVATION_SLOT_MIN]
    )
  ).rows[0] || null;

const assertReservationTable = async (userId, r, exceptId) => {
  if (!r.table_id) return;
  const table = await tableBelongsToUser(userId, r.table_id);
  if (!table) throw httpError(400, "Table not found", { table_id: "Table not found" });
  const clash = await reservationClash(userId, { tableId: r.table_id, date: r.reservation_date, time: r.reservation_time, exceptId });
  if (clash) {
    throw httpError(409, `${table.name} is already reserved for ${clash.customer_name} at ${clash.reservation_time}`, {
      table_id: "Already reserved around this time",
    });
  }
};

const listReservations = async (userId, { date, from, to, status }) => {
  const params = [userId];
  let where = "r.user_id = $1";
  if (date && DATE_RE.test(date)) {
    params.push(date);
    where += ` AND r.reservation_date = $${params.length}::date`;
  } else {
    if (from && DATE_RE.test(from)) {
      params.push(from);
      where += ` AND r.reservation_date >= $${params.length}::date`;
    }
    if (to && DATE_RE.test(to)) {
      params.push(to);
      where += ` AND r.reservation_date <= $${params.length}::date`;
    }
  }
  const statuses = String(status || "").split(",").map((s) => s.trim()).filter((s) => RESERVATION_STATUSES.includes(s));
  if (statuses.length) {
    params.push(statuses);
    where += ` AND r.status = ANY($${params.length}::text[])`;
  }
  const { rows } = await pool.query(`${RESERVATION_SELECT} WHERE ${where} ORDER BY r.reservation_date, r.reservation_time LIMIT 300`, params);
  return rows;
};

const findReservation = async (userId, id) =>
  (await pool.query(`${RESERVATION_SELECT} WHERE r.user_id = $1 AND r.id = $2`, [userId, id])).rows[0] || null;

const createReservation = async (userId, body) => {
  const r = readReservation(body, false);
  await assertReservationTable(userId, r, null);
  const { rows } = await pool.query(
    `INSERT INTO pos_reservations (user_id, table_id, party_id, customer_name, customer_phone, reservation_date, reservation_time, guests, notes)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id`,
    [userId, r.table_id, r.party_id, r.customer_name, r.customer_phone, r.reservation_date, r.reservation_time, r.guests, r.notes]
  );
  return findReservation(userId, rows[0].id);
};

const updateReservation = async (userId, id, body) => {
  const existing = await findReservation(userId, id);
  if (!existing) return null;
  if (!["booked", "seated"].includes(existing.status)) throw httpError(409, "Only booked or seated reservations can be edited");
  const patch = readReservation(body, true);
  const merged = {
    table_id: "table_id" in patch ? patch.table_id : existing.table_id,
    reservation_date: patch.reservation_date || existing.reservation_date,
    reservation_time: patch.reservation_time || existing.reservation_time,
  };
  await assertReservationTable(userId, merged, id);
  await pool.query(
    `UPDATE pos_reservations SET
       table_id = $3, party_id = CASE WHEN $4::boolean THEN $5 ELSE party_id END,
       customer_name = COALESCE($6, customer_name),
       customer_phone = CASE WHEN $7::boolean THEN $8 ELSE customer_phone END,
       reservation_date = $9::date, reservation_time = $10::time,
       guests = COALESCE($11, guests),
       notes = CASE WHEN $12::boolean THEN $13 ELSE notes END,
       updated_at = NOW()
     WHERE id = $1 AND user_id = $2`,
    [
      id,
      userId,
      merged.table_id,
      "party_id" in patch,
      patch.party_id ?? null,
      patch.customer_name ?? null,
      "customer_phone" in patch,
      patch.customer_phone ?? null,
      merged.reservation_date,
      merged.reservation_time,
      patch.guests ?? null,
      "notes" in patch,
      patch.notes ?? null,
    ]
  );
  return findReservation(userId, id);
};

/**
 * Moves a reservation along: booked → seated (customer arrived; the table must not have another
 * open order) → completed, or booked → cancelled / no_show. Seating needs a table.
 */
const setReservationStatus = async (userId, id, status, { tableId } = {}) => {
  if (!RESERVATION_STATUSES.includes(status)) throw httpError(400, "Unknown reservation status");
  const existing = await findReservation(userId, id);
  if (!existing) return null;
  const allowed = {
    booked: ["seated", "cancelled", "no_show"],
    seated: ["completed", "booked"],
    completed: [],
    cancelled: ["booked"],
    no_show: ["booked"],
  }[existing.status];
  if (!allowed.includes(status)) throw httpError(409, `A ${existing.status.replace("_", "-")} reservation can't be marked ${status.replace("_", "-")}`);

  let table = existing.table_id;
  if (status === "seated") {
    table = Number(tableId) || existing.table_id;
    if (!table) throw httpError(400, "Choose a table to seat this reservation", { table_id: "Choose a table" });
    if (!(await tableBelongsToUser(userId, table))) throw httpError(400, "Table not found");
    const busy = await openOrderOnTable(userId, table);
    if (busy) throw httpError(409, `That table already has an open order (${busy.doc_no}). Choose another table.`);
  }
  await pool.query(
    `UPDATE pos_reservations SET status = $3::varchar, table_id = $4,
       seated_at = CASE WHEN $3::varchar = 'seated' THEN NOW() WHEN $3::varchar = 'booked' THEN NULL ELSE seated_at END,
       updated_at = NOW()
     WHERE id = $1 AND user_id = $2`,
    [id, userId, status, table]
  );
  return findReservation(userId, id);
};

const deleteReservation = async (userId, id) =>
  (await pool.query(`DELETE FROM pos_reservations WHERE id = $1 AND user_id = $2 AND status <> 'seated'`, [id, userId])).rowCount > 0;

/* ---------------- order (kitchen) status ---------------- */

/** Open orders plus paid orders the kitchen/counter is still working on. */
const listActiveOrders = async (userId) => {
  const { rows } = await pool.query(
    `
      SELECT d.*, t.name AS table_name, ${instant("d.created_at")} AS opened_at
      FROM sales_documents d LEFT JOIN pos_tables t ON t.id = d.table_id
      WHERE d.user_id = $1 AND d.channel = 'pos' AND d.doc_type = 'sales_invoice'
        AND (d.status = 'held' OR d.order_status = ANY($2::text[]))
      ORDER BY d.created_at ASC
      LIMIT 200
    `,
    [userId, OPEN_ORDER_STATUSES]
  );
  if (!rows.length) return [];
  const { rows: items } = await pool.query(
    `SELECT * FROM sales_document_items WHERE document_id = ANY($1::int[]) ORDER BY id`,
    [rows.map((r) => r.id)]
  );
  return rows.map((doc) => ({ ...doc, items: items.filter((i) => i.document_id === doc.id) }));
};

/** Kitchen/counter progress. An unpaid order can't be completed (take payment) or cancelled here (discard it). */
const setOrderStatus = async (userId, id, orderStatus) => {
  if (!ORDER_STATUSES.includes(orderStatus)) throw httpError(400, "Unknown order status");
  const { rows } = await pool.query(
    `SELECT id, status FROM sales_documents WHERE id = $1 AND user_id = $2 AND channel = 'pos' AND doc_type = 'sales_invoice'`,
    [id, userId]
  );
  const doc = rows[0];
  if (!doc) return null;
  const open = String(doc.status).toLowerCase() === "held";
  if (open && orderStatus === "completed") throw httpError(409, "Take payment to complete this order");
  if (open && orderStatus === "cancelled") throw httpError(409, "Discard the open order instead of cancelling it");
  if (!open && orderStatus === "cancelled") throw httpError(409, "A paid order can't be cancelled here. Use Sales Return.");
  await pool.query(`UPDATE sales_documents SET order_status = $3, updated_at = NOW() WHERE id = $1 AND user_id = $2`, [id, userId, orderStatus]);
  return { id, order_status: orderStatus };
};

module.exports = {
  instant,
  ORDER_STATUSES,
  OPEN_ORDER_STATUSES,
  RESERVATION_STATUSES,
  createPosRestaurantTables,
  listTables,
  createTable,
  updateTable,
  deleteTable,
  tableBelongsToUser,
  openOrderOnTable,
  listReservations,
  findReservation,
  createReservation,
  updateReservation,
  setReservationStatus,
  deleteReservation,
  listActiveOrders,
  setOrderStatus,
  httpError,
};
