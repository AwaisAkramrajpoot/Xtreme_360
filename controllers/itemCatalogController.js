const { createItem, findItemsByUserId } = require("../models/itemCatalogModel");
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

const addItem = async (req, res) => {
  try {
    const userId = String(req.user?.id || "");
    const itemName = (req.body.item_name || "").trim();
    const itemType = (req.body.item_type || "product").trim().toLowerCase();
    if (!itemName) {
      return sendError(res, { statusCode: 400, message: "item_name is required" });
    }

    const imagePath = req.file ? `/uploads/items/${req.file.filename}` : null;

    const item = await createItem({
      userId,
      itemType,
      itemName,
      itemCode: (req.body.item_code || "").trim(),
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

module.exports = {
  addItem,
  getItems,
};
