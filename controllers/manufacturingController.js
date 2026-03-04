const {
  createManufacturing,
  findManufacturingByUserId,
  findRawItemsByManufacturingIds,
} = require("../models/manufacturingModel");
const { sendSuccess, sendError } = require("../utils/response");

const toNumberOrZero = (value) => {
  const num = Number(value);
  return Number.isFinite(num) ? num : 0;
};

const addManufacturing = async (req, res) => {
  try {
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
    return sendError(res, { statusCode: 500, message: error.message || "Failed to save manufacturing" });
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
