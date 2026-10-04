const { pool } = require("../config/db");
const {
  createSalesDocument,
  updateSalesDocument,
  findSalesDocumentById,
  deleteSalesDocument,
} = require("./salesModel");
const { findItemsByUserId } = require("./itemCatalogModel");
const { findItemCategoriesByUserId } = require("./itemCategoryModel");
const { findPartiesByUserId } = require("./partyModel");
const { findSettingsByUserId } = require("./settingsModel");
const restaurant = require("./posRestaurantModel");

const POS_CHANNEL = "pos";
const POS_PREFIX = "POS";
const ORDER_TYPES = ["take_away", "dine_in", "delivery"];
/** Delivery charges travel as a non-stock, untaxed bill line so every report's totals include them. */
const DELIVERY_CODE = "DELIVERY";
const isDeliveryLine = (item) =>
  !(item.itemId ?? item.item_id) && String(item.itemCode || item.item_code || "").toUpperCase() === DELIVERY_CODE;

const nextPosBillNo = async (userId) => {
  const { rows } = await pool.query(
    `
      SELECT doc_no
      FROM sales_documents
      WHERE user_id = $1
        AND channel = $2
        AND doc_no ~ $3
    `,
    [userId, POS_CHANNEL, `^${POS_PREFIX}-[0-9]+$`]
  );

  let max = 0;
  for (const row of rows) {
    const parts = String(row.doc_no || "").split("-");
    const n = Number(parts[parts.length - 1]);
    if (Number.isFinite(n) && n > max) max = n;
  }
  return `${POS_PREFIX}-${String(max + 1).padStart(5, "0")}`;
};

const getPosCatalog = async (userId) => {
  const [items, categories, parties, settings, balances] = await Promise.all([
    findItemsByUserId({ userId }),
    findItemCategoriesByUserId(userId),
    findPartiesByUserId(userId),
    findSettingsByUserId(userId),
    pool.query(
      `
        SELECT d.party_id,
               COALESCE(SUM(d.balance_due) FILTER (WHERE d.doc_type = 'sales_invoice'), 0)
             - COALESCE(SUM(d.balance_due) FILTER (WHERE d.doc_type = 'purchase_bill'), 0) AS outstanding
        FROM sales_documents d
        WHERE d.user_id = $1 AND d.party_id IS NOT NULL AND COALESCE(d.status, '') NOT IN ('cancelled', 'held')
        GROUP BY d.party_id
      `,
      [userId]
    ),
  ]);
  const outstandingByParty = Object.fromEntries(balances.rows.map((r) => [r.party_id, Number(r.outstanding)]));
  const openingOf = (p) => {
    const value = Number(String(p.opening_balance ?? "").trim());
    return Number.isFinite(value) ? value : 0;
  };

  const products = (items || []).filter((item) => {
    const type = String(item.item_type || "product").toLowerCase();
    return type === "product" || type === "service" || !item.item_type;
  });

  return {
    products,
    categories: categories || [],
    parties: (parties || [])
      .filter((p) => p.is_active !== false)
      .map((p) => ({ ...p, balance: Number((openingOf(p) + (outstandingByParty[p.id] || 0)).toFixed(2)) })),
    settings: {
      enableTax: settings?.enable_tax !== false,
      enableDiscount: settings?.enable_discount !== false,
    },
  };
};

const findPosBills = async ({ userId, status, search }) => {
  const params = [userId, POS_CHANNEL];
  let where = `d.user_id = $1 AND d.channel = $2 AND d.doc_type = 'sales_invoice'`;

  const statuses = String(status || "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  if (statuses.length) {
    params.push(statuses);
    where += ` AND d.status = ANY($${params.length}::text[])`;
  }
  if (search) {
    params.push(`%${search}%`);
    where += ` AND (d.doc_no ILIKE $${params.length} OR d.party_name ILIKE $${params.length} OR t.name ILIKE $${params.length})`;
  }

  const { rows } = await pool.query(
    `
      SELECT d.*, t.name AS table_name, ${restaurant.instant("d.created_at")} AS opened_at
      FROM sales_documents d
      LEFT JOIN pos_tables t ON t.id = d.table_id
      WHERE ${where}
      ORDER BY d.id DESC
      LIMIT 200
    `,
    params
  );

  if (!rows.length) return [];
  const ids = rows.map((r) => r.id);
  const { rows: itemRows } = await pool.query(
    `
      SELECT *
      FROM sales_document_items
      WHERE document_id = ANY($1::int[])
      ORDER BY id ASC
    `,
    [ids]
  );
  const grouped = itemRows.reduce((acc, row) => {
    if (!acc[row.document_id]) acc[row.document_id] = [];
    acc[row.document_id].push(row);
    return acc;
  }, {});

  return rows.map((doc) => ({
    ...doc,
    items: grouped[doc.id] || [],
    payments: parsePayments(doc.payments_json),
  }));
};

const parsePayments = (raw) => {
  if (!raw) return [];
  try {
    const parsed = typeof raw === "string" ? JSON.parse(raw) : raw;
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
};

const getPosBillById = async ({ userId, id }) => {
  const doc = await findSalesDocumentById({
    userId,
    docType: "sales_invoice",
    id,
  });
  if (!doc || doc.channel !== POS_CHANNEL) return null;
  const table = doc.table_id ? await restaurant.tableBelongsToUser(userId, doc.table_id) : null;
  return { ...doc, table_name: table?.name ?? null, opened_at: await openedAt(doc.id), payments: parsePayments(doc.payments_json) };
};

const openedAt = async (id) =>
  (await pool.query(`SELECT ${restaurant.instant("created_at")} AS opened_at FROM sales_documents WHERE id = $1`, [id])).rows[0]?.opened_at ?? null;

/** Restaurant details of a POS sale: table, guests, reservation, delivery and kitchen status. */
const readOrderMeta = (body) => {
  const orderType = ORDER_TYPES.includes(body.orderType || body.order_type) ? body.orderType || body.order_type : "take_away";
  const delivery = body.delivery && typeof body.delivery === "object" ? body.delivery : {};
  const charges = Math.max(Number(delivery.charges || 0), 0);
  return {
    orderType,
    tableId: orderType === "dine_in" ? Number(body.tableId ?? body.table_id) || null : null,
    guests: orderType === "dine_in" ? Math.max(Math.min(Number(body.guests) || 0, 200), 0) || null : null,
    reservationId: orderType === "dine_in" ? Number(body.reservationId ?? body.reservation_id) || null : null,
    orderStatus: String(body.orderStatus || body.order_status || "").trim(),
    customerPhone: String(body.customerPhone || body.customer_phone || "").trim().slice(0, 40) || null,
    delivery:
      orderType === "delivery"
        ? {
            phone: String(delivery.phone || "").trim().slice(0, 40),
            address: String(delivery.address || "").trim().slice(0, 500),
            charges: Number.isFinite(charges) ? Number(charges.toFixed(2)) : 0,
            rider: String(delivery.rider || "").trim().slice(0, 120) || null,
            instructions: String(delivery.instructions || "").trim().slice(0, 300) || null,
          }
        : null,
  };
};

const buildPosPayload = (body, { isHold, meta }) => {
  const payments = (Array.isArray(body.payments) ? body.payments : [])
    .map((p) => ({ mode: String(p.mode || p.type || "Cash"), amount: Number(Number(p.amount || 0).toFixed(2)) }))
    .filter((p) => p.amount > 0);
  const primaryMode =
    [...payments].sort((a, b) => b.amount - a.amount)[0]?.mode || body.paymentMode || "Cash";
  const receivedAmount = Number(
    body.receivedAmount ??
      body.received_amount ??
      payments.reduce((sum, p) => sum + Number(p.amount || 0), 0) ??
      0
  );

  let status = isHold ? "held" : body.status;
  if (isHold) {
    status = "held";
  } else if (!status) {
    // Let sales model derive paid/partial/unpaid from received amount
    status = "";
  }

  const payload = {
    doc_no: body.docNo || body.doc_no,
    party_id: body.partyId ?? body.party_id ?? null,
    party_name: body.partyName || body.party_name || "Walk-in Customer",
    doc_date: body.docDate || body.doc_date || new Date().toLocaleDateString("en-CA"),
    status: isHold ? "held" : status || undefined,
    payment_mode: primaryMode,
    bank_account: body.bankAccount || body.bank_account,
    reference_no: body.referenceNo || body.reference_no,
    notes: body.notes,
    channel: POS_CHANNEL,
    order_type: meta.orderType,
    delivery_address: meta.delivery?.address || undefined,
    transporter: meta.delivery?.rider || undefined,
    payments,
    received_amount: isHold ? 0 : receivedAmount,
    items: (body.items || []).filter((item) => !isDeliveryLine(item)).map((item) => ({
      item_id: item.itemId ?? item.item_id ?? null,
      item_name: item.itemName || item.item_name,
      item_code: item.itemCode || item.item_code,
      unit: item.unit,
      quantity: item.quantity,
      rate: item.rate,
      discount: item.discount || 0,
      tax_percent: item.taxPercent ?? item.tax_percent ?? 0,
      // Kitchen note for the line ("no onions"); stored in the line's free-text column.
      reason: String(item.note ?? item.reason ?? "").trim().slice(0, 300) || null,
    })),
  };
  if (meta.delivery && meta.delivery.charges > 0) {
    payload.items.push({
      item_id: null,
      item_name: "Delivery Charges",
      item_code: DELIVERY_CODE,
      unit: null,
      quantity: 1,
      rate: meta.delivery.charges,
      discount: 0,
      tax_percent: 0,
      reason: null,
    });
  }
  return payload;
};

/** Checks the table / reservation / delivery details before anything is saved. */
const validateOrderMeta = async (userId, meta, billId) => {
  if (meta.tableId) {
    const table = await restaurant.tableBelongsToUser(userId, meta.tableId);
    if (!table) throw restaurant.httpError(400, "Table not found");
    const busy = await restaurant.openOrderOnTable(userId, meta.tableId, billId || null);
    if (busy) throw restaurant.httpError(409, `${table.name} already has an open order (${busy.doc_no})`);
  }
  if (meta.reservationId && !(await restaurant.findReservation(userId, meta.reservationId))) {
    throw restaurant.httpError(400, "Reservation not found");
  }
  if (meta.delivery) {
    if (!meta.delivery.phone) throw restaurant.httpError(400, "Enter the customer's phone number for delivery", { phone: "Required" });
    if (!meta.delivery.address) throw restaurant.httpError(400, "Enter the delivery address", { address: "Required" });
  }
};

/** Stores the restaurant columns and keeps reservations in step with the order. */
const applyOrderMeta = async ({ userId, saved, meta, isHold, isNew, existing }) => {
  let orderStatus;
  if (isHold) {
    orderStatus = restaurant.OPEN_ORDER_STATUSES.includes(meta.orderStatus)
      ? meta.orderStatus
      : restaurant.OPEN_ORDER_STATUSES.includes(existing?.order_status) ? existing.order_status : "new";
  } else {
    orderStatus = restaurant.ORDER_STATUSES.includes(meta.orderStatus) && meta.orderStatus !== "cancelled" ? meta.orderStatus : "completed";
  }
  const reservationId = meta.reservationId || existing?.reservation_id || null;
  const posMeta = {
    customer_phone: meta.customerPhone || meta.delivery?.phone || null,
    delivery: meta.delivery,
  };
  try {
    await pool.query(
      `UPDATE sales_documents SET table_id = $3, guests = $4, reservation_id = $5, order_status = $6, pos_meta = $7::jsonb
       WHERE id = $1 AND user_id = $2`,
      [saved.id, userId, meta.tableId, meta.guests, reservationId, orderStatus, JSON.stringify(posMeta)]
    );
  } catch (error) {
    if (error.code === "23505") {
      // Another cashier opened this table a moment ago. A brand-new open order is discarded (it moved no stock).
      if (isNew && isHold) await pool.query(`DELETE FROM sales_documents WHERE id = $1 AND user_id = $2`, [saved.id, userId]);
      throw restaurant.httpError(409, "This table was just taken by another order. Refresh the tables and choose again.");
    }
    throw error;
  }

  if (reservationId) {
    // Ordering means the guests have arrived; paying closes the reservation.
    await pool.query(
      `UPDATE pos_reservations SET order_id = $3, table_id = COALESCE($4, table_id),
         status = CASE WHEN $5::boolean THEN (CASE WHEN status = 'booked' THEN 'seated' ELSE status END) ELSE 'completed' END,
         seated_at = COALESCE(seated_at, NOW()), updated_at = NOW()
       WHERE id = $1 AND user_id = $2 AND status IN ('booked', 'seated')`,
      [reservationId, userId, saved.id, meta.tableId, isHold]
    );
  }
  if (!isHold && meta.tableId) {
    // Paying a table's bill frees it: any reservation still seated there is finished.
    await pool.query(
      `UPDATE pos_reservations SET status = 'completed', order_id = COALESCE(order_id, $3), updated_at = NOW()
       WHERE user_id = $1 AND table_id = $2 AND status = 'seated'`,
      [userId, meta.tableId, saved.id]
    );
  }
  return {
    ...saved,
    table_id: meta.tableId,
    guests: meta.guests,
    reservation_id: reservationId,
    order_status: orderStatus,
    pos_meta: posMeta,
    opened_at: await openedAt(saved.id),
  };
};

const savePosSale = async ({ userId, body, isHold, options }) => {
  const billId = Number(body.billId || body.id || 0);
  const meta = readOrderMeta(body);
  const payload = buildPosPayload(body, { isHold, meta });

  if (!payload.items.some((item) => item.item_code !== DELIVERY_CODE || item.item_id)) {
    const err = new Error("Add at least one product");
    err.statusCode = 400;
    throw err;
  }
  await validateOrderMeta(userId, meta, billId);

  if (!payload.doc_no) {
    payload.doc_no = await nextPosBillNo(userId);
  }

    if (billId) {
    const existing = await getPosBillById({ userId, id: billId });
    if (!existing) {
      const err = new Error("POS bill not found");
      err.statusCode = 404;
      throw err;
    }
    const existingStatus = String(existing.status || "").toLowerCase();
    if (
      !isHold &&
      existingStatus === "paid" &&
      !body.force
    ) {
      // Idempotent: returning paid bill avoids "cannot edit" on Save/Print again
      return { ...existing, payments: parsePayments(existing.payments_json) };
    }
    if (existingStatus !== "held") {
      throw restaurant.httpError(409, `${existing.doc_no} is already ${existingStatus}. Completed bills can't be changed here.`);
    }

    const updated = await updateSalesDocument({
      userId,
      docType: "sales_invoice",
      id: billId,
      payload,
      items: payload.items,
      options: { ...options, deductStock: !isHold && existingStatus === "held" },
    });
    const withMeta = await applyOrderMeta({ userId, saved: updated, meta, isHold, isNew: false, existing });
    return { ...withMeta, table_name: await tableName(userId, meta.tableId), payments: parsePayments(updated.payments_json) };
  }

  const created = await createSalesDocument({
    userId,
    docType: "sales_invoice",
    payload,
    items: payload.items,
    options: { ...options, deductStock: !isHold },
  });
  const withMeta = await applyOrderMeta({ userId, saved: created, meta, isHold, isNew: true, existing: null });
  return { ...withMeta, table_name: await tableName(userId, meta.tableId), payments: parsePayments(created.payments_json) };
};

const tableName = async (userId, tableId) => (tableId ? (await restaurant.tableBelongsToUser(userId, tableId))?.name ?? null : null);

const deletePosBill = async ({ userId, id }) => {
  const existing = await getPosBillById({ userId, id });
  if (!existing) return false;
  if (String(existing.status).toLowerCase() !== "held") {
    const err = new Error("Only held bills can be deleted");
    err.statusCode = 400;
    throw err;
  }
  return deleteSalesDocument({ userId, docType: "sales_invoice", id });
};

module.exports = {
  POS_CHANNEL,
  DELIVERY_CODE,
  nextPosBillNo,
  getPosCatalog,
  findPosBills,
  getPosBillById,
  savePosSale,
  deletePosBill,
};
