const {
  createExpenseCategory,
  findExpenseCategoriesByUserId,
  deleteExpenseCategoryByIdAndUserId,
  createExpense,
  findExpensesByUserId,
  updateExpenseByIdAndUserId,
  deleteExpenseByIdAndUserId,
} = require("../models/expenseModel");
const { sendSuccess, sendError } = require("../utils/response");

/* ---------- expense categories ---------- */

const addExpenseCategory = async (req, res) => {
  try {
    const userId = String(req.user?.id || "");
    const name = (req.body.name || "").trim();
    if (!name) return sendError(res, { statusCode: 400, message: "name is required" });

    const category = await createExpenseCategory({ userId, name });
    return sendSuccess(res, { statusCode: 201, message: "Category added", data: category || {} });
  } catch (error) {
    return sendError(res, { statusCode: 500, message: error.message || "Failed to add category" });
  }
};

const getExpenseCategories = async (req, res) => {
  try {
    const userId = String(req.user?.id || "");
    const categories = await findExpenseCategoriesByUserId(userId);
    return sendSuccess(res, { message: "Categories fetched", data: categories });
  } catch (error) {
    return sendError(res, { statusCode: 500, message: error.message || "Failed to fetch categories" });
  }
};

const deleteExpenseCategory = async (req, res) => {
  try {
    const userId = String(req.user?.id || "");
    const id = Number(req.params.categoryId || 0);
    if (!id) return sendError(res, { statusCode: 400, message: "Invalid category id" });

    const deleted = await deleteExpenseCategoryByIdAndUserId({ id, userId });
    if (!deleted) return sendError(res, { statusCode: 404, message: "Category not found" });

    return sendSuccess(res, { message: "Category deleted", data: {} });
  } catch (error) {
    return sendError(res, { statusCode: 500, message: error.message || "Failed to delete category" });
  }
};

/* ---------- expenses ---------- */

const addExpense = async (req, res) => {
  try {
    const userId = String(req.user?.id || "");
    const expense = await createExpense({
      userId,
      expenseNo: (req.body.expense_no || "").trim(),
      date: (req.body.date || "").trim(),
      category: (req.body.category || "").trim(),
      totalAmount: req.body.total_amount,
      notes: (req.body.notes || "").trim(),
    });
    return sendSuccess(res, { statusCode: 201, message: "Expense added", data: expense || {} });
  } catch (error) {
    return sendError(res, { statusCode: 500, message: error.message || "Failed to add expense" });
  }
};

const getExpenses = async (req, res) => {
  try {
    const userId = String(req.user?.id || "");
    const expenses = await findExpensesByUserId(userId);
    return sendSuccess(res, { message: "Expenses fetched", data: expenses });
  } catch (error) {
    return sendError(res, { statusCode: 500, message: error.message || "Failed to fetch expenses" });
  }
};

const updateExpense = async (req, res) => {
  try {
    const userId = String(req.user?.id || "");
    const id = Number(req.params.expenseId || 0);
    if (!id) return sendError(res, { statusCode: 400, message: "Invalid expense id" });

    const expense = await updateExpenseByIdAndUserId({
      id,
      userId,
      expenseNo: (req.body.expense_no || "").trim(),
      date: (req.body.date || "").trim(),
      category: (req.body.category || "").trim(),
      totalAmount: req.body.total_amount,
      notes: (req.body.notes || "").trim(),
    });
    if (!expense) return sendError(res, { statusCode: 404, message: "Expense not found" });

    return sendSuccess(res, { message: "Expense updated", data: expense });
  } catch (error) {
    return sendError(res, { statusCode: 500, message: error.message || "Failed to update expense" });
  }
};

const deleteExpense = async (req, res) => {
  try {
    const userId = String(req.user?.id || "");
    const id = Number(req.params.expenseId || 0);
    if (!id) return sendError(res, { statusCode: 400, message: "Invalid expense id" });

    const deleted = await deleteExpenseByIdAndUserId({ id, userId });
    if (!deleted) return sendError(res, { statusCode: 404, message: "Expense not found" });

    return sendSuccess(res, { message: "Expense deleted", data: {} });
  } catch (error) {
    return sendError(res, { statusCode: 500, message: error.message || "Failed to delete expense" });
  }
};

module.exports = {
  addExpenseCategory,
  getExpenseCategories,
  deleteExpenseCategory,
  addExpense,
  getExpenses,
  updateExpense,
  deleteExpense,
};
