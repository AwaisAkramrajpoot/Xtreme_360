const { findEvents, createEvent, updateEvent } = require("../models/calendarModel");
const { deleteToBin } = require("../models/recycleBinModel");
const { sendSuccess, sendError } = require("../utils/response");

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

const readEvent = (body = {}) => ({
  title: String(body.title || "").trim(),
  eventDate: String(body.event_date || "").trim(),
  eventTime: String(body.event_time || "").trim(),
  description: String(body.description || "").trim(),
});

const validateEvent = (data) => {
  if (!data.title) return "Title is required";
  if (data.title.length > 160) return "Title is too long";
  if (!DATE_RE.test(data.eventDate)) return "Date must be YYYY-MM-DD";
  if (data.eventTime && !TIME_RE.test(data.eventTime)) return "Time must be HH:MM (24-hour)";
  if (data.description.length > 2000) return "Description is too long";
  return null;
};

const listEvents = async (req, res) => {
  try {
    const from = String(req.query.from || "").trim();
    const to = String(req.query.to || "").trim();
    if ((from && !DATE_RE.test(from)) || (to && !DATE_RE.test(to))) {
      return sendError(res, { statusCode: 400, message: "Dates must be YYYY-MM-DD" });
    }
    const data = await findEvents({ userId: String(req.user?.id || ""), from, to });
    return sendSuccess(res, { message: "Events fetched", data });
  } catch (error) {
    return sendError(res, { statusCode: 500, message: error.message || "Failed to fetch events" });
  }
};

const addEvent = async (req, res) => {
  try {
    const data = readEvent(req.body);
    const invalid = validateEvent(data);
    if (invalid) return sendError(res, { statusCode: 400, message: invalid });
    const event = await createEvent({ userId: String(req.user?.id || ""), ...data });
    return sendSuccess(res, { statusCode: 201, message: "Event added", data: event });
  } catch (error) {
    return sendError(res, { statusCode: 500, message: error.message || "Failed to add event" });
  }
};

const editEvent = async (req, res) => {
  try {
    const id = Number(req.params.eventId || 0);
    if (!id) return sendError(res, { statusCode: 400, message: "Invalid event id" });
    const data = readEvent(req.body);
    const invalid = validateEvent(data);
    if (invalid) return sendError(res, { statusCode: 400, message: invalid });
    const event = await updateEvent({ userId: String(req.user?.id || ""), id, ...data });
    if (!event) return sendError(res, { statusCode: 404, message: "Event not found" });
    return sendSuccess(res, { message: "Event updated", data: event });
  } catch (error) {
    return sendError(res, { statusCode: 500, message: error.message || "Failed to update event" });
  }
};

const removeEvent = async (req, res) => {
  try {
    const id = Number(req.params.eventId || 0);
    if (!id) return sendError(res, { statusCode: 400, message: "Invalid event id" });
    const deleted = await deleteToBin({ userId: String(req.user?.id || ""), entityType: "calendar_event", id });
    if (!deleted) return sendError(res, { statusCode: 404, message: "Event not found" });
    return sendSuccess(res, { message: "Event deleted", data: {} });
  } catch (error) {
    return sendError(res, { statusCode: 500, message: error.message || "Failed to delete event" });
  }
};

module.exports = { listEvents, addEvent, editEvent, removeEvent };
