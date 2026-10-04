const express = require("express");
const bcrypt = require("bcryptjs");
const authMiddleware = require("../middleware/authMiddleware");
const { findTeam, createTeamMember, updateTeamMember, deleteTeamMember, findUserByEmail, findUserByPhone } = require("../models/userModel");
const { sendAccountCreatedEmail } = require("../services/emailService");
const { sendSuccess, sendError } = require("../utils/response");

/** Team management — owner only (enforced by authMiddleware permission rules). */
const router = express.Router();

const MEMBER_ROLES = ["manager", "staff"];
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const ownerOf = (req) => String(req.user?.id || "");

router.get("/", authMiddleware, async (req, res) => {
  try {
    return sendSuccess(res, { message: "Team fetched", data: await findTeam(ownerOf(req)) });
  } catch (error) {
    return sendError(res, { statusCode: 500, message: error.message || "Failed to load team" });
  }
});

router.post("/", authMiddleware, async (req, res) => {
  try {
    const name = String(req.body?.name || "").trim();
    const email = String(req.body?.email || "").trim().toLowerCase();
    const phone = String(req.body?.phone || "").trim().replace(/[^\d+]/g, "");
    const password = String(req.body?.password || "");
    const role = String(req.body?.role || "").trim();

    const errors = {};
    if (!name) errors.name = "Name is required";
    if (!EMAIL_RE.test(email)) errors.email = "Enter a valid email";
    if (password.length < 8) errors.password = "Password must be at least 8 characters";
    if (!MEMBER_ROLES.includes(role)) errors.role = "Choose manager or staff";
    if (Object.keys(errors).length) {
      return sendError(res, { statusCode: 400, message: Object.values(errors)[0], data: { errors } });
    }
    if (await findUserByEmail(email)) {
      return sendError(res, { statusCode: 409, message: "An account with this email already exists", data: { errors: { email: "Already in use" } } });
    }
    if (phone && (await findUserByPhone(phone))) {
      return sendError(res, { statusCode: 409, message: "This phone number is already in use", data: { errors: { phone: "Already in use" } } });
    }

    const member = await createTeamMember({
      ownerUserId: ownerOf(req),
      name,
      email,
      phone,
      passwordHash: await bcrypt.hash(password, 10),
      role,
    });
    sendAccountCreatedEmail({ email, name }).catch(() => undefined); // best effort
    return sendSuccess(res, { statusCode: 201, message: `${name} added as ${role}`, data: member });
  } catch (error) {
    return sendError(res, { statusCode: 500, message: error.message || "Failed to add team member" });
  }
});

router.patch("/:memberId", authMiddleware, async (req, res) => {
  try {
    const role = req.body?.role === undefined ? undefined : String(req.body.role);
    if (role !== undefined && !MEMBER_ROLES.includes(role)) {
      return sendError(res, { statusCode: 400, message: "Choose manager or staff" });
    }
    const isActive = typeof req.body?.is_active === "boolean" ? req.body.is_active : undefined;
    const name = req.body?.name === undefined ? undefined : String(req.body.name).trim();
    if (name !== undefined && !name) return sendError(res, { statusCode: 400, message: "Name is required" });

    const member = await updateTeamMember({ ownerUserId: ownerOf(req), memberUserId: req.params.memberId, role, isActive, name });
    if (!member) return sendError(res, { statusCode: 404, message: "Team member not found" });
    return sendSuccess(res, { message: "Team member updated", data: member });
  } catch (error) {
    return sendError(res, { statusCode: 500, message: error.message || "Failed to update team member" });
  }
});

router.delete("/:memberId", authMiddleware, async (req, res) => {
  try {
    if (!(await deleteTeamMember({ ownerUserId: ownerOf(req), memberUserId: req.params.memberId }))) {
      return sendError(res, { statusCode: 404, message: "Team member not found" });
    }
    return sendSuccess(res, { message: "Team member removed", data: {} });
  } catch (error) {
    return sendError(res, { statusCode: 500, message: error.message || "Failed to remove team member" });
  }
});

module.exports = router;
