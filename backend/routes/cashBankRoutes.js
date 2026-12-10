const express = require("express");
const authMiddleware = require("../middleware/authMiddleware");
const {
  listAccounts,
  addAccount,
  editAccount,
  removeAccount,
  listTransactions,
  addTransaction,
  removeTransaction,
  getCashInHand,
  getCheques,
} = require("../controllers/cashBankController");

const router = express.Router();

/* bank and loan accounts (?type=bank|loan) */
router.get("/accounts", authMiddleware, listAccounts);
router.post("/accounts", authMiddleware, addAccount);
router.patch("/accounts/:accountId", authMiddleware, editAccount);
router.delete("/accounts/:accountId", authMiddleware, removeAccount);

/* transfers and adjustments (?type=bank_to_cash|...) */
router.get("/transactions", authMiddleware, listTransactions);
router.post("/transactions", authMiddleware, addTransaction);
router.delete("/transactions/:txnId", authMiddleware, removeTransaction);

router.get("/cash-in-hand", authMiddleware, getCashInHand);
router.get("/cheques", authMiddleware, getCheques);

module.exports = router;
