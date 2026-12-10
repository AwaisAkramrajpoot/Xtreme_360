const express = require("express");
const authMiddleware = require("../middleware/authMiddleware");
const { getDashboardSummary } = require("../models/dashboardModel");
const { sendSuccess, sendError } = require("../utils/response");

const router = express.Router();

router.get("/summary", authMiddleware, async (req, res) => {
  try {
    const data = await getDashboardSummary(String(req.user?.id || ""));
    return sendSuccess(res, { message: "Dashboard summary fetched", data });
  } catch (error) {
    return sendError(res, { statusCode: 500, message: error.message || "Failed to load dashboard" });
  }
});

module.exports = router;
