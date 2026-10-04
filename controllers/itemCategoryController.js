const {
  createItemCategory,
  findItemCategoryByName,
  findItemCategoriesByUserId,
  deleteItemCategoryByIdAndUserId,
} = require("../models/itemCategoryModel");
const { sendSuccess, sendError } = require("../utils/response");

const addItemCategory = async (req, res) => {
  try {
    const userId = String(req.user?.id || "");
    const name = (req.body.name || "").trim();
    if (!name) {
      return sendError(res, { statusCode: 400, message: "name is required" });
    }

    if (await findItemCategoryByName({ userId, name })) {
      return sendError(res, { statusCode: 409, message: `Category "${name}" already exists` });
    }

    const category = await createItemCategory({ userId, name });
    return sendSuccess(res, {
      statusCode: 201,
      message: "Category added successfully",
      data: category || {},
    });
  } catch (error) {
    return sendError(res, { statusCode: 500, message: error.message || "Failed to add category" });
  }
};

const getItemCategories = async (req, res) => {
  try {
    const userId = String(req.user?.id || "");
    const categories = await findItemCategoriesByUserId(userId);
    return sendSuccess(res, {
      message: "Categories fetched successfully",
      data: categories,
    });
  } catch (error) {
    return sendError(res, { statusCode: 500, message: error.message || "Failed to fetch categories" });
  }
};

const deleteItemCategory = async (req, res) => {
  try {
    const userId = String(req.user?.id || "");
    const id = Number(req.params.categoryId || 0);
    if (!id) {
      return sendError(res, { statusCode: 400, message: "Invalid category id" });
    }

    const deleted = await deleteItemCategoryByIdAndUserId({ id, userId });
    if (!deleted) {
      return sendError(res, { statusCode: 404, message: "Category not found" });
    }

    return sendSuccess(res, {
      message: "Category deleted successfully",
      data: {},
    });
  } catch (error) {
    return sendError(res, { statusCode: 500, message: error.message || "Failed to delete category" });
  }
};

module.exports = {
  addItemCategory,
  getItemCategories,
  deleteItemCategory,
};
