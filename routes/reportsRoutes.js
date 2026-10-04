const express = require("express");
const authMiddleware = require("../middleware/authMiddleware");
const { REPORTS, getCatalog } = require("../models/reportsModel");
const { sendSuccess, sendError } = require("../utils/response");

const router = express.Router();
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

const pad = (v) => String(v).padStart(2, "0");
const isoDate = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

/** Filters that must be provided, with the message shown when missing. */
const REQUIRED = {
  party: ["party_id", "Select a party"],
  item: ["item_id", "Select an item"],
  bankAccount: ["account_id", "Select a bank account"],
  loanAccount: ["account_id", "Select a loan account"],
};

router.get("/", authMiddleware, (req, res) => sendSuccess(res, { message: "Reports fetched", data: getCatalog() }));

router.get("/:key", authMiddleware, async (req, res) => {
  const report = REPORTS[req.params.key];
  if (!report) return sendError(res, { statusCode: 404, message: "Report not found" });

  try {
    const userId = String(req.user?.id || "");
    const query = req.query || {};
    const today = isoDate(new Date());
    const monthStart = `${today.slice(0, 8)}01`;

    let from = String(query.from || "").trim();
    let to = String(query.to || "").trim();
    if (report.filters.includes("day")) {
      const day = from || to || today;
      from = day;
      to = day;
    } else if (report.filters.includes("date")) {
      from = from || monthStart;
      to = to || today;
    } else {
      from = "1900-01-01";
      to = today;
    }
    if (!DATE_RE.test(from) || !DATE_RE.test(to)) {
      return sendError(res, { statusCode: 400, message: "Dates must be YYYY-MM-DD" });
    }
    if (from > to) return sendError(res, { statusCode: 400, message: "Start date must be before end date" });

    for (const filter of report.filters) {
      const rule = REQUIRED[filter];
      if (rule && !(Number(query[rule[0]]) > 0)) {
        return sendError(res, { statusCode: 400, message: rule[1] });
      }
    }

    const optionalParty = report.filters.includes("partyOptional") ? Number(query.party_id) || null : null;
    const result = await report.run({
      userId,
      from,
      to,
      partyId: Number(query.party_id) || optionalParty,
      itemId: Number(query.item_id) || null,
      accountId: Number(query.account_id) || null,
    });

    return sendSuccess(res, {
      message: "Report generated",
      data: {
        key: report.key,
        title: report.title,
        group: report.group,
        description: report.description,
        filters: report.filters,
        range: report.filters.includes("date") || report.filters.includes("day") ? { from, to } : null,
        generated_at: new Date().toISOString(),
        ...result,
      },
    });
  } catch (error) {
    return sendError(res, {
      statusCode: error.statusCode || 500,
      message: error.message || "Failed to generate report",
    });
  }
});

module.exports = router;
