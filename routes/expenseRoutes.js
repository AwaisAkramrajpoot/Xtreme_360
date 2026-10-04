const express = require("express");
const authMiddleware = require("../middleware/authMiddleware");
const {
  addExpenseCategory,
  getExpenseCategories,
  deleteExpenseCategory,
  addExpense,
  getExpenses,
  getNextExpenseNo,
  updateExpense,
  deleteExpense,
} = require("../controllers/expenseController");

const router = express.Router();

/* expense categories */
router.post("/categories", authMiddleware, addExpenseCategory);
router.get("/categories", authMiddleware, getExpenseCategories);
router.delete("/categories/:categoryId", authMiddleware, deleteExpenseCategory);

/* expenses */
router.post("/", authMiddleware, addExpense);
router.get("/", authMiddleware, getExpenses);
router.get("/next-number", authMiddleware, getNextExpenseNo);
router.patch("/:expenseId", authMiddleware, updateExpense);
router.delete("/:expenseId", authMiddleware, deleteExpense);

module.exports = router;
