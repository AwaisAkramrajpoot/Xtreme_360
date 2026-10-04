const {
  createExpenseCategory,
  findExpenseCategoriesByUserId,
  deleteExpenseCategoryByIdAndUserId,
  createExpense,
  nextExpenseNo,
  findExpensesByUserId,
  updateExpenseByIdAndUserId,
  deleteExpenseByIdAndUserId,
} = require("../models/expenseModel");
const { sendSuccess, sendError } = require("../utils/response");
const { pool } = require("../config/db");
const { assertPeriodOpen } = require("../models/financialYearModel");
const { deleteToBin } = require("../models/recycleBinModel");

const findExpenseDate = async (userId, id) =>
  (await pool.query(`SELECT date, created_at FROM expenses WHERE id = $1 AND user_id = $2`, [id, userId])).rows[0] || null;

// Same payment modes as Other Income; anything but Cash is paid from a bank account.
const PAYMENT_MODES = ["Cash", "Bank", "Cheque", "Online"];

/** Reads payment_mode / bank_account from the body; returns null when the body has neither. */
const readPayment = (body) => {
  if (body.payment_mode === undefined && body.bank_account === undefined) return null;
  const raw = String(body.payment_mode || "Cash").trim().toLowerCase();
  const mode = PAYMENT_MODES.find((m) => m.toLowerCase() === raw);
  if (!mode) {
    const error = new Error(`payment_mode must be one of ${PAYMENT_MODES.join(", ")}`);
    error.statusCode = 400;
    throw error;
  }
  return { paymentMode: mode, bankAccount: mode === "Cash" ? "" : String(body.bank_account || "").trim() };
};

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
    await assertPeriodOpen(userId, (req.body.date || "").trim() || new Date());
    const payment = readPayment(req.body) || { paymentMode: "Cash", bankAccount: "" };
    const expense = await createExpense({
      ...payment,
      userId,
      expenseNo: (req.body.expense_no || "").trim(),
      date: (req.body.date || "").trim(),
      category: (req.body.category || "").trim(),
      totalAmount: req.body.total_amount,
      notes: (req.body.notes || "").trim(),
    });
    return sendSuccess(res, { statusCode: 201, message: "Expense added", data: expense || {} });
  } catch (error) {
    return sendError(res, { statusCode: error.statusCode || 500, message: error.message || "Failed to add expense" });
  }
};

const getNextExpenseNo = async (req, res) => {
  try {
    const userId = String(req.user?.id || "");
    return sendSuccess(res, { message: "Next expense number", data: { expense_no: await nextExpenseNo(userId) } });
  } catch (error) {
    return sendError(res, { statusCode: 500, message: error.message || "Failed to get next expense number" });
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
    const current = await findExpenseDate(userId, id);
    if (!current) return sendError(res, { statusCode: 404, message: "Expense not found" });
    await assertPeriodOpen(userId, current.date || current.created_at, (req.body.date || "").trim());
    const payment = readPayment(req.body);

    const expense = await updateExpenseByIdAndUserId({
      ...(payment || {}),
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
    return sendError(res, { statusCode: error.statusCode || 500, message: error.message || "Failed to update expense" });
  }
};

const deleteExpense = async (req, res) => {
  try {
    const userId = String(req.user?.id || "");
    const id = Number(req.params.expenseId || 0);
    if (!id) return sendError(res, { statusCode: 400, message: "Invalid expense id" });

    const current = await findExpenseDate(userId, id);
    if (!current) return sendError(res, { statusCode: 404, message: "Expense not found" });
    await assertPeriodOpen(userId, current.date || current.created_at);

    const deleted = await deleteToBin({ userId, entityType: "expense", id });
    if (!deleted) return sendError(res, { statusCode: 404, message: "Expense not found" });

    return sendSuccess(res, { message: "Expense deleted", data: {} });
  } catch (error) {
    return sendError(res, { statusCode: error.statusCode || 500, message: error.message || "Failed to delete expense" });
  }
};

module.exports = {
  addExpenseCategory,
  getExpenseCategories,
  deleteExpenseCategory,
  addExpense,
  getExpenses,
  getNextExpenseNo,
  updateExpense,
  deleteExpense,
};
