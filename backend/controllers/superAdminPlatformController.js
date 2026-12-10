const fs = require("fs");
const path = require("path");
const bcrypt = require("bcryptjs");
const { getSettings, platformToday, updateSettingsSection } = require("../models/platformModel");
const { listAdmins, createAdmin, updateAdmin, deleteAdmin } = require("../models/superAdminModel");
const licenses = require("../models/licenseModel");
const pay = require("../models/paymentSupportModel");
const data = require("../models/superAdminDataModel");
const { sendSuccess, sendError } = require("../utils/response");
const { notifyAccountReview } = require("../services/notificationService");

/**
 * Super Admin panel: devices, licenses, payments, support tickets, user management, reports,
 * platform settings and additional admin accounts. Mounted behind superAdminAuth.
 */
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const PRIVATE_UPLOADS = path.join(__dirname, "..", "uploads_private");
const RECEIPTS_DIR = path.join(PRIVATE_UPLOADS, "payments");

const str = (value) => (value === undefined || value === null ? "" : String(value).trim());
const has = (body, key) => Object.prototype.hasOwnProperty.call(body || {}, key);
const opt = (body, key) => (has(body, key) ? str(body[key]) : undefined);
/** Positive integer id from the body; undefined when absent, null when sent empty. */
const optId = (body, key) => {
  if (!has(body, key)) return undefined;
  const n = Number(body[key]);
  return Number.isInteger(n) && n > 0 ? n : null;
};
const bool = (value) => value === true || value === "true";

const fail = (res, error, fallback) =>
  sendError(res, {
    statusCode: error.statusCode || 500,
    message: error.message || fallback,
    ...(error.errors ? { data: { errors: error.errors } } : {}),
  });
const invalid = (res, errors) => sendError(res, { statusCode: 400, message: Object.values(errors)[0], data: { errors } });

const idParam = (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    sendError(res, { statusCode: 400, message: "Invalid id" });
    return null;
  }
  return id;
};

const pageResult = (res, message, result) =>
  sendSuccess(res, {
    message,
    data: {
      items: result.rows,
      total: result.total,
      page: result.page,
      limit: result.limit,
      pages: Math.max(1, Math.ceil(result.total / result.limit)),
      summary: result.summary,
    },
  });

/** Today (platform time zone) plus `months`, as YYYY-MM-DD. */
const addMonths = async (months) => {
  const [y, m, d] = (await platformToday()).split("-").map(Number);
  const date = new Date(Date.UTC(y, m - 1 + months, d));
  return date.toISOString().slice(0, 10);
};

/* ---------------- settings ---------------- */

const getPlatformSettings = async (req, res) => {
  try {
    return sendSuccess(res, { message: "Settings", data: await getSettings() });
  } catch (error) {
    return fail(res, error, "Failed to load settings");
  }
};

const updatePlatformSettings = async (req, res) => {
  try {
    const result = await updateSettingsSection(req.params.section, req.body || {});
    if (result.errors) return invalid(res, result.errors);
    return sendSuccess(res, { message: "Settings saved", data: result.settings });
  } catch (error) {
    return fail(res, error, "Failed to save settings");
  }
};

/* ---------------- admins (primary admin only) ---------------- */

const requirePrimary = (req, res) => {
  if (req.superAdmin.isPrimary) return true;
  sendError(res, { statusCode: 403, message: "Only the primary Super Admin can manage admin accounts" });
  return false;
};

const getAdmins = async (req, res) => {
  try {
    const rows = await listAdmins();
    return sendSuccess(res, {
      message: "Admins",
      data: { items: rows.map((a) => ({ ...a, is_me: a.id === req.superAdmin.id })), can_manage: Boolean(req.superAdmin.isPrimary) },
    });
  } catch (error) {
    return fail(res, error, "Failed to load admins");
  }
};

const addAdmin = async (req, res) => {
  if (!requirePrimary(req, res)) return undefined;
  const name = str(req.body?.name);
  const email = str(req.body?.email).toLowerCase();
  const phone = str(req.body?.phone);
  const password = String(req.body?.password || "");
  const errors = {};
  if (!name) errors.name = "Name is required";
  if (!EMAIL_RE.test(email)) errors.email = "Enter a valid email";
  if (password.length < 12) errors.password = "Password must be at least 12 characters";
  if (phone.length > 30) errors.phone = "Number is too long";
  if (Object.keys(errors).length) return invalid(res, errors);
  try {
    const admin = await createAdmin({ name, email, phone, passwordHash: await bcrypt.hash(password, 12) });
    return sendSuccess(res, { statusCode: 201, message: "Admin created", data: admin });
  } catch (error) {
    return fail(res, error, "Failed to create admin");
  }
};

const editAdmin = async (req, res) => {
  if (!requirePrimary(req, res)) return undefined;
  const id = idParam(req, res);
  if (!id) return undefined;
  const body = req.body || {};
  const password = has(body, "password") ? String(body.password || "") : "";
  const confirmPassword = has(body, "confirm_password") ? String(body.confirm_password || "") : null;
  const errors = {};
  if (has(body, "name") && !str(body.name)) errors.name = "Name is required";
  if (password && password.length < 12) errors.password = "Password must be at least 12 characters";
  if (has(body, "is_active") && typeof body.is_active !== "boolean") errors.is_active = "Must be true or false";
  if (Object.keys(errors).length) return invalid(res, errors);
  try {
    const admin = await updateAdmin(id, {
      name: opt(body, "name"),
      phone: opt(body, "phone"),
      isActive: has(body, "is_active") ? body.is_active : undefined,
      passwordHash: password ? await bcrypt.hash(password, 12) : undefined,
    });
    if (!admin) return sendError(res, { statusCode: 404, message: "Admin not found (the primary admin is managed in backend/.env)" });
    return sendSuccess(res, { message: "Admin updated", data: admin });
  } catch (error) {
    return fail(res, error, "Failed to update admin");
  }
};

const removeAdmin = async (req, res) => {
  if (!requirePrimary(req, res)) return undefined;
  const id = idParam(req, res);
  if (!id) return undefined;
  try {
    if (!(await deleteAdmin(id))) {
      return sendError(res, { statusCode: 404, message: "Admin not found (the primary admin cannot be deleted)" });
    }
    return sendSuccess(res, { message: "Admin deleted", data: {} });
  } catch (error) {
    return fail(res, error, "Failed to delete admin");
  }
};

/* ---------------- devices ---------------- */

const readDevice = (body, partial) => {
  const pick = (key) => (partial ? opt(body, key) : str(body[key]));
  const fields = {
    businessId: partial ? optId(body, "company_id") : Number(body.company_id) || null,
    branchId: optId(body, "branch_id"),
    name: pick("name"),
    deviceType: pick("device_type"),
    serialNumber: pick("serial_number"),
    status: pick("status")?.toLowerCase(),
  };
  const errors = {};
  if ((!partial || fields.businessId !== undefined) && !fields.businessId) errors.company_id = "Select a company";
  if ((!partial || fields.name !== undefined) && !fields.name) errors.name = "Device name is required";
  if (!partial) {
    fields.deviceType = fields.deviceType || "POS Terminal";
    fields.status = fields.status || "active";
  }
  if (fields.deviceType !== undefined && !licenses.DEVICE_TYPES.includes(fields.deviceType)) errors.device_type = "Choose a device type";
  if (fields.status !== undefined && !["active", "inactive"].includes(fields.status)) errors.status = "Status must be active or inactive";
  if (fields.serialNumber && fields.serialNumber.length > 120) errors.serial_number = "Serial number is too long";
  return { fields, errors };
};

const getDevices = async (req, res) => {
  try {
    const result = await licenses.listDevices({
      search: req.query.search,
      companyId: Number(req.query.company_id) || null,
      status: ["active", "inactive"].includes(req.query.status) ? req.query.status : null,
      type: licenses.DEVICE_TYPES.includes(req.query.type) ? req.query.type : null,
      page: req.query.page,
      limit: req.query.limit,
    });
    return pageResult(res, "Devices", result);
  } catch (error) {
    return fail(res, error, "Failed to load devices");
  }
};

const addDevice = async (req, res) => {
  const { fields, errors } = readDevice(req.body || {}, false);
  if (Object.keys(errors).length) return invalid(res, errors);
  try {
    const created = await licenses.createDevice(fields);
    return sendSuccess(res, { statusCode: 201, message: "Device added", data: await licenses.findDeviceById(created.id) });
  } catch (error) {
    return fail(res, error, "Failed to add device");
  }
};

const editDevice = async (req, res) => {
  const id = idParam(req, res);
  if (!id) return undefined;
  const { fields, errors } = readDevice(req.body || {}, true);
  if (Object.keys(errors).length) return invalid(res, errors);
  try {
    if (!(await licenses.updateDevice(id, fields))) return sendError(res, { statusCode: 404, message: "Device not found" });
    return sendSuccess(res, { message: "Device updated", data: await licenses.findDeviceById(id) });
  } catch (error) {
    return fail(res, error, "Failed to update device");
  }
};

const removeDevice = async (req, res) => {
  const id = idParam(req, res);
  if (!id) return undefined;
  try {
    if (!(await licenses.deleteDevice(id))) return sendError(res, { statusCode: 404, message: "Device not found" });
    return sendSuccess(res, { message: "Device deleted", data: {} });
  } catch (error) {
    return fail(res, error, "Failed to delete device");
  }
};

/* ---------------- licenses ---------------- */

const getLicenses = async (req, res) => {
  try {
    const { license } = await getSettings();
    const status = str(req.query.status);
    const result = await licenses.listLicenses({
      search: req.query.search,
      companyId: Number(req.query.company_id) || null,
      status: ["active", "expiring", "expired", "revoked", "available"].includes(status) ? status : null,
      type: licenses.LICENSE_TYPES.includes(req.query.type) ? req.query.type : null,
      page: req.query.page,
      limit: req.query.limit,
      warningDays: license.expiry_warning_days,
    });
    return pageResult(res, "Licenses", result);
  } catch (error) {
    return fail(res, error, "Failed to load licenses");
  }
};

const getCompanyAssignables = async (req, res) => {
  const id = idParam(req, res);
  if (!id) return undefined;
  try {
    const result = await licenses.companyAssignables(id);
    if (!result) return sendError(res, { statusCode: 404, message: "Company not found" });
    return sendSuccess(res, { message: "Assignables", data: result });
  } catch (error) {
    return fail(res, error, "Failed to load company details");
  }
};

const readLicenseType = (body, errors, required) => {
  const type = str(body.license_type).toLowerCase();
  if (!type && !required) return undefined;
  if (!licenses.LICENSE_TYPES.includes(type)) errors.license_type = "Choose a license type";
  return type;
};

const readExpiry = (body, errors, today) => {
  if (!has(body, "expires_at")) return undefined;
  const value = str(body.expires_at);
  if (!value) return null;
  if (!DATE_RE.test(value) || Number.isNaN(Date.parse(value))) errors.expires_at = "Enter a valid expiry date";
  else if (value < today) errors.expires_at = "Expiry date cannot be in the past";
  return value;
};

const assignLicense = async (req, res) => {
  const body = req.body || {};
  const errors = {};
  const businessId = Number(body.company_id) || null;
  if (!businessId) errors.company_id = "Select a company";
  const licenseType = readLicenseType(body, errors, true);
  const expiresAt = readExpiry(body, errors, await platformToday());
  if (Object.keys(errors).length) return invalid(res, errors);
  try {
    const { license } = await getSettings();
    const created = await licenses.assignNewLicense({
      businessId,
      branchId: optId(body, "branch_id"),
      deviceId: optId(body, "device_id"),
      userId: optId(body, "user_id"),
      licenseType,
      expiresAt: expiresAt || (await addMonths(license.duration_months)),
    });
    return sendSuccess(res, {
      statusCode: 201,
      message: "License assigned",
      data: await licenses.findLicenseById(created.id, license.expiry_warning_days),
    });
  } catch (error) {
    return fail(res, error, "Failed to assign license");
  }
};

const generateKeys = async (req, res) => {
  const body = req.body || {};
  const errors = {};
  const businessId = Number(body.company_id) || null;
  if (!businessId) errors.company_id = "Select a company";
  const licenseType = readLicenseType(body, errors, true);
  const quantity = Number(body.quantity ?? 1);
  if (!Number.isInteger(quantity) || quantity < 1 || quantity > 100) errors.quantity = "Quantity must be 1 to 100";
  if (Object.keys(errors).length) return invalid(res, errors);
  try {
    const ids = await licenses.generateLicenseKeys({ businessId, branchId: optId(body, "branch_id"), licenseType, quantity });
    return sendSuccess(res, { statusCode: 201, message: `${ids.length} license key(s) generated`, data: { ids } });
  } catch (error) {
    return fail(res, error, "Failed to generate keys");
  }
};

const editLicense = async (req, res) => {
  const id = idParam(req, res);
  if (!id) return undefined;
  const body = req.body || {};
  const errors = {};
  const fields = {
    businessId: optId(body, "company_id") ?? undefined,
    branchId: optId(body, "branch_id"),
    deviceId: optId(body, "device_id"),
    userId: optId(body, "user_id"),
    licenseType: readLicenseType(body, errors, false),
    expiresAt: readExpiry(body, errors, await platformToday()),
  };
  if (Object.keys(errors).length) return invalid(res, errors);
  try {
    const { license } = await getSettings();
    const updated = await licenses.updateLicense(id, fields, { defaultExpiry: await addMonths(license.duration_months) });
    if (!updated) return sendError(res, { statusCode: 404, message: "License not found" });
    return sendSuccess(res, { message: "License updated", data: await licenses.findLicenseById(id, license.expiry_warning_days) });
  } catch (error) {
    return fail(res, error, "Failed to update license");
  }
};

const renewLicense = async (req, res) => {
  const id = idParam(req, res);
  if (!id) return undefined;
  try {
    const { license } = await getSettings();
    const months = req.body?.months === undefined ? license.duration_months : Number(req.body.months);
    if (!Number.isInteger(months) || months < 1 || months > 60) return invalid(res, { months: "Months must be 1 to 60" });
    if (!(await licenses.renewLicense(id, months))) return sendError(res, { statusCode: 404, message: "License not found" });
    return sendSuccess(res, {
      message: `License renewed for ${months} month(s)`,
      data: await licenses.findLicenseById(id, license.expiry_warning_days),
    });
  } catch (error) {
    return fail(res, error, "Failed to renew license");
  }
};

const expireLicense = async (req, res) => {
  const id = idParam(req, res);
  if (!id) return undefined;
  try {
    const { license } = await getSettings();
    if (!(await licenses.revokeLicense(id))) return sendError(res, { statusCode: 404, message: "License not found" });
    return sendSuccess(res, { message: "License expired", data: await licenses.findLicenseById(id, license.expiry_warning_days) });
  } catch (error) {
    return fail(res, error, "Failed to expire license");
  }
};

const removeLicense = async (req, res) => {
  const id = idParam(req, res);
  if (!id) return undefined;
  try {
    if (!(await licenses.deleteLicense(id))) return sendError(res, { statusCode: 404, message: "License not found" });
    return sendSuccess(res, { message: "License key deleted", data: {} });
  } catch (error) {
    return fail(res, error, "Failed to delete license");
  }
};

/* ---------------- payments ---------------- */

const removeFile = (relative) => {
  if (!relative) return;
  const full = path.join(RECEIPTS_DIR, path.basename(relative));
  fs.unlink(full, () => undefined);
};

const readPayment = (body, partial, today) => {
  const errors = {};
  const fields = {
    businessId: partial ? optId(body, "company_id") ?? undefined : Number(body.company_id) || null,
    branchId: optId(body, "branch_id"),
    licenseId: optId(body, "license_id"),
    remarks: opt(body, "remarks"),
  };
  if (!partial && !fields.businessId) errors.company_id = "Select a company";
  if (!partial || has(body, "amount")) {
    const amount = Number(body.amount);
    if (!Number.isFinite(amount) || amount <= 0 || amount > 1e10) errors.amount = "Enter an amount greater than 0";
    else fields.amount = Math.round(amount * 100) / 100;
  }
  if (!partial || has(body, "payment_date")) {
    const date = str(body.payment_date) || (partial ? "" : today);
    if (!DATE_RE.test(date) || Number.isNaN(Date.parse(date))) errors.payment_date = "Enter a valid date";
    else fields.paymentDate = date;
  }
  if (fields.remarks && fields.remarks.length > 1000) errors.remarks = "Remarks are too long";
  return { fields, errors };
};

const getPayments = async (req, res) => {
  try {
    const result = await pay.listPayments({
      search: req.query.search,
      status: pay.PAYMENT_STATUSES.includes(req.query.status) ? req.query.status : null,
      companyId: Number(req.query.company_id) || null,
      page: req.query.page,
      limit: req.query.limit,
    });
    return pageResult(res, "Payments", result);
  } catch (error) {
    return fail(res, error, "Failed to load payments");
  }
};

const addPayment = async (req, res) => {
  const { fields, errors } = readPayment(req.body || {}, false, await platformToday());
  if (Object.keys(errors).length) return invalid(res, errors);
  try {
    const created = await pay.createPayment({
      ...fields,
      attachment: req.file ? req.file.filename : null,
      attachmentName: req.file ? req.file.originalname.slice(0, 255) : null,
    });
    // An initial status other than pending is a review, recorded with the reviewer.
    const status = str(req.body?.status).toLowerCase();
    if (status === "verified" || status === "rejected") await reviewAndRenew(created.id, status, req.superAdmin.id);
    return sendSuccess(res, { statusCode: 201, message: "Payment recorded", data: await pay.findPaymentById(created.id) });
  } catch (error) {
    return fail(res, error, "Failed to record payment");
  }
};

const editPayment = async (req, res) => {
  const id = idParam(req, res);
  if (!id) return undefined;
  const body = req.body || {};
  const { fields, errors } = readPayment(body, true, await platformToday());
  if (Object.keys(errors).length) return invalid(res, errors);
  if (req.file) {
    fields.attachment = req.file.filename;
    fields.attachmentName = req.file.originalname.slice(0, 255);
  } else if (bool(body.remove_attachment)) {
    fields.attachment = null;
    fields.attachmentName = null;
  }
  try {
    const updated = await pay.updatePayment(id, fields);
    if (!updated) return sendError(res, { statusCode: 404, message: "Payment not found" });
    removeFile(updated.previousAttachment);
    const status = str(body.status).toLowerCase();
    if (pay.PAYMENT_STATUSES.includes(status)) {
      const current = await pay.findPaymentById(id);
      if (current.status !== status) await reviewAndRenew(id, status, req.superAdmin.id);
    }
    return sendSuccess(res, { message: "Payment updated", data: await pay.findPaymentById(id) });
  } catch (error) {
    return fail(res, error, "Failed to update payment");
  }
};

/** Applies the renewal rule: "automatic" renews the linked license when a payment is verified. */
const reviewAndRenew = async (id, status, adminId) => {
  const { license } = await getSettings();
  return pay.reviewPayment({
    id,
    status,
    adminId,
    renewMonths: license.renewal_rule === "automatic" ? license.duration_months : null,
  });
};

const reviewPayment = async (req, res) => {
  const id = idParam(req, res);
  if (!id) return undefined;
  const status = str(req.body?.status).toLowerCase();
  if (!pay.PAYMENT_STATUSES.includes(status)) return invalid(res, { status: "Status must be pending, verified or rejected" });
  try {
    const result = await reviewAndRenew(id, status, req.superAdmin.id);
    if (!result) return sendError(res, { statusCode: 404, message: "Payment not found" });
    const labels = { verified: "Payment verified", rejected: "Payment rejected", pending: "Payment moved back to pending" };
    return sendSuccess(res, {
      message: `${labels[status]}${result.renewed ? " and license renewed" : ""}`,
      data: await pay.findPaymentById(id),
    });
  } catch (error) {
    return fail(res, error, "Failed to update payment");
  }
};

const removePayment = async (req, res) => {
  const id = idParam(req, res);
  if (!id) return undefined;
  try {
    const deleted = await pay.deletePayment(id);
    if (!deleted) return sendError(res, { statusCode: 404, message: "Payment not found" });
    removeFile(deleted.attachment);
    return sendSuccess(res, { message: "Payment deleted", data: {} });
  } catch (error) {
    return fail(res, error, "Failed to delete payment");
  }
};

/** Streams the receipt; attachments are stored outside the public /uploads folder. */
const downloadAttachment = async (req, res) => {
  const id = idParam(req, res);
  if (!id) return undefined;
  try {
    const row = await pay.findPaymentAttachment(id);
    if (!row || !row.attachment) return sendError(res, { statusCode: 404, message: "No attachment" });
    const full = path.join(RECEIPTS_DIR, path.basename(row.attachment));
    if (!fs.existsSync(full)) return sendError(res, { statusCode: 404, message: "Attachment file is missing" });
    const safeName = (row.attachment_name || row.attachment).replace(/[^\w.\- ]/g, "_");
    res.setHeader("Content-Disposition", `inline; filename="${safeName}"`);
    res.setHeader("X-Content-Type-Options", "nosniff");
    return res.sendFile(full);
  } catch (error) {
    return fail(res, error, "Failed to load attachment");
  }
};

/* ---------------- support tickets ---------------- */

const getTickets = async (req, res) => {
  try {
    const result = await pay.listTickets({
      search: req.query.search,
      status: pay.TICKET_STATUSES.includes(req.query.status) ? req.query.status : null,
      priority: pay.TICKET_PRIORITIES.includes(req.query.priority) ? req.query.priority : null,
      page: req.query.page,
      limit: req.query.limit,
    });
    return pageResult(res, "Tickets", result);
  } catch (error) {
    return fail(res, error, "Failed to load tickets");
  }
};

const getTicket = async (req, res) => {
  const id = idParam(req, res);
  if (!id) return undefined;
  try {
    const ticket = await pay.findTicketById(id);
    if (!ticket) return sendError(res, { statusCode: 404, message: "Ticket not found" });
    return sendSuccess(res, { message: "Ticket", data: ticket });
  } catch (error) {
    return fail(res, error, "Failed to load ticket");
  }
};

const editTicket = async (req, res) => {
  const id = idParam(req, res);
  if (!id) return undefined;
  const body = req.body || {};
  const errors = {};
  const status = opt(body, "status");
  const priority = opt(body, "priority");
  const response = opt(body, "admin_response");
  if (status !== undefined && !pay.TICKET_STATUSES.includes(status)) errors.status = "Choose a valid status";
  if (priority !== undefined && !pay.TICKET_PRIORITIES.includes(priority)) errors.priority = "Choose a valid priority";
  if (response && response.length > 5000) errors.admin_response = "Response is too long";
  if (Object.keys(errors).length) return invalid(res, errors);
  try {
    if (!(await pay.updateTicket(id, { status, priority, adminResponse: response }))) {
      return sendError(res, { statusCode: 404, message: "Ticket not found" });
    }
    return sendSuccess(res, { message: "Ticket updated", data: await pay.findTicketById(id) });
  } catch (error) {
    return fail(res, error, "Failed to update ticket");
  }
};

/* ---------------- users (create / edit / delete / overview) ---------------- */

const readUser = (body, partial) => {
  const errors = {};
  const pick = (key) => (partial ? opt(body, key) : str(body[key]));
  const userType = pick("user_type");
  const fields = {
    branchId: partial ? optId(body, "branch_id") : Number(body.branch_id) || null,
    name: pick("name"),
    email: pick("email")?.toLowerCase(),
    phone: pick("phone"),
    role: userType === undefined || userType === "" ? undefined : userType === "administrator" ? "manager" : userType === "standard" ? "staff" : userType === "owner" ? "owner" : "invalid",
    isActive: has(body, "is_active") ? bool(body.is_active) : partial ? undefined : true,
    smsAlerts: has(body, "sms_alerts") ? bool(body.sms_alerts) : partial ? undefined : false,
    passwordExpiryDays: has(body, "password_expiry_days")
      ? body.password_expiry_days === null || body.password_expiry_days === ""
        ? null
        : Number(body.password_expiry_days)
      : undefined,
    unlock: has(body, "unlock") ? bool(body.unlock) : undefined,
  };
  const password = has(body, "password") ? String(body.password || "") : "";
  const confirmPassword = has(body, "confirm_password") ? String(body.confirm_password || "") : null;
  if (!partial && !fields.role) fields.role = "staff";
  // A standalone business user ("owner") has no branch; team logins belong to a branch.
  if (!partial && fields.role !== "owner" && !fields.branchId) errors.branch_id = "Select a branch";
  if (partial && has(body, "branch_id") && fields.branchId === null) errors.branch_id = "Select a branch";
  if ((!partial || fields.name !== undefined) && !fields.name) errors.name = "Username is required";
  if ((!partial || fields.email !== undefined) && !EMAIL_RE.test(fields.email || "")) errors.email = "Enter a valid email";
  if (fields.role === "invalid") errors.user_type = "Choose Business User, Administrator or Standard User";
  if (!partial && password.length < 8) errors.password = "Password must be at least 8 characters";
  if (partial && password && password.length < 8) errors.password = "Password must be at least 8 characters";
  if (password && confirmPassword !== null && confirmPassword !== password) errors.confirm_password = "Passwords do not match";
  if (fields.passwordExpiryDays !== undefined && fields.passwordExpiryDays !== null) {
    if (!Number.isInteger(fields.passwordExpiryDays) || fields.passwordExpiryDays < 1 || fields.passwordExpiryDays > 365) {
      errors.password_expiry_days = "Expiry must be 1 to 365 days";
    }
  }
  if (!partial && fields.passwordExpiryDays === undefined) fields.passwordExpiryDays = null;
  return { fields, password, errors };
};

const addUser = async (req, res) => {
  const { fields, password, errors } = readUser(req.body || {}, false);
  if (Object.keys(errors).length) return invalid(res, errors);
  try {
    const created = await data.createPlatformUser({ ...fields, passwordHash: await bcrypt.hash(password, 10) }, req.superAdmin?.id ?? null);
    return sendSuccess(res, { statusCode: 201, message: "User created", data: created });
  } catch (error) {
    return fail(res, error, "Failed to create user");
  }
};

const editUser = async (req, res) => {
  const id = idParam(req, res);
  if (!id) return undefined;
  const { fields, password, errors } = readUser(req.body || {}, true);
  if (Object.keys(errors).length) return invalid(res, errors);
  try {
    const updated = await data.updatePlatformUser(id, { ...fields, passwordHash: password ? await bcrypt.hash(password, 10) : undefined });
    if (!updated) return sendError(res, { statusCode: 404, message: "User not found" });
    return sendSuccess(res, { message: "User updated", data: updated });
  } catch (error) {
    return fail(res, error, "Failed to update user");
  }
};

const removeUser = async (req, res) => {
  const id = idParam(req, res);
  if (!id) return undefined;
  try {
    if (!(await data.deletePlatformUser(id))) return sendError(res, { statusCode: 404, message: "User not found" });
    return sendSuccess(res, { message: "User deleted", data: {} });
  } catch (error) {
    return fail(res, error, "Failed to delete user");
  }
};

/** Approve or reject a self-registered account: { action: "approve" | "reject", reason? }. */
const reviewUser = async (req, res) => {
  const id = idParam(req, res);
  if (!id) return undefined;
  const action = str(req.body?.action);
  if (!["approve", "reject"].includes(action)) {
    return sendError(res, { statusCode: 400, message: "action must be approve or reject" });
  }
  const reason = str(req.body?.reason).slice(0, 500);
  try {
    const user = await data.setUserApproval(id, { approve: action === "approve", reason, reviewerId: req.superAdmin?.id ?? null });
    if (!user) return sendError(res, { statusCode: 404, message: "User not found" });
    notifyAccountReview({ email: user.email, name: user.name, approved: action === "approve", reason });
    return sendSuccess(res, {
      message: action === "approve" ? `${user.name} approved` : `${user.name} rejected`,
      data: { id: user.id, approval_status: user.approval_status },
    });
  } catch (error) {
    return fail(res, error, "Failed to update the account");
  }
};

const userOverview = async (req, res) => {
  try {
    return sendSuccess(res, { message: "User overview", data: await data.getUserOverview() });
  } catch (error) {
    return fail(res, error, "Failed to load user overview");
  }
};

/* ---------------- reports ---------------- */

const reportOverview = async (req, res) => {
  try {
    return sendSuccess(res, {
      message: "Report",
      data: await data.getReportOverview({ range: str(req.query.range), distribution: str(req.query.distribution) }),
    });
  } catch (error) {
    return fail(res, error, "Failed to load report");
  }
};

const reportActivity = async (req, res) => {
  try {
    return sendSuccess(res, { message: "Activity", data: await data.getReportActivity({ range: str(req.query.range) }) });
  } catch (error) {
    return fail(res, error, "Failed to load activity");
  }
};

module.exports = {
  PRIVATE_UPLOADS,
  getPlatformSettings,
  updatePlatformSettings,
  getAdmins,
  addAdmin,
  editAdmin,
  removeAdmin,
  getDevices,
  addDevice,
  editDevice,
  removeDevice,
  getLicenses,
  getCompanyAssignables,
  assignLicense,
  generateKeys,
  editLicense,
  renewLicense,
  expireLicense,
  removeLicense,
  getPayments,
  addPayment,
  editPayment,
  reviewPayment,
  removePayment,
  downloadAttachment,
  getTickets,
  getTicket,
  editTicket,
  addUser,
  editUser,
  removeUser,
  reviewUser,
  userOverview,
  reportOverview,
  reportActivity,
};
