const crypto = require("crypto");
const { createItem, findItemsByUserId } = require("../models/itemCatalogModel");
const { findUnitConversionsByUserId } = require("../models/unitModel");
const { sendSuccess, sendError } = require("../utils/response");

const toAbsoluteImageUrl = (req, imagePath) => {
  if (!imagePath) return null;
  if (imagePath.startsWith("http://") || imagePath.startsWith("https://")) return imagePath;
  const baseUrl = process.env.FILE_BASE_URL || `${req.protocol}://${req.get("host")}`;
  return `${baseUrl}${imagePath}`;
};

const mapItemResponse = (req, item) => ({
  ...item,
  item_image: toAbsoluteImageUrl(req, item.item_image),
});

const toNumberOrZero = (value) => {
  const num = Number(value);
  return Number.isFinite(num) ? num : 0;
};

const generateItemCode = () => {
  let code = "";
  for (let i = 0; i < 16; i += 1) {
    code += String(crypto.randomInt(0, 10));
  }
  return code;
};

const buildConversionGraph = (conversions) => {
  const graph = new Map();
  const addEdge = (from, to, multiplier) => {
    const key = from.toLowerCase();
    if (!graph.has(key)) graph.set(key, []);
    graph.get(key).push({ unit: to, multiplier });
  };

  for (const row of conversions) {
    const base = String(row.base_unit || "").trim();
    const secondary = String(row.secondary_unit || "").trim();
    const baseQty = toNumberOrZero(row.base_unit_qty);
    const secondaryQty = toNumberOrZero(row.secondary_unit_qty);
    if (!base || !secondary || baseQty <= 0 || secondaryQty <= 0) continue;
    addEdge(base, secondary, secondaryQty / baseQty);
    addEdge(secondary, base, baseQty / secondaryQty);
  }

  return graph;
};

const findUnitMultiplier = ({ graph, fromUnit, toUnit }) => {
  const fromKey = fromUnit.toLowerCase();
  const targetKey = toUnit.toLowerCase();
  if (fromKey === targetKey) {
    return { multiplier: 1, steps: [] };
  }

  const queue = [{ unit: fromUnit, multiplier: 1, steps: [] }];
  const visited = new Set([fromKey]);

  while (queue.length > 0) {
    const current = queue.shift();
    const currentKey = current.unit.toLowerCase();
    const neighbors = graph.get(currentKey) || [];

    for (const next of neighbors) {
      const nextKey = String(next.unit).toLowerCase();
      if (visited.has(nextKey)) continue;

      const nextState = {
        unit: next.unit,
        multiplier: current.multiplier * next.multiplier,
        steps: [
          ...current.steps,
          {
            from: current.unit,
            to: next.unit,
            unit_multiplier: next.multiplier,
          },
        ],
      };
      if (nextKey === targetKey) return nextState;
      visited.add(nextKey);
      queue.push(nextState);
    }
  }

  return null;
};

const addItem = async (req, res) => {
  try {
    const userId = String(req.user?.id || "");
    const itemName = (req.body.item_name || "").trim();
    const itemType = (req.body.item_type || "product").trim().toLowerCase();
    if (!itemName) {
      return sendError(res, { statusCode: 400, message: "item_name is required" });
    }

    const imagePath = req.file ? `/uploads/items/${req.file.filename}` : null;

    let extraJson = {};
    if (req.body.extra_json) {
      try {
        extraJson =
          typeof req.body.extra_json === "string"
            ? JSON.parse(req.body.extra_json)
            : req.body.extra_json;
      } catch {
        extraJson = {};
      }
    }
    // Also accept flat extra fields from multipart form
    const extraKeys = [
      "brand",
      "serial_number",
      "model_number",
      "warranty",
      "manufacturing_date",
      "expiry_date",
      "batch",
      "weight",
      "color",
      "size",
    ];
    for (const key of extraKeys) {
      if (req.body[key] !== undefined && String(req.body[key]).trim() !== "") {
        extraJson[key] = String(req.body[key]).trim();
      }
    }

    const item = await createItem({
      userId,
      itemType,
      itemName,
      itemCode: (req.body.item_code || "").trim() || generateItemCode(),
      itemUnit: (req.body.item_unit || "").trim(),
      itemCategory: (req.body.item_category || "").trim(),
      description: (req.body.description || "").trim(),
      itemImage: imagePath,
      salePrice: toNumberOrZero(req.body.sale_price),
      purchasePrice: toNumberOrZero(req.body.purchase_price),
      wholesalePrice: toNumberOrZero(req.body.wholesale_price),
      openingStock: toNumberOrZero(req.body.opening_stock),
      asOfDate: (req.body.as_of_date || "").trim(),
      atPrice: toNumberOrZero(req.body.at_price),
      minStockQty: toNumberOrZero(req.body.min_stock_qty),
      itemLocation: (req.body.item_location || "").trim(),
      taxPercent: toNumberOrZero(req.body.tax_percent),
      discountRs: toNumberOrZero(req.body.discount_rs),
      discountPercent: toNumberOrZero(req.body.discount_percent),
      extraJson,
    });

    return sendSuccess(res, {
      statusCode: 201,
      message: "Item added successfully",
      data: mapItemResponse(req, item || {}),
    });
  } catch (error) {
    return sendError(res, { statusCode: 500, message: error.message || "Failed to add item" });
  }
};

const getItems = async (req, res) => {
  try {
    const userId = String(req.user?.id || "");
    const itemType = (req.query.type || "").toString().trim().toLowerCase() || null;
    const items = await findItemsByUserId({ userId, itemType });
    return sendSuccess(res, {
      message: "Items fetched successfully",
      data: items.map((item) => mapItemResponse(req, item)),
    });
  } catch (error) {
    return sendError(res, { statusCode: 500, message: error.message || "Failed to fetch items" });
  }
};

const convertItemPricing = async (req, res) => {
  try {
    const userId = String(req.user?.id || "");
    const fromUnit = (req.body.from_unit || "").trim();
    const toUnit = (req.body.to_unit || "").trim();

    if (!fromUnit || !toUnit) {
      return sendError(res, { statusCode: 400, message: "from_unit and to_unit are required" });
    }

    const conversions = await findUnitConversionsByUserId(userId);
    const graph = buildConversionGraph(conversions);
    const found = findUnitMultiplier({ graph, fromUnit, toUnit });
    if (!found || found.multiplier <= 0) {
      return sendError(res, {
        statusCode: 404,
        message: "No conversion path found between from_unit and to_unit",
      });
    }

    const salePrice = toNumberOrZero(req.body.sale_price);
    const purchasePrice = toNumberOrZero(req.body.purchase_price);
    const wholesalePrice = toNumberOrZero(req.body.wholesale_price);
    const genericRate = toNumberOrZero(req.body.rate);

    const convert = (value) => (value > 0 ? Number((value / found.multiplier).toFixed(6)) : 0);

    return sendSuccess(res, {
      message: "Item pricing converted successfully",
      data: {
        from_unit: fromUnit,
        to_unit: toUnit,
        unit_multiplier: Number(found.multiplier.toFixed(6)),
        steps: found.steps,
        input: {
          rate: genericRate || 0,
          sale_price: salePrice || 0,
          purchase_price: purchasePrice || 0,
          wholesale_price: wholesalePrice || 0,
        },
        converted: {
          rate: convert(genericRate),
          sale_price: convert(salePrice),
          purchase_price: convert(purchasePrice),
          wholesale_price: convert(wholesalePrice),
        },
      },
    });
  } catch (error) {
    return sendError(res, { statusCode: 500, message: error.message || "Failed to convert pricing" });
  }
};

module.exports = {
  addItem,
  getItems,
  convertItemPricing,
};
