const express = require("express");
const authMiddleware = require("../middleware/authMiddleware");
const {
  nextIncomeNo,
  findOtherIncomes,
  createOtherIncome,
  updateOtherIncome,
} = require("../models/otherIncomeModel");
const { sendSuccess, sendError } = require("../utils/response");
const { pool } = require("../config/db");
const { assertPeriodOpen } = require("../models/financialYearModel");
const { deleteToBin } = require("../models/recycleBinModel");

const findIncomeDate = async (userId, id) =>
  (await pool.query(`SELECT income_date FROM other_incomes WHERE id = $1 AND user_id = $2`, [id, userId])).rows[0] || null;

const router = express.Router();
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const PAYMENT_MODES = ["Cash", "Bank", "Cheque", "Online"];

/** Returns [data, error]. */
const readIncome = (body = {}) => {
  const data = {
    incomeDate: String(body.income_date || "").trim(),
    category: String(body.category || "").trim(),
    amount: Number(body.amount),
    paymentMode: String(body.payment_mode || "Cash").trim(),
    bankAccount: String(body.bank_account || "").trim(),
    notes: String(body.notes || "").trim(),
  };
  if (!DATE_RE.test(data.incomeDate)) return [null, "Date must be YYYY-MM-DD"];
  if (!data.category) return [null, "Category is required"];
  if (data.category.length > 120) return [null, "Category is too long"];
  if (!Number.isFinite(data.amount) || data.amount <= 0) return [null, "Amount must be greater than 0"];
  if (!PAYMENT_MODES.includes(data.paymentMode)) return [null, "Invalid payment mode"];
  if (data.paymentMode === "Cash") data.bankAccount = "";
  data.amount = Number(data.amount.toFixed(2));
  return [data, null];
};

const userOf = (req) => String(req.user?.id || "");

router.get("/", authMiddleware, async (req, res) => {
  try {
    return sendSuccess(res, { message: "Other income fetched", data: await findOtherIncomes(userOf(req)) });
  } catch (error) {
    return sendError(res, { statusCode: 500, message: error.message || "Failed to fetch other income" });
  }
});

router.get("/next-number", authMiddleware, async (req, res) => {
  try {
    return sendSuccess(res, { message: "Next number", data: { income_no: await nextIncomeNo(userOf(req)) } });
  } catch (error) {
    return sendError(res, { statusCode: 500, message: error.message || "Failed to generate number" });
  }
});

router.post("/", authMiddleware, async (req, res) => {
  try {
    const [data, invalid] = readIncome(req.body);
    if (invalid) return sendError(res, { statusCode: 400, message: invalid });
    await assertPeriodOpen(userOf(req), data.incomeDate);
    const income = await createOtherIncome({ userId: userOf(req), ...data });
    return sendSuccess(res, { statusCode: 201, message: "Income saved", data: income });
  } catch (error) {
    return sendError(res, { statusCode: error.statusCode || 500, message: error.message || "Failed to save income" });
  }
});

router.patch("/:id", authMiddleware, async (req, res) => {
  try {
    const id = Number(req.params.id || 0);
    if (!id) return sendError(res, { statusCode: 400, message: "Invalid id" });
    const [data, invalid] = readIncome(req.body);
    if (invalid) return sendError(res, { statusCode: 400, message: invalid });
    const current = await findIncomeDate(userOf(req), id);
    if (!current) return sendError(res, { statusCode: 404, message: "Income not found" });
    await assertPeriodOpen(userOf(req), current.income_date, data.incomeDate);
    const income = await updateOtherIncome({ userId: userOf(req), id, ...data });
    if (!income) return sendError(res, { statusCode: 404, message: "Income not found" });
    return sendSuccess(res, { message: "Income updated", data: income });
  } catch (error) {
    return sendError(res, { statusCode: error.statusCode || 500, message: error.message || "Failed to update income" });
  }
});

router.delete("/:id", authMiddleware, async (req, res) => {
  try {
    const id = Number(req.params.id || 0);
    if (!id) return sendError(res, { statusCode: 400, message: "Invalid id" });
    const current = await findIncomeDate(userOf(req), id);
    if (!current) return sendError(res, { statusCode: 404, message: "Income not found" });
    await assertPeriodOpen(userOf(req), current.income_date);
    if (!(await deleteToBin({ userId: userOf(req), entityType: "other_income", id }))) {
      return sendError(res, { statusCode: 404, message: "Income not found" });
    }
    return sendSuccess(res, { message: "Income deleted", data: {} });
  } catch (error) {
    return sendError(res, { statusCode: error.statusCode || 500, message: error.message || "Failed to delete income" });
  }
});

module.exports = router;
