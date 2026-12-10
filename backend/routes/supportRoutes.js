const express = require("express");
const authMiddleware = require("../middleware/authMiddleware");
const { TICKET_PRIORITIES, createTicketForUser, listTicketsForUser } = require("../models/paymentSupportModel");
const { sendSuccess, sendError } = require("../utils/response");

/**
 * /api/support-tickets — business users raise tickets and read the Super Admin's replies.
 * Any signed-in role may use it; each user only ever sees their own tickets.
 */
const router = express.Router();

router.get("/", authMiddleware, async (req, res) => {
  try {
    return sendSuccess(res, { message: "Tickets", data: await listTicketsForUser(req.user.actorId) });
  } catch (error) {
    return sendError(res, { statusCode: 500, message: error.message || "Failed to load tickets" });
  }
});

router.post("/", authMiddleware, async (req, res) => {
  const subject = String(req.body?.subject || "").trim();
  const description = String(req.body?.description || "").trim();
  const priority = String(req.body?.priority || "medium").trim().toLowerCase();
  const phone = String(req.body?.phone || "").trim();
  const errors = {};
  if (!subject || subject.length > 200) errors.subject = "Subject is required (max 200 characters)";
  if (!description || description.length > 5000) errors.description = "Describe the problem (max 5000 characters)";
  if (!TICKET_PRIORITIES.includes(priority)) errors.priority = "Choose low, medium or high";
  if (phone.length > 30) errors.phone = "Phone number is too long";
  if (Object.keys(errors).length) {
    return sendError(res, { statusCode: 400, message: Object.values(errors)[0], data: { errors } });
  }
  try {
    const ticket = await createTicketForUser({ userId: req.user.actorId, subject, description, priority, phone });
    return sendSuccess(res, { statusCode: 201, message: `Ticket ${ticket.ticket_code} submitted`, data: ticket });
  } catch (error) {
    return sendError(res, { statusCode: error.statusCode || 500, message: error.message || "Failed to submit ticket" });
  }
});

module.exports = router;
