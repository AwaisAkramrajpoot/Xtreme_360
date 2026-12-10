const {
  nextPosBillNo,
  getPosCatalog,
  findPosBills,
  getPosBillById,
  savePosSale,
  deletePosBill,
} = require("../models/posModel");
const { findSettingsByUserId } = require("../models/settingsModel");
const restaurant = require("../models/posRestaurantModel");
const { assertPeriodOpen } = require("../models/financialYearModel");
const { sendSuccess, sendError } = require("../utils/response");

const getCalcOptions = async (userId) => {
  const settings = await findSettingsByUserId(userId);
  return {
    enableTax: settings?.enable_tax !== false,
    enableDiscount: settings?.enable_discount !== false,
  };
};

const catalog = async (req, res) => {
  try {
    const userId = String(req.user?.id || "");
    const data = await getPosCatalog(userId);
    return sendSuccess(res, { message: "POS catalog loaded", data });
  } catch (error) {
    return sendError(res, { statusCode: 500, message: error.message || "Failed to load catalog" });
  }
};

const nextBill = async (req, res) => {
  try {
    const userId = String(req.user?.id || "");
    const docNo = await nextPosBillNo(userId);
    return sendSuccess(res, { message: "Next POS bill", data: { doc_no: docNo } });
  } catch (error) {
    return sendError(res, { statusCode: 500, message: error.message || "Failed to get bill number" });
  }
};

const listBills = async (req, res) => {
  try {
    const userId = String(req.user?.id || "");
    const data = await findPosBills({
      userId,
      status: (req.query.status || "").trim() || undefined,
      search: (req.query.search || "").trim() || undefined,
    });
    return sendSuccess(res, { message: "POS bills fetched", data });
  } catch (error) {
    return sendError(res, { statusCode: 500, message: error.message || "Failed to fetch bills" });
  }
};

const getBill = async (req, res) => {
  try {
    const userId = String(req.user?.id || "");
    const id = Number(req.params.id || 0);
    if (!id) return sendError(res, { statusCode: 400, message: "Invalid bill id" });
    const data = await getPosBillById({ userId, id });
    if (!data) return sendError(res, { statusCode: 404, message: "POS bill not found" });
    return sendSuccess(res, { message: "POS bill fetched", data });
  } catch (error) {
    return sendError(res, { statusCode: 500, message: error.message || "Failed to fetch bill" });
  }
};

const checkout = async (req, res) => {
  try {
    const userId = String(req.user?.id || "");
    await assertPeriodOpen(userId, req.body?.doc_date || req.body?.docDate || new Date());
    const options = await getCalcOptions(userId);
    const data = await savePosSale({
      userId,
      body: req.body || {},
      isHold: false,
      options,
    });
    return sendSuccess(res, { statusCode: 201, message: "Sale completed", data });
  } catch (error) {
    return sendError(res, {
      statusCode: error.statusCode || 500,
      message: error.message || "Failed to complete sale",
    });
  }
};

const hold = async (req, res) => {
  try {
    const userId = String(req.user?.id || "");
    await assertPeriodOpen(userId, req.body?.doc_date || req.body?.docDate || new Date());
    const options = await getCalcOptions(userId);
    const data = await savePosSale({
      userId,
      body: req.body || {},
      isHold: true,
      options,
    });
    return sendSuccess(res, { statusCode: 201, message: "Bill held", data });
  } catch (error) {
    return sendError(res, {
      statusCode: error.statusCode || 500,
      message: error.message || "Failed to hold bill",
    });
  }
};

const removeHeld = async (req, res) => {
  try {
    const userId = String(req.user?.id || "");
    const id = Number(req.params.id || 0);
    if (!id) return sendError(res, { statusCode: 400, message: "Invalid bill id" });
    const ok = await deletePosBill({ userId, id });
    if (!ok) return sendError(res, { statusCode: 404, message: "POS bill not found" });
    return sendSuccess(res, { message: "Held bill deleted" });
  } catch (error) {
    return sendError(res, {
      statusCode: error.statusCode || 500,
      message: error.message || "Failed to delete bill",
    });
  }
};

/* ---------------- restaurant: tables, reservations, order status ---------------- */

const fail = (res, error, fallback) =>
  sendError(res, {
    statusCode: error.statusCode || 500,
    message: error.message || fallback,
    data: error.errors ? { errors: error.errors } : null,
  });
const idOf = (req) => Number(req.params.id) || 0;
const userOf = (req) => String(req.user?.id || "");

/** The cashier's local date/time decides "reserved now"; the server clock is the fallback. */
const clockOf = (req) => {
  const date = /^\d{4}-\d{2}-\d{2}$/.test(String(req.query.date || "")) ? req.query.date : new Date().toLocaleDateString("en-CA");
  const time = /^([01]\d|2[0-3]):[0-5]\d$/.test(String(req.query.time || "")) ? req.query.time : new Date().toTimeString().slice(0, 5);
  return { date, time };
};

const tables = async (req, res) => {
  try {
    const data = await restaurant.listTables(userOf(req), { ...clockOf(req), includeInactive: req.query.all === "1" });
    return sendSuccess(res, { message: "Tables", data });
  } catch (error) {
    return fail(res, error, "Failed to load tables");
  }
};

const addTable = async (req, res) => {
  try {
    return sendSuccess(res, { statusCode: 201, message: "Table added", data: await restaurant.createTable(userOf(req), req.body || {}) });
  } catch (error) {
    return fail(res, error, "Failed to add table");
  }
};

const editTable = async (req, res) => {
  try {
    const data = await restaurant.updateTable(userOf(req), idOf(req), req.body || {});
    if (!data) return sendError(res, { statusCode: 404, message: "Table not found" });
    return sendSuccess(res, { message: "Table updated", data });
  } catch (error) {
    return fail(res, error, "Failed to update table");
  }
};

const removeTable = async (req, res) => {
  try {
    if (!(await restaurant.deleteTable(userOf(req), idOf(req)))) return sendError(res, { statusCode: 404, message: "Table not found" });
    return sendSuccess(res, { message: "Table deleted" });
  } catch (error) {
    return fail(res, error, "Failed to delete table");
  }
};

const reservations = async (req, res) => {
  try {
    const data = await restaurant.listReservations(userOf(req), {
      date: req.query.date,
      from: req.query.from,
      to: req.query.to,
      status: req.query.status,
    });
    return sendSuccess(res, { message: "Reservations", data });
  } catch (error) {
    return fail(res, error, "Failed to load reservations");
  }
};

const addReservation = async (req, res) => {
  try {
    const data = await restaurant.createReservation(userOf(req), req.body || {});
    return sendSuccess(res, { statusCode: 201, message: "Reservation booked", data });
  } catch (error) {
    return fail(res, error, "Failed to book reservation");
  }
};

const editReservation = async (req, res) => {
  try {
    const data = await restaurant.updateReservation(userOf(req), idOf(req), req.body || {});
    if (!data) return sendError(res, { statusCode: 404, message: "Reservation not found" });
    return sendSuccess(res, { message: "Reservation updated", data });
  } catch (error) {
    return fail(res, error, "Failed to update reservation");
  }
};

const RESERVATION_MESSAGES = {
  seated: "Guests seated",
  completed: "Reservation completed",
  cancelled: "Reservation cancelled",
  no_show: "Marked as no-show",
  booked: "Reservation reopened",
};

const reservationStatus = async (req, res) => {
  try {
    const status = String(req.body?.status || "");
    const data = await restaurant.setReservationStatus(userOf(req), idOf(req), status, { tableId: req.body?.table_id });
    if (!data) return sendError(res, { statusCode: 404, message: "Reservation not found" });
    return sendSuccess(res, { message: RESERVATION_MESSAGES[status] || "Reservation updated", data });
  } catch (error) {
    return fail(res, error, "Failed to update reservation");
  }
};

const removeReservation = async (req, res) => {
  try {
    if (!(await restaurant.deleteReservation(userOf(req), idOf(req)))) {
      return sendError(res, { statusCode: 404, message: "Reservation not found, or the guests are seated" });
    }
    return sendSuccess(res, { message: "Reservation deleted" });
  } catch (error) {
    return fail(res, error, "Failed to delete reservation");
  }
};

const activeOrders = async (req, res) => {
  try {
    return sendSuccess(res, { message: "Active orders", data: await restaurant.listActiveOrders(userOf(req)) });
  } catch (error) {
    return fail(res, error, "Failed to load orders");
  }
};

const orderStatus = async (req, res) => {
  try {
    const status = String(req.body?.order_status || req.body?.orderStatus || "");
    const data = await restaurant.setOrderStatus(userOf(req), idOf(req), status);
    if (!data) return sendError(res, { statusCode: 404, message: "Order not found" });
    return sendSuccess(res, { message: "Order updated", data });
  } catch (error) {
    return fail(res, error, "Failed to update order");
  }
};

module.exports = {
  catalog,
  nextBill,
  listBills,
  getBill,
  checkout,
  hold,
  removeHeld,
  tables,
  addTable,
  editTable,
  removeTable,
  reservations,
  addReservation,
  editReservation,
  reservationStatus,
  removeReservation,
  activeOrders,
  orderStatus,
};
