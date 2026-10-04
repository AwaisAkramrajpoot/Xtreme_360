const { pool } = require("../config/db");
const { addToBin } = require("./recycleBinModel");

/**
 * Document types stored in sales_documents.
 * - isInvoice: tracks received_amount / balance_due / payment status.
 * - settles: payment types reduce the balance of this invoice type via linked_invoice_id.
 * - stockEffect: +1 adds item stock, -1 removes it (reversed on edit/delete).
 */
const DOC_TYPES = {
  quotation: { prefix: "QT", defaultStatus: "draft" },
  sale_order: { prefix: "SO", defaultStatus: "open" },
  sales_invoice: { prefix: "INV", defaultStatus: "unpaid", isInvoice: true },
  payment_in: { prefix: "RCV", defaultStatus: "received", settles: "sales_invoice" },
  sales_return: { prefix: "CN", defaultStatus: "draft", stockEffect: 1 },
  delivery_note: { prefix: "DN", defaultStatus: "pending" },
  purchase_order: { prefix: "PO", defaultStatus: "open" },
  purchase_bill: { prefix: "PB", defaultStatus: "unpaid", isInvoice: true, stockEffect: 1 },
  payment_out: { prefix: "PAY", defaultStatus: "paid", settles: "purchase_bill" },
  purchase_return: { prefix: "DR", defaultStatus: "draft", stockEffect: -1 },
};

const DOC_LABELS = {
  quotation: "Quotation",
  sale_order: "Sale Order",
  sales_invoice: "Sales Invoice",
  payment_in: "Payment In",
  sales_return: "Sales Return",
  delivery_note: "Delivery Note",
  purchase_order: "Purchase Order",
  purchase_bill: "Purchase Bill",
  payment_out: "Payment Out",
  purchase_return: "Purchase Return",
};

const isInvoiceType = (docType) => Boolean(DOC_TYPES[docType]?.isInvoice);
const settledTypeOf = (docType) => DOC_TYPES[docType]?.settles || null;
const stockEffectOf = (docType) => DOC_TYPES[docType]?.stockEffect || 0;

const createSalesTables = async () => {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS sales_documents (
      id SERIAL PRIMARY KEY,
      user_id VARCHAR(36) NOT NULL REFERENCES users(user_id) ON DELETE CASCADE,
      doc_type VARCHAR(40) NOT NULL,
      doc_no VARCHAR(60),
      party_id INTEGER,
      party_name VARCHAR(180),
      doc_date DATE,
      due_date DATE,
      status VARCHAR(40) DEFAULT 'draft',
      payment_status VARCHAR(40),
      payment_mode VARCHAR(40),
      bank_account VARCHAR(120),
      reference_no VARCHAR(120),
      source_doc_id INTEGER,
      source_doc_type VARCHAR(40),
      linked_invoice_id INTEGER,
      notes TEXT,
      terms TEXT,
      delivery_address TEXT,
      transporter VARCHAR(180),
      vehicle_no VARCHAR(80),
      subtotal NUMERIC(14,2) DEFAULT 0,
      discount_total NUMERIC(14,2) DEFAULT 0,
      tax_total NUMERIC(14,2) DEFAULT 0,
      total_amount NUMERIC(14,2) DEFAULT 0,
      received_amount NUMERIC(14,2) DEFAULT 0,
      balance_due NUMERIC(14,2) DEFAULT 0,
      created_at TIMESTAMP DEFAULT NOW(),
      updated_at TIMESTAMP DEFAULT NOW()
    );
  `);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS sales_document_items (
      id SERIAL PRIMARY KEY,
      document_id INTEGER NOT NULL REFERENCES sales_documents(id) ON DELETE CASCADE,
      item_id INTEGER,
      item_name VARCHAR(180) NOT NULL,
      item_code VARCHAR(80),
      unit VARCHAR(80),
      quantity NUMERIC(14,2) DEFAULT 1,
      rate NUMERIC(14,2) DEFAULT 0,
      discount NUMERIC(14,2) DEFAULT 0,
      tax_percent NUMERIC(14,2) DEFAULT 0,
      tax_amount NUMERIC(14,2) DEFAULT 0,
      amount NUMERIC(14,2) DEFAULT 0,
      reason TEXT,
      ordered_qty NUMERIC(14,2),
      created_at TIMESTAMP DEFAULT NOW(),
      updated_at TIMESTAMP DEFAULT NOW()
    );
  `);

  await pool.query(`
    CREATE INDEX IF NOT EXISTS idx_sales_documents_user_type
    ON sales_documents (user_id, doc_type);
  `);

  // POS / channel extensions (safe on existing DBs)
  await pool.query(`ALTER TABLE sales_documents ADD COLUMN IF NOT EXISTS channel VARCHAR(40) DEFAULT 'sales'`);
  await pool.query(`ALTER TABLE sales_documents ADD COLUMN IF NOT EXISTS order_type VARCHAR(40)`);
  await pool.query(`ALTER TABLE sales_documents ADD COLUMN IF NOT EXISTS payments_json TEXT`);

  await pool.query(`
    CREATE INDEX IF NOT EXISTS idx_sales_documents_user_channel
    ON sales_documents (user_id, channel);
  `);
};

const serializePayments = (raw) => {
  if (raw == null || raw === "") return null;
  if (typeof raw === "string") {
    try {
      JSON.parse(raw);
      return raw;
    } catch {
      return null;
    }
  }
  try {
    return JSON.stringify(raw);
  } catch {
    return null;
  }
};

const adjustStock = async (client, userId, items, multiplier) => {
  for (const item of items) {
    if (!item.item_id) continue;
    const qty = toNumber(item.quantity, 0) * multiplier;
    if (!qty) continue;
    await client.query(
      `
        UPDATE item_catalog
        SET opening_stock = COALESCE(opening_stock, 0) + $1,
            updated_at = NOW()
        WHERE id = $2 AND user_id = $3
      `,
      [qty, item.item_id, userId]
    );
  }
};

/**
 * Adds (delta > 0) or removes (delta < 0) a payment against an invoice / bill and
 * recomputes its balance and payment status.
 */
const applyPaymentToInvoice = async (client, { userId, invoiceType, invoiceId, delta }) => {
  if (!invoiceType || !invoiceId || !delta) return;
  await client.query(
    `
      UPDATE sales_documents
      SET
        received_amount = GREATEST(0, LEAST(total_amount, COALESCE(received_amount, 0) + $1)),
        balance_due = GREATEST(total_amount - GREATEST(0, COALESCE(received_amount, 0) + $1), 0),
        payment_status = CASE
          WHEN COALESCE(received_amount, 0) + $1 <= 0 THEN 'unpaid'
          WHEN COALESCE(received_amount, 0) + $1 >= total_amount THEN 'paid'
          ELSE 'partial'
        END,
        status = CASE
          WHEN status = 'cancelled' THEN status
          WHEN COALESCE(received_amount, 0) + $1 >= total_amount THEN 'paid'
          WHEN COALESCE(received_amount, 0) + $1 > 0 THEN 'partial'
          ELSE 'unpaid'
        END,
        updated_at = NOW()
      WHERE id = $2 AND user_id = $3 AND doc_type = $4
    `,
    [delta, invoiceId, userId, invoiceType]
  );
};

const toNumber = (value, fallback = 0) => {
  const num = Number(value);
  return Number.isFinite(num) ? num : fallback;
};

const computeLine = (item, options = {}) => {
  const enableTax = options.enableTax !== false;
  const enableDiscount = options.enableDiscount !== false;
  const quantity = toNumber(item.quantity, 1);
  const rate = toNumber(item.rate, 0);
  const discount = enableDiscount ? toNumber(item.discount, 0) : 0;
  const taxPercent = enableTax ? toNumber(item.tax_percent ?? item.taxPercent, 0) : 0;
  const base = Math.max(quantity * rate - discount, 0);
  const taxAmount = (base * taxPercent) / 100;
  const amount = base + taxAmount;
  return {
    item_id: item.item_id ?? item.itemId ?? null,
    item_name: String(item.item_name || item.itemName || "").trim(),
    item_code: String(item.item_code || item.itemCode || "").trim() || null,
    unit: String(item.unit || "").trim() || null,
    quantity,
    rate,
    discount,
    tax_percent: taxPercent,
    tax_amount: Number(taxAmount.toFixed(2)),
    amount: Number(amount.toFixed(2)),
    reason: String(item.reason || "").trim() || null,
    ordered_qty:
      item.ordered_qty !== undefined || item.orderedQty !== undefined
        ? toNumber(item.ordered_qty ?? item.orderedQty, 0)
        : null,
  };
};

const summarizeItems = (items) => {
  const subtotal = items.reduce((sum, row) => sum + row.quantity * row.rate, 0);
  const discountTotal = items.reduce((sum, row) => sum + row.discount, 0);
  const taxTotal = items.reduce((sum, row) => sum + row.tax_amount, 0);
  const totalAmount = items.reduce((sum, row) => sum + row.amount, 0);
  return {
    subtotal: Number(subtotal.toFixed(2)),
    discountTotal: Number(discountTotal.toFixed(2)),
    taxTotal: Number(taxTotal.toFixed(2)),
    totalAmount: Number(totalAmount.toFixed(2)),
  };
};

const nextDocNo = async (client, userId, docType) => {
  const prefix = DOC_TYPES[docType]?.prefix || "DOC";
  const { rows } = await client.query(
    `
      SELECT doc_no
      FROM sales_documents
      WHERE user_id = $1
        AND doc_type = $2
        AND doc_no ~ $3
    `,
    [userId, docType, `^${prefix}-[0-9]+$`]
  );

  let max = 0;
  for (const row of rows) {
    const parts = String(row.doc_no || "").split("-");
    const n = Number(parts[parts.length - 1]);
    if (Number.isFinite(n) && n > max) max = n;
  }
  return `${prefix}-${String(max + 1).padStart(5, "0")}`;
};

const previewNextDocNo = async ({ userId, docType }) => {
  return nextDocNo(pool, userId, docType);
};

const isDocNoTaken = async ({ userId, docType, docNo, excludeId = null }) => {
  if (!docNo) return false;
  const params = [userId, docType, String(docNo).trim()];
  let sql = `
    SELECT id
    FROM sales_documents
    WHERE user_id = $1 AND doc_type = $2 AND LOWER(TRIM(doc_no)) = LOWER(TRIM($3))
  `;
  if (excludeId) {
    params.push(excludeId);
    sql += ` AND id <> $${params.length}`;
  }
  sql += " LIMIT 1";
  const { rows } = await pool.query(sql, params);
  return rows.length > 0;
};

const findConvertedDocument = async ({
  userId,
  sourceDocId,
  sourceDocType,
  targetDocType,
}) => {
  const { rows } = await pool.query(
    `
      SELECT *
      FROM sales_documents
      WHERE user_id = $1
        AND doc_type = $2
        AND source_doc_id = $3
        AND source_doc_type = $4
      ORDER BY id DESC
      LIMIT 1
    `,
    [userId, targetDocType, sourceDocId, sourceDocType]
  );
  if (!rows[0]) return null;
  const [doc] = await attachItems(rows);
  return doc;
};

const insertItems = async (client, documentId, items) => {
  const query = `
    INSERT INTO sales_document_items (
      document_id, item_id, item_name, item_code, unit,
      quantity, rate, discount, tax_percent, tax_amount, amount, reason, ordered_qty
    ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)
  `;
  for (const item of items) {
    await client.query(query, [
      documentId,
      item.item_id,
      item.item_name,
      item.item_code,
      item.unit,
      item.quantity,
      item.rate,
      item.discount,
      item.tax_percent,
      item.tax_amount,
      item.amount,
      item.reason,
      item.ordered_qty,
    ]);
  }
};

const attachItems = async (docs) => {
  if (!docs.length) return [];
  const ids = docs.map((d) => d.id);
  const { rows } = await pool.query(
    `
      SELECT *
      FROM sales_document_items
      WHERE document_id = ANY($1::int[])
      ORDER BY id ASC
    `,
    [ids]
  );
  const grouped = rows.reduce((acc, row) => {
    if (!acc[row.document_id]) acc[row.document_id] = [];
    acc[row.document_id].push(row);
    return acc;
  }, {});
  return docs.map((doc) => ({ ...doc, items: grouped[doc.id] || [] }));
};

const createSalesDocument = async ({
  userId,
  docType,
  payload,
  items = [],
  options = {},
}) => {
  const requestedDocNo = (payload.doc_no || payload.docNo || "").trim();
  if (requestedDocNo) {
    const taken = await isDocNoTaken({ userId, docType, docNo: requestedDocNo });
    if (taken) {
      const err = new Error("Document number already exists");
      err.statusCode = 409;
      throw err;
    }
  }

  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const normalizedItems = (items || [])
      .map((item) => computeLine(item, options))
      .filter((i) => i.item_name);
    const totals = summarizeItems(normalizedItems);
    const docNo = requestedDocNo || (await nextDocNo(client, userId, docType));

    let receivedAmount = toNumber(payload.received_amount ?? payload.receivedAmount, 0);
    const totalAmount = settledTypeOf(docType)
      ? toNumber(payload.total_amount ?? payload.totalAmount ?? totals.totalAmount, 0)
      : totals.totalAmount || toNumber(payload.total_amount ?? payload.totalAmount, 0);
    if (isInvoiceType(docType)) receivedAmount = Math.min(Math.max(receivedAmount, 0), totalAmount);
    const balanceDue = isInvoiceType(docType)
      ? Number(Math.max(totalAmount - receivedAmount, 0).toFixed(2))
      : toNumber(payload.balance_due ?? payload.balanceDue, 0);

    let paymentStatus = payload.payment_status || payload.paymentStatus || null;
    if (isInvoiceType(docType)) {
      if (receivedAmount <= 0) paymentStatus = "unpaid";
      else if (receivedAmount >= totalAmount) paymentStatus = "paid";
      else paymentStatus = "partial";
    }

    const status =
      (payload.status || "").trim() ||
      (isInvoiceType(docType) ? paymentStatus : DOC_TYPES[docType]?.defaultStatus) ||
      "draft";

    const paymentsJson = serializePayments(payload.payments_json ?? payload.paymentsJson ?? payload.payments);
    const channel = (payload.channel || "sales").trim() || "sales";
    const orderType = (payload.order_type || payload.orderType || "").trim() || null;

    const { rows } = await client.query(
      `
        INSERT INTO sales_documents (
          user_id, doc_type, doc_no, party_id, party_name, doc_date, due_date,
          status, payment_status, payment_mode, bank_account, reference_no,
          source_doc_id, source_doc_type, linked_invoice_id, notes, terms,
          delivery_address, transporter, vehicle_no,
          subtotal, discount_total, tax_total, total_amount, received_amount, balance_due,
          channel, order_type, payments_json
        ) VALUES (
          $1,$2,$3,$4,$5,$6,$7,
          $8,$9,$10,$11,$12,
          $13,$14,$15,$16,$17,
          $18,$19,$20,
          $21,$22,$23,$24,$25,$26,
          $27,$28,$29
        )
        RETURNING *
      `,
      [
        userId,
        docType,
        docNo,
        payload.party_id ?? payload.partyId ?? null,
        (payload.party_name || payload.partyName || "").trim() || null,
        payload.doc_date || payload.docDate || null,
        payload.due_date || payload.dueDate || null,
        status,
        paymentStatus,
        (payload.payment_mode || payload.paymentMode || "").trim() || null,
        (payload.bank_account || payload.bankAccount || "").trim() || null,
        (payload.reference_no || payload.referenceNo || "").trim() || null,
        payload.source_doc_id ?? payload.sourceDocId ?? null,
        payload.source_doc_type || payload.sourceDocType || null,
        payload.linked_invoice_id ?? payload.linkedInvoiceId ?? null,
        (payload.notes || "").trim() || null,
        (payload.terms || "").trim() || null,
        (payload.delivery_address || payload.deliveryAddress || "").trim() || null,
        (payload.transporter || "").trim() || null,
        (payload.vehicle_no || payload.vehicleNo || "").trim() || null,
        totals.subtotal,
        totals.discountTotal,
        totals.taxTotal,
        totalAmount,
        receivedAmount,
        balanceDue,
        channel,
        orderType,
        paymentsJson,
      ]
    );

    const document = rows[0];
    if (normalizedItems.length) {
      await insertItems(client, document.id, normalizedItems);
    }

    // Payment In / Payment Out → reduce the linked invoice / bill balance
    const linkedInvoiceId = payload.linked_invoice_id ?? payload.linkedInvoiceId;
    if (settledTypeOf(docType) && linkedInvoiceId && totalAmount > 0) {
      await applyPaymentToInvoice(client, {
        userId,
        invoiceType: settledTypeOf(docType),
        invoiceId: linkedInvoiceId,
        delta: totalAmount,
      });
    }

    // Returns and purchase bills move stock for catalogue items
    if (stockEffectOf(docType)) {
      await adjustStock(client, userId, normalizedItems, stockEffectOf(docType));
    }

    // POS / explicit stock deduction on finalized invoices
    if (
      docType === "sales_invoice" &&
      options.deductStock === true &&
      status !== "held" &&
      normalizedItems.length
    ) {
      await adjustStock(client, userId, normalizedItems, -1);
    }

    await client.query("COMMIT");
    const [withItems] = await attachItems([document]);
    return withItems;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
};

const findSalesDocuments = async ({ userId, docType, status, search }) => {
  const params = [userId, docType];
  let where = `user_id = $1 AND doc_type = $2`;

  if (status) {
    params.push(status);
    where += ` AND status = $${params.length}`;
  }
  if (search) {
    params.push(`%${search}%`);
    where += ` AND (doc_no ILIKE $${params.length} OR party_name ILIKE $${params.length} OR notes ILIKE $${params.length})`;
  }

  const { rows } = await pool.query(
    `
      SELECT *
      FROM sales_documents
      WHERE ${where}
      ORDER BY id DESC
    `,
    params
  );
  return attachItems(rows);
};

const findSalesDocumentById = async ({ userId, docType, id }) => {
  const { rows } = await pool.query(
    `
      SELECT *
      FROM sales_documents
      WHERE id = $1 AND user_id = $2 AND doc_type = $3
      LIMIT 1
    `,
    [id, userId, docType]
  );
  if (!rows[0]) return null;
  const [doc] = await attachItems(rows);
  return doc;
};

const updateSalesDocument = async ({ userId, docType, id, payload, items, options = {} }) => {
  const existing = await findSalesDocumentById({ userId, docType, id });
  if (!existing) return null;

  const nextNo = (payload.doc_no || payload.docNo || existing.doc_no || "").trim();
  if (nextNo) {
    const taken = await isDocNoTaken({ userId, docType, docNo: nextNo, excludeId: id });
    if (taken) {
      const err = new Error("Document number already exists");
      err.statusCode = 409;
      throw err;
    }
  }

  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const normalizedItems = Array.isArray(items)
      ? items.map((item) => computeLine(item, options)).filter((i) => i.item_name)
      : (existing.items || []).map((item) => computeLine(item, options));
    const totals = summarizeItems(normalizedItems);

    let receivedAmount = toNumber(
      payload.received_amount ?? payload.receivedAmount ?? existing.received_amount,
      0
    );
    const totalAmount = settledTypeOf(docType)
      ? toNumber(payload.total_amount ?? payload.totalAmount ?? totals.totalAmount, existing.total_amount)
      : totals.totalAmount;
    if (isInvoiceType(docType)) receivedAmount = Math.min(Math.max(receivedAmount, 0), totalAmount);
    const balanceDue = isInvoiceType(docType)
      ? Number(Math.max(totalAmount - receivedAmount, 0).toFixed(2))
      : toNumber(payload.balance_due ?? payload.balanceDue ?? existing.balance_due, 0);

    let paymentStatus = payload.payment_status || payload.paymentStatus || existing.payment_status;
    if (isInvoiceType(docType)) {
      if (receivedAmount <= 0) paymentStatus = "unpaid";
      else if (receivedAmount >= totalAmount) paymentStatus = "paid";
      else paymentStatus = "partial";
    }

    const requestedStatus = (payload.status || "").trim();
    let status = requestedStatus || (existing.status || "").trim();
    // Completing a held POS/invoice sale → move to payment status
    if (
      docType === "sales_invoice" &&
      String(existing.status || "").toLowerCase() === "held" &&
      requestedStatus.toLowerCase() !== "held"
    ) {
      status = paymentStatus || "unpaid";
    } else if (isInvoiceType(docType) && !requestedStatus) {
      status = paymentStatus || status || "unpaid";
    }

    const wasHeld = String(existing.status || "").toLowerCase() === "held";
    const paymentsJson = Object.prototype.hasOwnProperty.call(payload, "payments") ||
      Object.prototype.hasOwnProperty.call(payload, "payments_json") ||
      Object.prototype.hasOwnProperty.call(payload, "paymentsJson")
      ? serializePayments(payload.payments_json ?? payload.paymentsJson ?? payload.payments)
      : existing.payments_json;
    const channel = (payload.channel || existing.channel || "sales").trim() || "sales";
    const orderType =
      (payload.order_type || payload.orderType || existing.order_type || "").trim() || null;

    const { rows } = await client.query(
      `
        UPDATE sales_documents SET
          doc_no = $1,
          party_id = $2,
          party_name = $3,
          doc_date = $4,
          due_date = $5,
          status = $6,
          payment_status = $7,
          payment_mode = $8,
          bank_account = $9,
          reference_no = $10,
          source_doc_id = $11,
          source_doc_type = $12,
          linked_invoice_id = $13,
          notes = $14,
          terms = $15,
          delivery_address = $16,
          transporter = $17,
          vehicle_no = $18,
          subtotal = $19,
          discount_total = $20,
          tax_total = $21,
          total_amount = $22,
          received_amount = $23,
          balance_due = $24,
          channel = $25,
          order_type = $26,
          payments_json = $27,
          updated_at = NOW()
        WHERE id = $28 AND user_id = $29 AND doc_type = $30
        RETURNING *
      `,
      [
        (payload.doc_no || payload.docNo || existing.doc_no || "").trim(),
        payload.party_id ?? payload.partyId ?? existing.party_id,
        (payload.party_name || payload.partyName || existing.party_name || "").trim() || null,
        payload.doc_date || payload.docDate || existing.doc_date,
        payload.due_date || payload.dueDate || existing.due_date,
        status,
        paymentStatus,
        (payload.payment_mode || payload.paymentMode || existing.payment_mode || "").trim() || null,
        (payload.bank_account || payload.bankAccount || existing.bank_account || "").trim() || null,
        (payload.reference_no || payload.referenceNo || existing.reference_no || "").trim() || null,
        payload.source_doc_id ?? payload.sourceDocId ?? existing.source_doc_id,
        payload.source_doc_type || payload.sourceDocType || existing.source_doc_type,
        payload.linked_invoice_id ?? payload.linkedInvoiceId ?? existing.linked_invoice_id,
        (payload.notes ?? existing.notes ?? "") || null,
        (payload.terms ?? existing.terms ?? "") || null,
        (payload.delivery_address || payload.deliveryAddress || existing.delivery_address || "") || null,
        (payload.transporter || existing.transporter || "") || null,
        (payload.vehicle_no || payload.vehicleNo || existing.vehicle_no || "") || null,
        totals.subtotal,
        totals.discountTotal,
        totals.taxTotal,
        totalAmount,
        receivedAmount,
        balanceDue,
        channel,
        orderType,
        paymentsJson,
        id,
        userId,
        docType,
      ]
    );

    if (Array.isArray(items)) {
      await client.query(`DELETE FROM sales_document_items WHERE document_id = $1`, [id]);
      if (normalizedItems.length) await insertItems(client, id, normalizedItems);

      // Reverse the old stock movement, then apply the new one.
      const effect = stockEffectOf(docType);
      if (effect) {
        await adjustStock(client, userId, existing.items || [], -effect);
        await adjustStock(client, userId, normalizedItems, effect);
      }
    }

    // Payment edits: take the old amount off the old invoice, apply the new amount.
    const settledType = settledTypeOf(docType);
    if (settledType) {
      const nextLinkedId =
        payload.linked_invoice_id ?? payload.linkedInvoiceId ?? existing.linked_invoice_id;
      await applyPaymentToInvoice(client, {
        userId,
        invoiceType: settledType,
        invoiceId: existing.linked_invoice_id,
        delta: -toNumber(existing.total_amount, 0),
      });
      await applyPaymentToInvoice(client, {
        userId,
        invoiceType: settledType,
        invoiceId: nextLinkedId,
        delta: totalAmount,
      });
    }

    if (
      options.deductStock === true &&
      docType === "sales_invoice" &&
      status !== "held" &&
      wasHeld &&
      normalizedItems.length
    ) {
      await adjustStock(client, userId, normalizedItems, -1);
    }

    await client.query("COMMIT");
    const [withItems] = await attachItems(rows);
    return withItems;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
};

const deleteSalesDocument = async ({ userId, docType, id }) => {
  const existing = await findSalesDocumentById({ userId, docType, id });
  if (!existing) return false;

  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const snapshot = await client.query(
      `
        SELECT to_jsonb(d) AS document,
               COALESCE((SELECT jsonb_agg(to_jsonb(i) ORDER BY i.id) FROM sales_document_items i WHERE i.document_id = d.id), '[]'::jsonb) AS items
        FROM sales_documents d
        WHERE d.id = $1 AND d.user_id = $2
      `,
      [id, userId]
    );
    const { rowCount } = await client.query(
      `
        DELETE FROM sales_documents
        WHERE id = $1 AND user_id = $2 AND doc_type = $3
      `,
      [id, userId, docType]
    );

    // Undo side effects: stock movement and payments applied to an invoice / bill.
    const effect = stockEffectOf(docType);
    if (effect) await adjustStock(client, userId, existing.items || [], -effect);
    if (settledTypeOf(docType)) {
      await applyPaymentToInvoice(client, {
        userId,
        invoiceType: settledTypeOf(docType),
        invoiceId: existing.linked_invoice_id,
        delta: -toNumber(existing.total_amount, 0),
      });
    }

    // Keep a restorable copy (document + line items) in the recycle bin.
    const documentRow = snapshot.rows[0]?.document;
    const deletedItems = snapshot.rows[0]?.items || [];
    await addToBin(client, {
      userId,
      entityType: "sales_document",
      entityId: existing.id,
      kind: DOC_LABELS[docType] || docType,
      label: `${existing.doc_no || `#${existing.id}`}${existing.party_name ? ` · ${existing.party_name}` : ""}`,
      amount: existing.total_amount,
      entryDate: existing.doc_date,
      snapshot: { document: documentRow, items: deletedItems },
    });

    await client.query("COMMIT");
    return rowCount > 0;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
};

/**
 * Restores a document deleted to the recycle bin (same id), then re-applies the stock and
 * payment effects that deleting it reversed. Runs on the caller's transaction.
 */
const restoreSalesDocument = async (client, userId, snapshot) => {
  const { document, items = [] } = snapshot || {};
  if (!document?.id) throw new Error("Invalid document snapshot");
  const exists = await client.query(`SELECT 1 FROM sales_documents WHERE id = $1`, [document.id]);
  if (exists.rowCount) {
    const error = new Error("This document already exists and cannot be restored again.");
    error.statusCode = 409;
    throw error;
  }
  await client.query(
    `INSERT INTO sales_documents SELECT * FROM jsonb_populate_record(NULL::sales_documents, $1::jsonb)`,
    [JSON.stringify(document)]
  );
  if (items.length) {
    await client.query(
      `INSERT INTO sales_document_items SELECT * FROM jsonb_populate_recordset(NULL::sales_document_items, $1::jsonb)`,
      [JSON.stringify(items)]
    );
  }
  const effect = stockEffectOf(document.doc_type);
  if (effect) await adjustStock(client, userId, items, effect);
  if (settledTypeOf(document.doc_type)) {
    await applyPaymentToInvoice(client, {
      userId,
      invoiceType: settledTypeOf(document.doc_type),
      invoiceId: document.linked_invoice_id,
      delta: toNumber(document.total_amount, 0),
    });
  }
  return document;
};

const convertSalesDocument = async ({
  userId,
  sourceDocType,
  sourceId,
  targetDocType,
  overrides = {},
}) => {
  const source = await findSalesDocumentById({
    userId,
    docType: sourceDocType,
    id: sourceId,
  });
  if (!source) return null;

  const existing = await findConvertedDocument({
    userId,
    sourceDocId: source.id,
    sourceDocType: source.doc_type,
    targetDocType,
  });
  if (existing) {
    return { document: existing, alreadyExists: true };
  }

  const items = (source.items || []).map((item) => ({
    item_id: item.item_id,
    item_name: item.item_name,
    item_code: item.item_code,
    unit: item.unit,
    quantity: item.quantity,
    rate: item.rate,
    discount: item.discount,
    tax_percent: item.tax_percent,
    reason: item.reason,
    ordered_qty: targetDocType === "delivery_note" ? item.quantity : item.ordered_qty,
  }));

  const document = await createSalesDocument({
    userId,
    docType: targetDocType,
    payload: {
      party_id: source.party_id,
      party_name: source.party_name,
      doc_date: overrides.doc_date || new Date().toLocaleDateString("en-CA"),
      due_date: overrides.due_date || source.due_date,
      notes: overrides.notes || source.notes,
      terms: overrides.terms || source.terms,
      delivery_address: overrides.delivery_address || source.delivery_address,
      transporter: overrides.transporter || source.transporter,
      vehicle_no: overrides.vehicle_no || source.vehicle_no,
      source_doc_id: source.id,
      source_doc_type: source.doc_type,
      linked_invoice_id: overrides.linked_invoice_id,
      status: overrides.status,
    },
    items,
    options: overrides.options || {},
  });

  return { document, alreadyExists: false };
};

module.exports = {
  DOC_TYPES,
  isInvoiceType,
  settledTypeOf,
  createSalesTables,
  createSalesDocument,
  findSalesDocuments,
  findSalesDocumentById,
  updateSalesDocument,
  deleteSalesDocument,
  restoreSalesDocument,
  convertSalesDocument,
  previewNextDocNo,
  isDocNoTaken,
  findConvertedDocument,
};
