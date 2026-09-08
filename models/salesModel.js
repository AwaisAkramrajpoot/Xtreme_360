const { pool } = require("../config/db");

const DOC_TYPES = {
  quotation: { prefix: "QT", defaultStatus: "draft" },
  sale_order: { prefix: "SO", defaultStatus: "open" },
  sales_invoice: { prefix: "INV", defaultStatus: "unpaid" },
  payment_in: { prefix: "RCV", defaultStatus: "received" },
  sales_return: { prefix: "CN", defaultStatus: "draft" },
  delivery_note: { prefix: "DN", defaultStatus: "pending" },
};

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

    const receivedAmount = toNumber(payload.received_amount ?? payload.receivedAmount, 0);
    const totalAmount =
      docType === "payment_in"
        ? toNumber(payload.total_amount ?? payload.totalAmount ?? totals.totalAmount, 0)
        : totals.totalAmount || toNumber(payload.total_amount ?? payload.totalAmount, 0);
    const balanceDue =
      docType === "sales_invoice"
        ? Number(Math.max(totalAmount - receivedAmount, 0).toFixed(2))
        : toNumber(payload.balance_due ?? payload.balanceDue, 0);

    let paymentStatus = payload.payment_status || payload.paymentStatus || null;
    if (docType === "sales_invoice") {
      if (receivedAmount <= 0) paymentStatus = "unpaid";
      else if (receivedAmount >= totalAmount) paymentStatus = "paid";
      else paymentStatus = "partial";
    }

    const status =
      (payload.status || "").trim() ||
      (docType === "sales_invoice" ? paymentStatus : DOC_TYPES[docType]?.defaultStatus) ||
      "draft";

    const { rows } = await client.query(
      `
        INSERT INTO sales_documents (
          user_id, doc_type, doc_no, party_id, party_name, doc_date, due_date,
          status, payment_status, payment_mode, bank_account, reference_no,
          source_doc_id, source_doc_type, linked_invoice_id, notes, terms,
          delivery_address, transporter, vehicle_no,
          subtotal, discount_total, tax_total, total_amount, received_amount, balance_due
        ) VALUES (
          $1,$2,$3,$4,$5,$6,$7,
          $8,$9,$10,$11,$12,
          $13,$14,$15,$16,$17,
          $18,$19,$20,
          $21,$22,$23,$24,$25,$26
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
      ]
    );

    const document = rows[0];
    if (normalizedItems.length) {
      await insertItems(client, document.id, normalizedItems);
    }

    // Payment In → update linked invoice balances
    const linkedInvoiceId = payload.linked_invoice_id ?? payload.linkedInvoiceId;
    if (docType === "payment_in" && linkedInvoiceId && totalAmount > 0) {
      await client.query(
        `
          UPDATE sales_documents
          SET
            received_amount = LEAST(total_amount, COALESCE(received_amount, 0) + $1),
            balance_due = GREATEST(total_amount - (COALESCE(received_amount, 0) + $1), 0),
            payment_status = CASE
              WHEN COALESCE(received_amount, 0) + $1 <= 0 THEN 'unpaid'
              WHEN COALESCE(received_amount, 0) + $1 >= total_amount THEN 'paid'
              ELSE 'partial'
            END,
            status = CASE
              WHEN COALESCE(received_amount, 0) + $1 >= total_amount THEN 'paid'
              WHEN COALESCE(received_amount, 0) + $1 > 0 THEN 'partial'
              ELSE status
            END,
            updated_at = NOW()
          WHERE id = $2 AND user_id = $3 AND doc_type = 'sales_invoice'
        `,
        [totalAmount, linkedInvoiceId, userId]
      );
    }

    // Sales return → add stock back when item_id present
    if (docType === "sales_return") {
      for (const item of normalizedItems) {
        if (!item.item_id) continue;
        await client.query(
          `
            UPDATE item_catalog
            SET opening_stock = COALESCE(opening_stock, 0) + $1,
                updated_at = NOW()
            WHERE id = $2 AND user_id = $3
          `,
          [item.quantity, item.item_id, userId]
        );
      }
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

    const receivedAmount = toNumber(
      payload.received_amount ?? payload.receivedAmount ?? existing.received_amount,
      0
    );
    const totalAmount =
      docType === "payment_in"
        ? toNumber(payload.total_amount ?? payload.totalAmount ?? totals.totalAmount, existing.total_amount)
        : totals.totalAmount;
    const balanceDue =
      docType === "sales_invoice"
        ? Number(Math.max(totalAmount - receivedAmount, 0).toFixed(2))
        : toNumber(payload.balance_due ?? payload.balanceDue ?? existing.balance_due, 0);

    let paymentStatus = payload.payment_status || payload.paymentStatus || existing.payment_status;
    if (docType === "sales_invoice") {
      if (receivedAmount <= 0) paymentStatus = "unpaid";
      else if (receivedAmount >= totalAmount) paymentStatus = "paid";
      else paymentStatus = "partial";
    }

    const status = (payload.status || existing.status || "").trim();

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
          updated_at = NOW()
        WHERE id = $25 AND user_id = $26 AND doc_type = $27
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
        id,
        userId,
        docType,
      ]
    );

    if (Array.isArray(items)) {
      await client.query(`DELETE FROM sales_document_items WHERE document_id = $1`, [id]);
      if (normalizedItems.length) await insertItems(client, id, normalizedItems);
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
  const { rowCount } = await pool.query(
    `
      DELETE FROM sales_documents
      WHERE id = $1 AND user_id = $2 AND doc_type = $3
    `,
    [id, userId, docType]
  );
  return rowCount > 0;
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
      doc_date: overrides.doc_date || new Date().toISOString().slice(0, 10),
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
  createSalesTables,
  createSalesDocument,
  findSalesDocuments,
  findSalesDocumentById,
  updateSalesDocument,
  deleteSalesDocument,
  convertSalesDocument,
  previewNextDocNo,
  isDocNoTaken,
  findConvertedDocument,
};
