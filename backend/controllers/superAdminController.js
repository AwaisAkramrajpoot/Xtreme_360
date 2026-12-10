const fs = require("fs");
const path = require("path");
const bcrypt = require("bcryptjs");
const {
  verifySuperAdminCredentials,
  createSession,
  revokeSession,
  revokeAllSessions,
  listSessions,
} = require("../models/superAdminModel");
const data = require("../models/superAdminDataModel");
const { signSuperAdminToken, TOKEN_TTL_SECONDS } = require("../utils/superAdminToken");
const { createLoginRateLimiter } = require("../utils/loginRateLimiter");
const { getSettings, recordSecurityEvent } = require("../models/platformModel");
const { sendSuccess, sendError } = require("../utils/response");

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const BRANCH_STATUSES = ["active", "inactive"];
// Failed-attempt limit follows Settings › Account Lockout Threshold.
const loginLimiter = createLoginRateLimiter({ maxFailures: 5, windowMs: 15 * 60 * 1000 });

const str = (value) => (value === undefined || value === null ? "" : String(value).trim());
/** Trimmed value, or undefined when the field was not sent (for partial updates). */
const opt = (body, key) => (Object.prototype.hasOwnProperty.call(body, key) ? str(body[key]) : undefined);

const absoluteUrl = (req, filePath) => {
  if (!filePath) return null;
  if (/^https?:\/\//.test(filePath)) return filePath;
  const base = process.env.FILE_BASE_URL || `${req.protocol}://${req.get("host")}`;
  return `${base}${filePath}`;
};

const fail = (res, error, fallback) =>
  sendError(res, { statusCode: error.statusCode || 500, message: error.message || fallback });

const validationError = (res, errors) =>
  sendError(res, { statusCode: 400, message: Object.values(errors)[0], data: { errors } });

const idParam = (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    sendError(res, { statusCode: 400, message: "Invalid id" });
    return null;
  }
  return id;
};

const pageResult = (res, message, result, mapRow = (r) => r) =>
  sendSuccess(res, {
    message,
    data: {
      items: result.rows.map(mapRow),
      total: result.total,
      page: result.page,
      limit: result.limit,
      pages: Math.max(1, Math.ceil(result.total / result.limit)),
      summary: result.summary,
    },
  });

/* ---------------- auth ---------------- */

const login = async (req, res) => {
  const email = str(req.body?.email).toLowerCase();
  const password = String(req.body?.password || "");
  if (!email || !password) {
    return validationError(res, {
      ...(email ? {} : { email: "Email is required" }),
      ...(password ? {} : { password: "Password is required" }),
    });
  }

  const key = `${req.ip}|${email}`;
  const { auth } = await getSettings().catch(() => ({ auth: { lockout_threshold: 5 } }));
  const wait = loginLimiter.retryAfter(key, auth.lockout_threshold);
  if (wait > 0) {
    res.set("Retry-After", String(wait));
    return sendError(res, {
      statusCode: 429,
      message: `Too many failed attempts. Try again in ${Math.ceil(wait / 60)} minute(s).`,
    });
  }

  try {
    const account = await verifySuperAdminCredentials({ email, password });
    if (!account) {
      loginLimiter.fail(key);
      await recordSecurityEvent({ type: "super_admin_failed_login", email, ip: req.ip, detail: "Super Admin sign-in failed" });
      return sendError(res, { statusCode: 401, message: "Invalid email or password" });
    }
    loginLimiter.reset(key);
    const sessionId = await createSession({
      superAdminId: account.id,
      ttlSeconds: TOKEN_TTL_SECONDS,
      ip: req.ip,
      userAgent: req.get("user-agent"),
    });
    const token = signSuperAdminToken({ superAdminId: account.id, sessionId });
    return sendSuccess(res, {
      message: "Signed in",
      data: {
        access_token: token,
        expires_in: TOKEN_TTL_SECONDS,
        admin: { id: account.id, email: account.email, name: account.name },
      },
    });
  } catch (error) {
    return fail(res, error, "Failed to sign in");
  }
};

const me = (req, res) =>
  sendSuccess(res, {
    message: "Signed in",
    data: {
      admin: { id: req.superAdmin.id, email: req.superAdmin.email, name: req.superAdmin.name, is_primary: Boolean(req.superAdmin.isPrimary) },
    },
  });

const logout = async (req, res) => {
  try {
    await revokeSession({ sessionId: req.superAdmin.sessionId, superAdminId: req.superAdmin.id });
    return sendSuccess(res, { message: "Signed out", data: {} });
  } catch (error) {
    return fail(res, error, "Failed to sign out");
  }
};

const logoutAll = async (req, res) => {
  try {
    await revokeAllSessions(req.superAdmin.id);
    return sendSuccess(res, { message: "Signed out of every session", data: {} });
  } catch (error) {
    return fail(res, error, "Failed to sign out");
  }
};

const sessions = async (req, res) => {
  try {
    const rows = await listSessions(req.superAdmin.id);
    return sendSuccess(res, {
      message: "Sessions",
      data: rows.map((s) => ({ ...s, current: s.id === req.superAdmin.sessionId })),
    });
  } catch (error) {
    return fail(res, error, "Failed to load sessions");
  }
};

const revokeOneSession = async (req, res) => {
  try {
    const ok = await revokeSession({ sessionId: String(req.params.sessionId || ""), superAdminId: req.superAdmin.id });
    if (!ok) return sendError(res, { statusCode: 404, message: "Session not found" });
    return sendSuccess(res, { message: "Session signed out", data: {} });
  } catch (error) {
    return fail(res, error, "Failed to sign out session");
  }
};

/* ---------------- dashboard ---------------- */

const dashboard = async (req, res) => {
  try {
    const { license } = await getSettings();
    return sendSuccess(res, { message: "Dashboard", data: await data.getDashboard({ warningDays: license.expiry_warning_days }) });
  } catch (error) {
    return fail(res, error, "Failed to load dashboard");
  }
};

/* ---------------- companies ---------------- */

const mapCompany = (req) => (row) => ({ ...row, business_logo: absoluteUrl(req, row.business_logo) });

const listCompanies = async (req, res) => {
  try {
    const status = str(req.query.status);
    const result = await data.listCompanies({
      search: req.query.search,
      status: ["active", "blocked", "unverified"].includes(status) ? status : null,
      page: req.query.page,
      limit: req.query.limit,
    });
    return pageResult(res, "Companies", result, mapCompany(req));
  } catch (error) {
    return fail(res, error, "Failed to load companies");
  }
};

const companyOptions = async (req, res) => {
  try {
    const result = await data.listCompanies({ page: 1, limit: 100, search: req.query.search });
    return sendSuccess(res, { message: "Companies", data: result.rows.map((r) => ({ id: r.id, name: r.name })) });
  } catch (error) {
    return fail(res, error, "Failed to load companies");
  }
};

const readCompanyFields = (body, { partial }) => {
  const pick = (key) => (partial ? opt(body, key) : str(body[key]));
  const fields = {
    name: pick("name"),
    email: pick("email")?.toLowerCase(),
    mobileNumber: pick("mobile_number"),
    address: pick("address"),
    website: pick("website"),
    description: pick("description"),
    type: pick("type"),
    category: pick("category"),
  };
  const errors = {};
  const check = (key, label) => {
    if (!partial || fields[key] !== undefined) if (!fields[key]) errors[key] = `${label} is required`;
  };
  check("name", "Business name");
  check("email", "Email");
  check("mobileNumber", "Number");
  check("address", "Business address");
  if (fields.email && !EMAIL_RE.test(fields.email)) errors.email = "Enter a valid email";
  if (fields.mobileNumber && fields.mobileNumber.length > 20) errors.mobileNumber = "Number is too long";
  if (fields.website && !/^https?:\/\/\S+\.\S+/i.test(fields.website)) errors.website = "Website must start with http:// or https://";
  if (!partial) {
    fields.type = fields.type || "Retail";
    fields.category = fields.category || "Other";
    fields.description = fields.description || "";
  }
  return { fields, errors };
};

const createCompany = async (req, res) => {
  try {
    const body = req.body || {};
    const { fields, errors } = readCompanyFields(body, { partial: false });
    const ownerName = str(body.owner_name);
    const ownerEmail = str(body.owner_email).toLowerCase();
    const ownerPassword = String(body.owner_password || "");
    if (!ownerName) errors.owner_name = "Owner name is required";
    if (!EMAIL_RE.test(ownerEmail)) errors.owner_email = "Enter the owner's login email";
    if (ownerPassword && ownerPassword.length < 8) errors.owner_password = "Password must be at least 8 characters";
    if (Object.keys(errors).length) return validationError(res, errors);

    const created = await data.createCompany({
      company: { ...fields, logo: req.file ? `/uploads/business/${req.file.filename}` : null },
      owner: {
        name: ownerName,
        email: ownerEmail,
        passwordHash: ownerPassword ? await bcrypt.hash(ownerPassword, 10) : null,
      },
    });
    const company = await data.findCompanyById(created.id);
    return sendSuccess(res, {
      statusCode: 201,
      message: created.ownerCreated
        ? "Company created with a new owner login"
        : "Company created for the existing owner account",
      data: mapCompany(req)(company),
    });
  } catch (error) {
    return fail(res, error, "Failed to create company");
  }
};

const updateCompany = async (req, res) => {
  const id = idParam(req, res);
  if (!id) return undefined;
  try {
    const body = req.body || {};
    const { fields, errors } = readCompanyFields(body, { partial: true });
    if (Object.keys(errors).length) return validationError(res, errors);
    if (req.file) fields.logo = `/uploads/business/${req.file.filename}`;
    else if (str(body.remove_logo) === "true") fields.logo = null;
    const updated = await data.updateCompany(id, fields);
    if (!updated) return sendError(res, { statusCode: 404, message: "Company not found" });
    return sendSuccess(res, { message: "Company updated", data: mapCompany(req)(await data.findCompanyById(id)) });
  } catch (error) {
    return fail(res, error, "Failed to update company");
  }
};

const setCompanyStatus = async (req, res) => {
  const id = idParam(req, res);
  if (!id) return undefined;
  if (typeof req.body?.blocked !== "boolean") {
    return sendError(res, { statusCode: 400, message: "blocked must be true or false" });
  }
  try {
    const updated = await data.setCompanyBlocked(id, req.body.blocked);
    if (!updated) return sendError(res, { statusCode: 404, message: "Company not found" });
    return sendSuccess(res, {
      message: req.body.blocked ? "Company blocked" : "Company unblocked",
      data: mapCompany(req)(await data.findCompanyById(id)),
    });
  } catch (error) {
    return fail(res, error, "Failed to update company status");
  }
};

const deleteCompany = async (req, res) => {
  const id = idParam(req, res);
  if (!id) return undefined;
  try {
    const result = await data.deleteCompany(id);
    if (!result) return sendError(res, { statusCode: 404, message: "Company not found" });
    for (const file of result.receipts || []) {
      fs.unlink(path.join(__dirname, "..", "uploads_private", "payments", path.basename(file)), () => undefined);
    }
    return sendSuccess(res, {
      message: result.removedAccount ? "Company, owner login and team deleted" : "Company deleted",
      data: { removedAccount: result.removedAccount },
    });
  } catch (error) {
    return fail(res, error, "Failed to delete company");
  }
};

/* ---------------- branches ---------------- */

const mapBranch = (req) => (row) => ({ ...row, logo: absoluteUrl(req, row.logo) });

const listBranches = async (req, res) => {
  try {
    const status = str(req.query.status);
    const result = await data.listBranches({
      search: req.query.search,
      companyId: Number(req.query.company_id) || null,
      status: BRANCH_STATUSES.includes(status) ? status : null,
      page: req.query.page,
      limit: req.query.limit,
    });
    return pageResult(res, "Branches", result, mapBranch(req));
  } catch (error) {
    return fail(res, error, "Failed to load branches");
  }
};

const readBranchFields = (body, { partial }) => {
  const pick = (key) => (partial ? opt(body, key) : str(body[key]));
  const companyRaw = partial ? opt(body, "company_id") : str(body.company_id);
  const fields = {
    businessId: companyRaw === undefined ? undefined : Number(companyRaw) || 0,
    code: pick("code"),
    name: pick("name"),
    address: pick("address"),
    city: pick("city"),
    phone: pick("phone"),
    status: pick("status")?.toLowerCase(),
  };
  const errors = {};
  if (!partial || fields.businessId !== undefined) if (!fields.businessId) errors.company_id = "Select a company";
  const required = { code: "Branch code", name: "Branch name", address: "Branch address", city: "City", phone: "Phone number" };
  for (const [key, label] of Object.entries(required)) {
    if (!partial || fields[key] !== undefined) if (!fields[key]) errors[key] = `${label} is required`;
  }
  if (fields.code && fields.code.length > 40) errors.code = "Branch code is too long";
  if (fields.phone && fields.phone.length > 30) errors.phone = "Phone number is too long";
  if (!partial) fields.status = fields.status || "active";
  if (fields.status !== undefined && !BRANCH_STATUSES.includes(fields.status)) errors.status = "Status must be active or inactive";
  return { fields, errors };
};

const createBranch = async (req, res) => {
  try {
    const { fields, errors } = readBranchFields(req.body || {}, { partial: false });
    if (Object.keys(errors).length) return validationError(res, errors);
    if (!(await data.companyExists(fields.businessId))) return validationError(res, { company_id: "Company not found" });
    const created = await data.createBranch({ ...fields, logo: req.file ? `/uploads/branches/${req.file.filename}` : null });
    return sendSuccess(res, {
      statusCode: 201,
      message: "Branch created",
      data: mapBranch(req)(await data.findBranchById(created.id)),
    });
  } catch (error) {
    return fail(res, error, "Failed to create branch");
  }
};

const updateBranch = async (req, res) => {
  const id = idParam(req, res);
  if (!id) return undefined;
  try {
    const body = req.body || {};
    const { fields, errors } = readBranchFields(body, { partial: true });
    if (Object.keys(errors).length) return validationError(res, errors);
    if (fields.businessId && !(await data.companyExists(fields.businessId))) {
      return validationError(res, { company_id: "Company not found" });
    }
    if (req.file) fields.logo = `/uploads/branches/${req.file.filename}`;
    else if (str(body.remove_logo) === "true") fields.logo = null;
    const updated = await data.updateBranch(id, fields);
    if (!updated) return sendError(res, { statusCode: 404, message: "Branch not found" });
    return sendSuccess(res, { message: "Branch updated", data: mapBranch(req)(await data.findBranchById(id)) });
  } catch (error) {
    return fail(res, error, "Failed to update branch");
  }
};

const deleteBranch = async (req, res) => {
  const id = idParam(req, res);
  if (!id) return undefined;
  try {
    if (!(await data.deleteBranch(id))) return sendError(res, { statusCode: 404, message: "Branch not found" });
    return sendSuccess(res, { message: "Branch deleted", data: {} });
  } catch (error) {
    return fail(res, error, "Failed to delete branch");
  }
};

/* ---------------- users ---------------- */

const listUsers = async (req, res) => {
  try {
    const role = str(req.query.role);
    const status = str(req.query.status);
    const result = await data.listUsers({
      search: req.query.search,
      role: ["owner", "manager", "staff"].includes(role) ? role : null,
      status: ["active", "inactive", "blocked", "unverified", "pending", "rejected"].includes(status) ? status : null,
      page: req.query.page,
      limit: req.query.limit,
    });
    return pageResult(res, "Users", result);
  } catch (error) {
    return fail(res, error, "Failed to load users");
  }
};

const setUserStatus = async (req, res) => {
  const id = idParam(req, res);
  if (!id) return undefined;
  if (typeof req.body?.blocked !== "boolean") {
    return sendError(res, { statusCode: 400, message: "blocked must be true or false" });
  }
  try {
    if (!(await data.setUserBlocked(id, req.body.blocked))) {
      return sendError(res, { statusCode: 404, message: "User not found" });
    }
    return sendSuccess(res, { message: req.body.blocked ? "User blocked" : "User unblocked", data: {} });
  } catch (error) {
    return fail(res, error, "Failed to update user");
  }
};

const verifyUser = async (req, res) => {
  const id = idParam(req, res);
  if (!id) return undefined;
  try {
    if (!(await data.verifyUser(id))) return sendError(res, { statusCode: 404, message: "User not found" });
    return sendSuccess(res, { message: "User verified", data: {} });
  } catch (error) {
    return fail(res, error, "Failed to verify user");
  }
};

module.exports = {
  login,
  me,
  logout,
  logoutAll,
  sessions,
  revokeOneSession,
  dashboard,
  listCompanies,
  companyOptions,
  createCompany,
  updateCompany,
  setCompanyStatus,
  deleteCompany,
  listBranches,
  createBranch,
  updateBranch,
  deleteBranch,
  listUsers,
  setUserStatus,
  verifyUser,
};
