const {
  TXN_TYPES,
  ACCOUNT_TYPES,
  findAccounts,
  findAccountById,
  isAccountNameTaken,
  createAccount,
  updateAccount,
  deleteAccount,
  createTransaction,
  findTransactions,
  deleteTransaction,
  findCashLedger,
  findCheques,
} = require("../models/cashBankModel");
const { sendSuccess, sendError } = require("../utils/response");
const { pool } = require("../config/db");
const { assertPeriodOpen } = require("../models/financialYearModel");

const toAmount = (value) => {
  if (value === undefined || value === null || value === "") return null;
  const num = Number(value);
  return Number.isFinite(num) ? Number(num.toFixed(2)) : NaN;
};

const isValidDate = (value) => !value || /^\d{4}-\d{2}-\d{2}$/.test(String(value));

/* ---------- accounts ---------- */

const readAccountBody = (body = {}) => ({
  accountType: String(body.account_type || "bank").trim(),
  accountName: String(body.account_name || "").trim(),
  bankName: String(body.bank_name || "").trim(),
  accountNumber: String(body.account_number || "").trim(),
  openingBalance: toAmount(body.opening_balance),
  asOfDate: String(body.as_of_date || "").trim() || null,
  notes: String(body.notes || "").trim(),
});

const validateAccount = (data) => {
  if (!ACCOUNT_TYPES.includes(data.accountType)) return "Invalid account type";
  if (!data.accountName) return "Account name is required";
  if (data.accountName.length > 160) return "Account name is too long";
  if (Number.isNaN(data.openingBalance)) return "Opening balance must be a number";
  if (!isValidDate(data.asOfDate)) return "Date must be YYYY-MM-DD";
  return null;
};

const listAccounts = async (req, res) => {
  try {
    const userId = String(req.user?.id || "");
    const accountType = String(req.query.type || "").trim() || undefined;
    if (accountType && !ACCOUNT_TYPES.includes(accountType)) {
      return sendError(res, { statusCode: 400, message: "Invalid account type" });
    }
    const data = await findAccounts({ userId, accountType });
    return sendSuccess(res, { message: "Accounts fetched", data });
  } catch (error) {
    return sendError(res, { statusCode: 500, message: error.message || "Failed to fetch accounts" });
  }
};

const addAccount = async (req, res) => {
  try {
    const userId = String(req.user?.id || "");
    const data = readAccountBody(req.body);
    const invalid = validateAccount(data);
    if (invalid) return sendError(res, { statusCode: 400, message: invalid });
    if (await isAccountNameTaken({ userId, accountName: data.accountName })) {
      return sendError(res, { statusCode: 409, message: "An account with this name already exists" });
    }
    const account = await createAccount({ userId, ...data });
    return sendSuccess(res, { statusCode: 201, message: "Account added", data: account });
  } catch (error) {
    return sendError(res, { statusCode: 500, message: error.message || "Failed to add account" });
  }
};

const editAccount = async (req, res) => {
  try {
    const userId = String(req.user?.id || "");
    const id = Number(req.params.accountId || 0);
    if (!id) return sendError(res, { statusCode: 400, message: "Invalid account id" });
    const existing = await findAccountById({ userId, id });
    if (!existing) return sendError(res, { statusCode: 404, message: "Account not found" });

    const data = readAccountBody({ ...req.body, account_type: existing.account_type });
    const invalid = validateAccount(data);
    if (invalid) return sendError(res, { statusCode: 400, message: invalid });
    if (await isAccountNameTaken({ userId, accountName: data.accountName, excludeId: id })) {
      return sendError(res, { statusCode: 409, message: "An account with this name already exists" });
    }
    const account = await updateAccount({ userId, id, ...data });
    return sendSuccess(res, { message: "Account updated", data: account });
  } catch (error) {
    return sendError(res, { statusCode: 500, message: error.message || "Failed to update account" });
  }
};

const removeAccount = async (req, res) => {
  try {
    const userId = String(req.user?.id || "");
    const id = Number(req.params.accountId || 0);
    if (!id) return sendError(res, { statusCode: 400, message: "Invalid account id" });
    const deleted = await deleteAccount({ userId, id });
    if (!deleted) return sendError(res, { statusCode: 404, message: "Account not found" });
    return sendSuccess(res, { message: "Account deleted", data: {} });
  } catch (error) {
    return sendError(res, { statusCode: 500, message: error.message || "Failed to delete account" });
  }
};

/* ---------- transactions ---------- */

/** Which account fields each transaction type needs. */
const TXN_RULES = {
  bank_to_cash: { from: true, to: false },
  cash_to_bank: { from: false, to: true },
  bank_to_bank: { from: true, to: true },
  adjust_bank: { from: false, to: true },
  adjust_cash: { from: false, to: false },
};

const listTransactions = async (req, res) => {
  try {
    const userId = String(req.user?.id || "");
    const txnType = String(req.query.type || "").trim() || undefined;
    if (txnType && !TXN_TYPES.includes(txnType)) {
      return sendError(res, { statusCode: 400, message: "Invalid transaction type" });
    }
    const data = await findTransactions({ userId, txnType });
    return sendSuccess(res, { message: "Transactions fetched", data });
  } catch (error) {
    return sendError(res, { statusCode: 500, message: error.message || "Failed to fetch transactions" });
  }
};

const addTransaction = async (req, res) => {
  try {
    const userId = String(req.user?.id || "");
    const body = req.body || {};
    const txnType = String(body.txn_type || "").trim();
    const rules = TXN_RULES[txnType];
    if (!rules) return sendError(res, { statusCode: 400, message: "Invalid transaction type" });

    const amount = toAmount(body.amount);
    if (amount === null || Number.isNaN(amount) || amount <= 0) {
      return sendError(res, { statusCode: 400, message: "Amount must be greater than 0" });
    }
    const txnDate = String(body.txn_date || "").trim() || null;
    if (!isValidDate(txnDate)) return sendError(res, { statusCode: 400, message: "Date must be YYYY-MM-DD" });

    const fromAccountId = rules.from ? Number(body.from_account_id || 0) : null;
    const toAccountId = rules.to ? Number(body.to_account_id || 0) : null;
    if (rules.from && !fromAccountId) return sendError(res, { statusCode: 400, message: "Select the account to transfer from" });
    if (rules.to && !toAccountId) return sendError(res, { statusCode: 400, message: "Select the account" });
    if (fromAccountId && fromAccountId === toAccountId) {
      return sendError(res, { statusCode: 400, message: "Choose two different accounts" });
    }
    for (const accountId of [fromAccountId, toAccountId].filter(Boolean)) {
      if (!(await findAccountById({ userId, id: accountId }))) {
        return sendError(res, { statusCode: 404, message: "Account not found" });
      }
    }

    // Adjustments carry a direction; they are stored as a signed amount.
    let signedAmount = amount;
    if (txnType === "adjust_bank" || txnType === "adjust_cash") {
      const direction = String(body.direction || "add").trim();
      if (!["add", "reduce"].includes(direction)) {
        return sendError(res, { statusCode: 400, message: "Direction must be add or reduce" });
      }
      signedAmount = direction === "reduce" ? -amount : amount;
    }

    await assertPeriodOpen(userId, txnDate || new Date());

    const data = await createTransaction({
      userId,
      txnType,
      fromAccountId,
      toAccountId,
      amount: signedAmount,
      txnDate,
      description: String(body.description || "").trim().slice(0, 500),
    });
    return sendSuccess(res, { statusCode: 201, message: "Transaction saved", data });
  } catch (error) {
    return sendError(res, { statusCode: error.statusCode || 500, message: error.message || "Failed to save transaction" });
  }
};

const removeTransaction = async (req, res) => {
  try {
    const userId = String(req.user?.id || "");
    const id = Number(req.params.txnId || 0);
    if (!id) return sendError(res, { statusCode: 400, message: "Invalid transaction id" });
    const { rows } = await pool.query(`SELECT txn_date FROM cash_bank_transactions WHERE id = $1 AND user_id = $2`, [id, userId]);
    if (!rows[0]) return sendError(res, { statusCode: 404, message: "Transaction not found" });
    await assertPeriodOpen(userId, rows[0].txn_date);
    const deleted = await deleteTransaction({ userId, id });
    if (!deleted) return sendError(res, { statusCode: 404, message: "Transaction not found" });
    return sendSuccess(res, { message: "Transaction deleted", data: {} });
  } catch (error) {
    return sendError(res, { statusCode: error.statusCode || 500, message: error.message || "Failed to delete transaction" });
  }
};

/* ---------- cash in hand / cheques ---------- */

const getCashInHand = async (req, res) => {
  try {
    const data = await findCashLedger(String(req.user?.id || ""));
    return sendSuccess(res, { message: "Cash in hand fetched", data });
  } catch (error) {
    return sendError(res, { statusCode: 500, message: error.message || "Failed to fetch cash in hand" });
  }
};

const getCheques = async (req, res) => {
  try {
    const data = await findCheques(String(req.user?.id || ""));
    return sendSuccess(res, { message: "Cheques fetched", data });
  } catch (error) {
    return sendError(res, { statusCode: 500, message: error.message || "Failed to fetch cheques" });
  }
};

module.exports = {
  listAccounts,
  addAccount,
  editAccount,
  removeAccount,
  listTransactions,
  addTransaction,
  removeTransaction,
  getCashInHand,
  getCheques,
};
