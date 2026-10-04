const bcrypt = require("bcryptjs");
const jwt = require("jsonwebtoken");
const {
  createUser,
  updateUnverifiedSignupByEmail,
  findUserByEmail,
  updateOtp,
  verifyUserByEmail,
  setResetAllowedByEmail,
  updatePasswordByEmail,
} = require("../models/userModel");
const { pool } = require("../config/db");
const { getSettings, recordSecurityEvent } = require("../models/platformModel");
const { accessProblem } = require("../utils/accountAccess");
const { notifySecurityAlert } = require("../services/notificationService");
const { sendSuccess, sendError } = require("../utils/response");
const { generateOtp, getOtpExpiry } = require("../utils/otp");
const { sendOtpEmail, sendAccountCreatedEmail } = require("../services/emailService");
const { addTokenToBlacklist } = require("../utils/tokenBlacklist");

const signToken = (user) =>
  jwt.sign(
    {
      id: user.user_id,
      email: user.email,
      name: user.name,
    },
    process.env.JWT_SECRET,
    { expiresIn: "7d" }
  );

const register = async (req, res) => {
  try {
    const payloadUser = req.body.user || req.body;
    const name = (payloadUser?.name || "").trim();
    const email = (
      payloadUser?.email ||
      payloadUser?.email_or_phone ||
      ""
    ).trim().toLowerCase();
    const password = payloadUser?.password || "";
    const confirmPassword = payloadUser?.confirm_password || payloadUser?.confirmPassword || "";
    const emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

    if (!name || !email || !password) {
      return sendError(res, { statusCode: 400, message: "name, email and password are required" });
    }
    if (!emailPattern.test(email)) {
      return sendError(res, { statusCode: 400, message: "Invalid email format" });
    }
    if (password.length < 6) {
      return sendError(res, { statusCode: 400, message: "Password must be at least 6 characters" });
    }
    if (confirmPassword && password !== confirmPassword) {
      return sendError(res, { statusCode: 400, message: "Passwords do not match" });
    }

    const existing = await findUserByEmail(email);
    const passwordHash = await bcrypt.hash(password, 10);
    const otpCode = generateOtp();
    const otpExpiresAt = getOtpExpiry(10);

    if (existing) {
      if (existing.is_verified) {
        return sendError(res, { statusCode: 409, message: "Email already registered" });
      }

      await updateUnverifiedSignupByEmail({
        name,
        email,
        passwordHash,
        otpCode,
        otpExpiresAt,
      });
      await sendOtpEmail({ email, otp: otpCode, purpose: "verification" });

      return sendSuccess(res, {
        message: "Account exists but not verified. OTP sent to email",
        data: { email, approval_status: existing.approval_status || "approved" },
      });
    }

    await createUser({
      name,
      email,
      passwordHash,
      otpCode,
      otpExpiresAt,
    });
    await sendOtpEmail({ email, otp: otpCode, purpose: "verification" });

    // New self-registered accounts start as pending: after verifying their email they wait for
    // the Super Admin to approve them before they can sign in.
    return sendSuccess(res, {
      message: "Registered successfully. OTP sent to email",
      data: { email, approval_status: "pending" },
    });
  } catch (error) {
    return sendError(res, { statusCode: 500, message: error.message || "Failed to register" });
  }
};

const login = async (req, res) => {
  try {
    const email = (req.body.username || req.body.email || "").trim().toLowerCase();
    const password = req.body.password || "";

    if (!email || !password) {
      return sendError(res, { statusCode: 400, message: "username/email and password are required" });
    }

    const user = await findUserByEmail(email);
    if (!user) {
      await recordSecurityEvent({ type: "failed_login", email, ip: req.ip, detail: "Unknown email" });
      return sendError(res, { statusCode: 401, message: "Invalid credentials" });
    }

    // Lockout (Settings › Account Lockout Threshold): too many wrong passwords lock the account for 15 minutes.
    const { rows: lockRows } = await pool.query(
      `SELECT CEIL(EXTRACT(EPOCH FROM (locked_until - NOW())) / 60)::int AS minutes_left
       FROM users WHERE user_id = $1 AND locked_until > NOW()`,
      [user.user_id]
    );
    if (lockRows[0]) {
      await recordSecurityEvent({ type: "locked_login", email, userId: user.user_id, ip: req.ip, detail: "Sign-in while locked" });
      return sendError(res, {
        statusCode: 423,
        message: `Too many failed sign-in attempts. Try again in ${lockRows[0].minutes_left} minute(s).`,
      });
    }

    const isMatch = await bcrypt.compare(password, user.password_hash);
    if (!isMatch) {
      const { auth } = await getSettings();
      const { rows: failRows } = await pool.query(
        `UPDATE users SET
           failed_login_count = CASE WHEN COALESCE(failed_login_count, 0) + 1 >= $2 THEN 0 ELSE COALESCE(failed_login_count, 0) + 1 END,
           locked_until = CASE WHEN COALESCE(failed_login_count, 0) + 1 >= $2 THEN NOW() + INTERVAL '15 minutes' ELSE locked_until END
         WHERE user_id = $1 RETURNING (locked_until > NOW()) AS locked`,
        [user.user_id, auth.lockout_threshold]
      );
      if (failRows[0]?.locked) {
        await recordSecurityEvent({
          type: "account_locked",
          email,
          userId: user.user_id,
          ip: req.ip,
          detail: `Locked after ${auth.lockout_threshold} failed attempts`,
        });
        notifySecurityAlert({ email, detail: `Account locked after ${auth.lockout_threshold} failed sign-in attempts` });
      } else {
        await recordSecurityEvent({ type: "failed_login", email, userId: user.user_id, ip: req.ip, detail: "Wrong password" });
      }
      return sendError(res, { statusCode: 401, message: "Invalid credentials" });
    }
    await pool.query(`UPDATE users SET failed_login_count = 0, locked_until = NULL, last_seen_at = NOW() WHERE user_id = $1`, [user.user_id]);

    // Suspended, rejected, deactivated, unlicensed or expired password (same rules as authMiddleware).
    // A pending approval is reported after email verification, so new users verify their email first.
    const problem = await accessProblem(user.user_id, { atLogin: true, skipPending: !user.is_verified });
    if (problem) {
      if (problem.event) {
        await recordSecurityEvent({ type: problem.event, email, userId: user.user_id, ip: req.ip, detail: problem.message });
      }
      return sendError(res, { statusCode: problem.status, message: problem.message, data: problem.code ? { code: problem.code } : null });
    }

    if (!user.is_verified) {
      const otpCode = generateOtp();
      const otpExpiresAt = getOtpExpiry(10);
      await updateOtp({ email: user.email, otpCode, otpExpiresAt, otpPurpose: "verification" });
      await sendOtpEmail({ email: user.email, otp: otpCode, purpose: "verification" });

      return sendError(res, {
        statusCode: 401,
        message: "Account not verified. OTP sent to email",
      });
    }

    const accessToken = signToken(user);

    return sendSuccess(res, {
      message: "Login successful",
      data: {
        access_token: accessToken,
        approval_status: "approved",
      },
    });
  } catch (error) {
    return sendError(res, { statusCode: 500, message: error.message || "Failed to login" });
  }
};

const forgotPassword = async (req, res) => {
  try {
    const email = (req.body.email || "").trim().toLowerCase();
    if (!email) {
      return sendError(res, { statusCode: 400, message: "email is required" });
    }

    const user = await findUserByEmail(email);
    if (!user) {
      return sendError(res, { statusCode: 404, message: "User not found" });
    }

    const otpCode = generateOtp();
    const otpExpiresAt = getOtpExpiry(10);
    const otpPurpose = user.is_verified ? "reset" : "verification";

    await updateOtp({ email, otpCode, otpExpiresAt, otpPurpose });
    await sendOtpEmail({ email, otp: otpCode, purpose: otpPurpose === "reset" ? "reset" : "verification" });

    return sendSuccess(res, {
      message: "OTP sent to email",
      data: { email },
    });
  } catch (error) {
    return sendError(res, { statusCode: 500, message: error.message || "Failed to send OTP" });
  }
};

const verifyOtp = async (req, res) => {
  try {
    const email = (req.body.email || "").trim().toLowerCase();
    const otp = (req.body.otp || "").trim();

    if (!email || !otp) {
      return sendError(res, { statusCode: 400, message: "email and otp are required" });
    }

    const user = await findUserByEmail(email);
    if (!user) {
      return sendError(res, { statusCode: 404, message: "User not found" });
    }

    if (!user.otp_code || user.otp_code !== otp) {
      return sendError(res, { statusCode: 400, message: "Invalid OTP" });
    }

    if (!user.otp_expires_at || new Date(user.otp_expires_at) < new Date()) {
      return sendError(res, { statusCode: 400, message: "OTP has expired" });
    }

    let authUser = user;
    const isSignup = user.otp_purpose !== "reset";

    if (!isSignup) {
      await setResetAllowedByEmail({
        email,
        resetAllowedUntil: getOtpExpiry(10),
      });
    } else {
      authUser = await verifyUserByEmail(email);
      try {
        await sendAccountCreatedEmail({ email: authUser.email, name: authUser.name });
      } catch (mailError) {
        console.error("Failed to send account creation email:", mailError.message);
      }
    }

    // No session for accounts the Super Admin has not approved: a verified signup waits for
    // approval, and a password reset still works (it only needs reset_allowed_until).
    const problem = await accessProblem(authUser.user_id);
    if (problem) {
      if (isSignup && problem.code === "pending_approval") {
        return sendSuccess(res, {
          message: `Your account has been created successfully and is awaiting admin approval.`,
          data: { approval_status: "pending" },
        });
      }
      if (isSignup) {
        return sendError(res, { statusCode: problem.status, message: problem.message, data: problem.code ? { code: problem.code } : null });
      }
      return sendSuccess(res, { message: "OTP verified successfully", data: {} });
    }

    const accessToken = signToken(authUser);

    return sendSuccess(res, {
      message: "OTP verified successfully",
      data: {
        access_token: accessToken,
        approval_status: "approved",
      },
    });
  } catch (error) {
    return sendError(res, { statusCode: 500, message: error.message || "Failed to verify OTP" });
  }
};

const resetPassword = async (req, res) => {
  try {
    const email = (req.body.email || "").trim().toLowerCase();
    const newPassword = req.body.new_password || "";
    const confirmPassword = req.body.confirm_password || "";

    if (!email || !newPassword || !confirmPassword) {
      return sendError(res, {
        statusCode: 400,
        message: "email, new_password and confirm_password are required",
      });
    }
    if (newPassword !== confirmPassword) {
      return sendError(res, { statusCode: 400, message: "Passwords do not match" });
    }
    if (newPassword.length < 6) {
      return sendError(res, { statusCode: 400, message: "Password must be at least 6 characters" });
    }

    const user = await findUserByEmail(email);
    if (!user) {
      return sendError(res, { statusCode: 404, message: "User not found" });
    }

    if (!user.reset_allowed_until || new Date(user.reset_allowed_until) < new Date()) {
      return sendError(res, { statusCode: 400, message: "Verify OTP first" });
    }

    const passwordHash = await bcrypt.hash(newPassword, 10);
    await updatePasswordByEmail({ email, passwordHash });

    return sendSuccess(res, {
      message: "Password reset successfully",
      data: {},
    });
  } catch (error) {
    return sendError(res, { statusCode: 500, message: error.message || "Failed to reset password" });
  }
};

const logout = async (req, res) => {
  try {
    addTokenToBlacklist(req.token, req.user?.exp);
    return sendSuccess(res, {
      message: "Logout successful",
      data: {},
    });
  } catch (error) {
    return sendError(res, { statusCode: 500, message: error.message || "Failed to logout" });
  }
};

module.exports = {
  register,
  login,
  forgotPassword,
  verifyOtp,
  resetPassword,
  logout,
};
