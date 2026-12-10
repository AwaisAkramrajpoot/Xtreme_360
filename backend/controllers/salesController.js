const {
  DOC_TYPES,
  settledTypeOf,
  createSalesDocument,
  findSalesDocuments,
  findSalesDocumentById,
  updateSalesDocument,
  deleteSalesDocument,
  convertSalesDocument,
  previewNextDocNo,
} = require("../models/salesModel");
const { findSettingsByUserId } = require("../models/settingsModel");
const { assertPeriodOpen } = require("../models/financialYearModel");
const { sendSuccess, sendError } = require("../utils/response");

const VALID_TYPES = Object.keys(DOC_TYPES);

const getCalcOptions = async (userId) => {
  const settings = await findSettingsByUserId(userId);
  return {
    enableTax: settings?.enable_tax !== false,
    enableDiscount: settings?.enable_discount !== false,
  };
};

const normalizeItems = (raw) => {
  if (Array.isArray(raw)) return raw;
  if (typeof raw === "string" && raw.trim()) {
    try {
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed : [];
    } catch (_) {
      return [];
    }
  }
  return [];
};

const parseBody = (body = {}) => ({
  ...body,
  items: normalizeItems(body.items),
});

const assertDocType = (docType) => VALID_TYPES.includes(docType);

const listDocuments = (docType) => async (req, res) => {
  try {
    if (!assertDocType(docType)) {
      return sendError(res, { statusCode: 400, message: "Invalid document type" });
    }
    const userId = String(req.user?.id || "");
    const data = await findSalesDocuments({
      userId,
      docType,
      status: (req.query.status || "").trim() || undefined,
      search: (req.query.search || "").trim() || undefined,
    });
    return sendSuccess(res, { message: "Documents fetched", data });
  } catch (error) {
    return sendError(res, { statusCode: 500, message: error.message || "Failed to fetch documents" });
  }
};

const getDocument = (docType) => async (req, res) => {
  try {
    const userId = String(req.user?.id || "");
    const id = Number(req.params.id || 0);
    if (!id) return sendError(res, { statusCode: 400, message: "Invalid id" });

    const data = await findSalesDocumentById({ userId, docType, id });
    if (!data) return sendError(res, { statusCode: 404, message: "Document not found" });
    return sendSuccess(res, { message: "Document fetched", data });
  } catch (error) {
    return sendError(res, { statusCode: 500, message: error.message || "Failed to fetch document" });
  }
};

const getNextNumber = (docType) => async (req, res) => {
  try {
    const userId = String(req.user?.id || "");
    const docNo = await previewNextDocNo({ userId, docType });
    return sendSuccess(res, { message: "Next number generated", data: { doc_no: docNo } });
  } catch (error) {
    return sendError(res, { statusCode: 500, message: error.message || "Failed to generate number" });
  }
};

const createDocument = (docType) => async (req, res) => {
  try {
    const userId = String(req.user?.id || "");
    const body = parseBody(req.body);

    if (!(body.party_id || body.partyId || body.party_name || body.partyName)) {
      return sendError(res, { statusCode: 400, message: "Party is required" });
    }

    const isPayment = Boolean(settledTypeOf(docType));
    if (!isPayment && (!body.items || body.items.length === 0)) {
      return sendError(res, { statusCode: 400, message: "At least one item is required" });
    }

    if (isPayment) {
      const amount = Number(body.total_amount ?? body.totalAmount ?? 0);
      if (!amount || amount <= 0) {
        return sendError(res, { statusCode: 400, message: "Amount is required" });
      }
    }

    await assertPeriodOpen(userId, body.doc_date || body.docDate || new Date());

    const data = await createSalesDocument({
      userId,
      docType,
      payload: body,
      items: body.items,
      options: await getCalcOptions(userId),
    });

    return sendSuccess(res, { statusCode: 201, message: "Document saved", data });
  } catch (error) {
    return sendError(res, {
      statusCode: error.statusCode || 500,
      message: error.message || "Failed to save document",
    });
  }
};

const updateDocument = (docType) => async (req, res) => {
  try {
    const userId = String(req.user?.id || "");
    const id = Number(req.params.id || 0);
    if (!id) return sendError(res, { statusCode: 400, message: "Invalid id" });

    const body = parseBody(req.body);
    const current = await findSalesDocumentById({ userId, docType, id });
    if (!current) return sendError(res, { statusCode: 404, message: "Document not found" });
    await assertPeriodOpen(userId, current.doc_date, body.doc_date || body.docDate);

    const data = await updateSalesDocument({
      userId,
      docType,
      id,
      payload: body,
      items: Object.prototype.hasOwnProperty.call(req.body, "items") ? body.items : undefined,
      options: await getCalcOptions(userId),
    });

    if (!data) return sendError(res, { statusCode: 404, message: "Document not found" });
    return sendSuccess(res, { message: "Document updated", data });
  } catch (error) {
    return sendError(res, {
      statusCode: error.statusCode || 500,
      message: error.message || "Failed to update document",
    });
  }
};

const removeDocument = (docType) => async (req, res) => {
  try {
    const userId = String(req.user?.id || "");
    const id = Number(req.params.id || 0);
    if (!id) return sendError(res, { statusCode: 400, message: "Invalid id" });

    const current = await findSalesDocumentById({ userId, docType, id });
    if (!current) return sendError(res, { statusCode: 404, message: "Document not found" });
    await assertPeriodOpen(userId, current.doc_date);

    const deleted = await deleteSalesDocument({ userId, docType, id });
    if (!deleted) return sendError(res, { statusCode: 404, message: "Document not found" });
    return sendSuccess(res, { message: "Document deleted", data: {} });
  } catch (error) {
    return sendError(res, { statusCode: error.statusCode || 500, message: error.message || "Failed to delete document" });
  }
};

const CONVERT_MAP = {
  quotation: { sale_order: "sale_order", sales_invoice: "sales_invoice" },
  sale_order: { delivery_note: "delivery_note", sales_invoice: "sales_invoice" },
  delivery_note: { sales_invoice: "sales_invoice" },
  purchase_order: { purchase_bill: "purchase_bill" },
};

const convertDocument = (sourceDocType) => async (req, res) => {
  try {
    const userId = String(req.user?.id || "");
    const id = Number(req.params.id || 0);
    const target = String(req.body.target_doc_type || req.body.targetDocType || "").trim();
    if (!id) return sendError(res, { statusCode: 400, message: "Invalid id" });
    if (!CONVERT_MAP[sourceDocType]?.[target]) {
      return sendError(res, { statusCode: 400, message: `Cannot convert ${sourceDocType} to ${target}` });
    }

    await assertPeriodOpen(userId, req.body?.doc_date || new Date());
    const calcOptions = await getCalcOptions(userId);
    const result = await convertSalesDocument({
      userId,
      sourceDocType,
      sourceId: id,
      targetDocType: target,
      overrides: { ...(req.body || {}), options: calcOptions },
    });
    if (!result?.document) return sendError(res, { statusCode: 404, message: "Source document not found" });

    return sendSuccess(res, {
      statusCode: result.alreadyExists ? 200 : 201,
      message: result.alreadyExists
        ? `Already converted to ${target}`
        : `Converted to ${target}`,
      data: result.document,
    });
  } catch (error) {
    return sendError(res, { statusCode: error.statusCode || 500, message: error.message || "Failed to convert document" });
  }
};

module.exports = {
  listDocuments,
  getDocument,
  getNextNumber,
  createDocument,
  updateDocument,
  removeDocument,
  convertDocument,
};
