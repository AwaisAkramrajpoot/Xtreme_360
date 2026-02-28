const bcrypt = require("bcryptjs");
const jwt = require("jsonwebtoken");
const crypto = require("crypto");
const {
  createUser,
  findUserByIdentifier,
  findUserByEmailOrPhone,
  setRecoveryOtpByUserId,
  updatePasswordByUserId,
} = require("../models/userModel");
const { sendSuccess, sendError } = require("../utils/response");
const { sendAccountCreatedEmail, sendOtpEmail } = require("../services/emailService");

const signToken = (user) => {
  return jwt.sign(
    {
      id: user.id,
      email: user.email || null,
      phone: user.phone || null,
      name: user.name,
    },
    process.env.JWT_SECRET,
    { expiresIn: "7d" }
  );
};

const normalizePhone = (value) => value.replace(/[^\d+]/g, "");
const isEmail = (value) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);
const isPhone = (value) => /^[+]?[0-9]{7,15}$/.test(value);
const generatePublicId = () => crypto.randomBytes(12).toString("hex");
const generateOtp = () => String(Math.floor(1000 + Math.random() * 9000));

const register = async (req, res) => {
  try {
    const payload = req.body.user || req.body;
    const businessCategory = (payload.business_category || payload.businessCategory || "").trim();
    const businessType = (payload.business_type || payload.businessType || "").trim();
    const name = (payload.name || "").trim();
    const emailOrPhone = (payload.email_or_phone || payload.emailOrPhone || "").trim();
    const explicitEmail = (payload.email || "").trim().toLowerCase();
    const explicitPhone = normalizePhone((payload.phone || "").trim());
    const password = (payload.password || "").trim();
    const confirmPassword = (payload.confirm_password || payload.confirmPassword || "").trim();

    if (!businessCategory || !businessType || !name || !password || !confirmPassword) {
      return sendError(res, {
        statusCode: 400,
        message:
          "business_category, business_type, name, password and confirm_password are required",
      });
    }

    if (password.length < 6) {
      return sendError(res, { statusCode: 400, message: "Password must be at least 6 characters" });
    }

    if (password !== confirmPassword) {
      return sendError(res, { statusCode: 400, message: "Passwords do not match" });
    }

    let email = null;
    let phone = null;

    if (explicitEmail) {
      if (!isEmail(explicitEmail)) {
        return sendError(res, { statusCode: 400, message: "Invalid email format" });
      }
      email = explicitEmail;
    }

    if (explicitPhone) {
      if (!isPhone(explicitPhone)) {
        return sendError(res, { statusCode: 400, message: "Invalid phone format" });
      }
      phone = explicitPhone;
    }

    if (!email && !phone) {
      if (!emailOrPhone) {
        return sendError(res, { statusCode: 400, message: "email_or_phone is required" });
      }

      if (isEmail(emailOrPhone)) {
        email = emailOrPhone.toLowerCase();
      } else {
        const normalizedPhone = normalizePhone(emailOrPhone);
        if (!isPhone(normalizedPhone)) {
          return sendError(res, { statusCode: 400, message: "Invalid email or phone format" });
        }
        phone = normalizedPhone;
      }
    }

    const existing = await findUserByEmailOrPhone({ email, phone });
    if (existing) {
      return sendError(res, { statusCode: 409, message: "Email or phone already registered" });
    }

    const passwordHash = await bcrypt.hash(password, 10);
    const user = await createUser({
      publicId: generatePublicId(),
      name,
      email,
      phone,
      passwordHash,
      businessType,
      businessCategory,
    });

    if (user.email) {
      try {
        await sendAccountCreatedEmail({ email: user.email, name: user.name });
      } catch (mailError) {
        console.error("Failed to send account creation email:", mailError.message);
      }
    }

    return res.status(201).json({
      message: "User registered successfully",
      user: {
        id: String(user.public_id || user.id),
        name: user.name,
        email: user.email,
        phone: user.phone,
        business_type: user.business_type,
        business_category: user.business_category,
      },
    });
  } catch (error) {
    return sendError(res, { statusCode: 500, message: error.message || "Failed to register" });
  }
};

const login = async (req, res) => {
  try {
    const identifierRaw = (
      req.body.username ||
      req.body.email_or_phone ||
      req.body.email ||
      req.body.phone ||
      ""
    ).trim();
    const password = req.body.password || "";

    if (!identifierRaw || !password) {
      return sendError(res, { statusCode: 400, message: "email/phone and password are required" });
    }

    const identifier = isEmail(identifierRaw) ? identifierRaw.toLowerCase() : normalizePhone(identifierRaw);
    const user = await findUserByIdentifier(identifier);
    if (!user) {
      return sendError(res, { statusCode: 401, message: "Invalid credentials" });
    }

    const isMatch = await bcrypt.compare(password, user.password_hash);
    if (!isMatch) {
      return sendError(res, { statusCode: 401, message: "Invalid credentials" });
    }

    const accessToken = signToken(user);

    return sendSuccess(res, {
      message: "Login successful",
      data: {
        access_token: accessToken,
      },
    });
  } catch (error) {
    return sendError(res, { statusCode: 500, message: error.message || "Failed to login" });
  }
};

const forgotPassword = async (req, res) => {
  try {
    const identifierRaw = (req.body.email || req.body.email_or_phone || "").trim();
    if (!identifierRaw) {
      return sendError(res, { statusCode: 400, message: "email is required" });
    }

    const identifier = isEmail(identifierRaw) ? identifierRaw.toLowerCase() : normalizePhone(identifierRaw);
    const user = await findUserByIdentifier(identifier);
    if (!user) {
      return sendError(res, { statusCode: 404, message: "User not found" });
    }

    if (!user.email) {
      return sendError(res, { statusCode: 400, message: "No email found for this account" });
    }

    const otp = generateOtp();
    const otpExpiresAt = new Date(Date.now() + 10 * 60 * 1000);
    await setRecoveryOtpByUserId({ userId: user.id, otp, otpExpiresAt });
    await sendOtpEmail({ email: user.email, otp, purpose: "reset" });

    return sendSuccess(res, {
      message: "OTP sent to email",
      data: { email: user.email },
    });
  } catch (error) {
    return sendError(res, { statusCode: 500, message: error.message || "Failed to send OTP" });
  }
};

const verifyOtp = async (req, res) => {
  try {
    const identifierRaw = (req.body.email || req.body.email_or_phone || "").trim();
    const otp = (req.body.otp || "").trim();
    if (!identifierRaw || !otp) {
      return sendError(res, { statusCode: 400, message: "email and otp are required" });
    }

    const identifier = isEmail(identifierRaw) ? identifierRaw.toLowerCase() : normalizePhone(identifierRaw);
    const user = await findUserByIdentifier(identifier);
    if (!user) {
      return sendError(res, { statusCode: 404, message: "User not found" });
    }

    if (!user.recovery_otp || user.recovery_otp !== otp) {
      return sendError(res, { statusCode: 400, message: "Invalid OTP" });
    }
    if (!user.recovery_otp_expires_at || new Date(user.recovery_otp_expires_at) < new Date()) {
      return sendError(res, { statusCode: 400, message: "OTP has expired" });
    }

    const accessToken = signToken(user);
    return sendSuccess(res, {
      message: "OTP verified successfully",
      data: {
        access_token: accessToken,
      },
    });
  } catch (error) {
    return sendError(res, { statusCode: 500, message: error.message || "Failed to verify OTP" });
  }
};

const resetPassword = async (req, res) => {
  try {
    const identifierRaw = (req.body.email || req.body.email_or_phone || "").trim();
    const newPassword = (req.body.new_password || "").trim();
    const confirmPassword = (req.body.confirm_password || "").trim();
    if (!identifierRaw || !newPassword || !confirmPassword) {
      return sendError(res, {
        statusCode: 400,
        message: "email, new_password and confirm_password are required",
      });
    }
    if (newPassword.length < 6) {
      return sendError(res, { statusCode: 400, message: "Password must be at least 6 characters" });
    }
    if (newPassword !== confirmPassword) {
      return sendError(res, { statusCode: 400, message: "Passwords do not match" });
    }

    const identifier = isEmail(identifierRaw) ? identifierRaw.toLowerCase() : normalizePhone(identifierRaw);
    const user = await findUserByIdentifier(identifier);
    if (!user) {
      return sendError(res, { statusCode: 404, message: "User not found" });
    }
    if (!user.recovery_otp || !user.recovery_otp_expires_at || new Date(user.recovery_otp_expires_at) < new Date()) {
      return sendError(res, { statusCode: 400, message: "Verify OTP first" });
    }

    const isSamePassword = await bcrypt.compare(newPassword, user.password_hash);
    if (isSamePassword) {
      return sendError(res, { statusCode: 400, message: "New password must be different from old password" });
    }

    const passwordHash = await bcrypt.hash(newPassword, 10);
    await updatePasswordByUserId({ userId: user.id, passwordHash });

    return sendSuccess(res, {
      message: "Password reset successfully",
      data: {},
    });
  } catch (error) {
    return sendError(res, { statusCode: 500, message: error.message || "Failed to reset password" });
  }
};

module.exports = {
  register,
  login,
  forgotPassword,
  verifyOtp,
  resetPassword,
};
