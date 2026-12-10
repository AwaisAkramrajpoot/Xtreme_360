const crypto = require("crypto");
const {
  createManufacturing,
  produceManufacturing,
  findManufacturingByUserId,
  findRawItemsByManufacturingIds,
} = require("../models/manufacturingModel");
const { assertPeriodOpen } = require("../models/financialYearModel");
const { sendSuccess, sendError } = require("../utils/response");

// Same 16-digit code format the item catalogue generates for new items.
const generateItemCode = () => {
  let code = "";
  for (let i = 0; i < 16; i += 1) code += String(crypto.randomInt(0, 10));
  return code;
};

const toNumberOrZero = (value) => {
  const num = Number(value);
  return Number.isFinite(num) ? num : 0;
};

const toNumberOrNull = (value) => {
  if (value === undefined || value === null || String(value).trim() === "") return null;
  const num = Number(value);
  return Number.isFinite(num) ? num : null;
};

const parseRawItems = (value) => {
  if (Array.isArray(value)) return value;
  if (typeof value === "string" && value.trim()) {
    try {
      const parsed = JSON.parse(value);
      return Array.isArray(parsed) ? parsed : [];
    } catch (_) {
      return [];
    }
  }
  return [];
};

/** True when the request describes a production run (materials linked to catalogue items). */
const isProductionRequest = (body, rawItems) =>
  Boolean(body.finished_item_id) ||
  body.produce === true ||
  body.produce === "true" ||
  rawItems.some((item) => Number(item.item_id || item.itemId) > 0);

const addProduction = async (req, res, rawItemsInput) => {
  const userId = String(req.user?.id || "");
  const body = req.body || {};

  const quantity = toNumberOrZero(body.quantity);
  if (quantity <= 0) {
    return sendError(res, { statusCode: 400, message: "Quantity to manufacture must be greater than 0" });
  }

  const rawItems = rawItemsInput
    .map((item) => ({
      item_id: Number(item.item_id || item.itemId || 0),
      quantity: toNumberOrZero(item.quantity),
    }))
    .filter((item) => item.item_id > 0);
  if (!rawItems.length) {
    return sendError(res, { statusCode: 400, message: "Add at least one material item" });
  }
  if (rawItems.some((item) => item.quantity <= 0)) {
    return sendError(res, { statusCode: 400, message: "Every material needs a quantity greater than 0" });
  }

  const finishedItemId = Number(body.finished_item_id || 0) || null;
  const newName = (body.name || "").toString().trim();
  if (!finishedItemId && !newName) {
    return sendError(res, { statusCode: 400, message: "Choose the finished item or enter a name for a new one" });
  }

  const requestKey = (body.request_key || "").toString().trim().slice(0, 64) || null;
  const mfgDate = (body.mfg_date || "").toString().trim() || new Date().toLocaleDateString("en-CA");
  await assertPeriodOpen(userId, mfgDate);

  const result = await produceManufacturing({
    userId,
    requestKey,
    mfgDate,
    quantity,
    finishedItemId,
    newItem: finishedItemId
      ? null
      : {
          name: newName,
          code: (body.item_code || "").toString().trim() || generateItemCode(),
          unit: (body.item_unit || "").toString().trim(),
          category: (body.item_category || "").toString().trim(),
        },
    wholesalePrice: toNumberOrNull(body.wholesale_price),
    salePrice: toNumberOrNull(body.sale_price),
    updateItemCost: body.update_item_cost === undefined ? true : body.update_item_cost === true || body.update_item_cost === "true",
    description: (body.description || "").toString().trim(),
    rawItems,
  });

  return sendSuccess(res, {
    statusCode: result.alreadyExists ? 200 : 201,
    message: result.alreadyExists ? "This manufacturing entry was already saved" : "Manufacturing saved and stock updated",
    data: { ...result.manufacturing, already_exists: result.alreadyExists },
  });
};

const addManufacturing = async (req, res) => {
  try {
    const rawItemsInput = parseRawItems(req.body.raw_items);
    if (isProductionRequest(req.body || {}, rawItemsInput)) {
      return await addProduction(req, res, rawItemsInput);
    }

    const userId = String(req.user?.id || "");
    const name = (req.body.name || "").trim();
    if (!name) {
      return sendError(res, { statusCode: 400, message: "name is required" });
    }

    let rawItems = [];
    if (typeof req.body.raw_items === "string" && req.body.raw_items.trim()) {
      try {
        const parsed = JSON.parse(req.body.raw_items);
        if (Array.isArray(parsed)) {
          rawItems = parsed.map((item) => ({
            item_name: (item.item_name || item.itemName || "").toString().trim(),
            item_type: (item.item_type || item.itemType || "item").toString().trim().toLowerCase(),
            quantity: toNumberOrZero(item.quantity || 1),
            unit: (item.unit || "").toString().trim(),
            rate: toNumberOrZero(item.rate || 0),
            discount: toNumberOrZero(item.discount || 0),
            amount: toNumberOrZero(item.amount || 0),
          })).filter((item) => item.item_name);
        }
      } catch (_) {}
    }

    const manufacturing = await createManufacturing({
      userId,
      name,
      wholesalePrice: toNumberOrZero(req.body.wholesale_price),
      salePrice: toNumberOrZero(req.body.sale_price),
      description: (req.body.description || "").trim(),
      rawItems,
    });

    return sendSuccess(res, {
      statusCode: 201,
      message: "Manufacturing saved successfully",
      data: manufacturing || {},
    });
  } catch (error) {
    return sendError(res, {
      statusCode: error.statusCode || 500,
      message: error.message || "Failed to save manufacturing",
    });
  }
};

const getManufacturing = async (req, res) => {
  try {
    const userId = String(req.user?.id || "");
    const list = await findManufacturingByUserId(userId);
    const ids = list.map((m) => m.id);
    const rawItems = await findRawItemsByManufacturingIds(ids);

    const grouped = rawItems.reduce((acc, row) => {
      if (!acc[row.manufacturing_id]) acc[row.manufacturing_id] = [];
      acc[row.manufacturing_id].push(row);
      return acc;
    }, {});

    const data = list.map((item) => ({
      ...item,
      raw_items: grouped[item.id] || [],
    }));

    return sendSuccess(res, {
      message: "Manufacturing list fetched successfully",
      data,
    });
  } catch (error) {
    return sendError(res, { statusCode: 500, message: error.message || "Failed to fetch manufacturing list" });
  }
};

module.exports = {
  addManufacturing,
  getManufacturing,
};
