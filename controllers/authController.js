const bcrypt = require("bcryptjs");
const jwt = require("jsonwebtoken");
const {
  createUser,
  findUserByEmail,
  updateOtp,
  verifyUserByEmail,
  updatePasswordByEmail,
} = require("../models/userModel");
const { sendSuccess, sendError } = require("../utils/response");
const { generateOtp, getOtpExpiry } = require("../utils/otp");
const { sendOtpEmail } = require("../services/emailService");

const signToken = (user) => {
  return jwt.sign(
    {
      id: user.id,
      email: user.email,
      name: user.name,
    },
    process.env.JWT_SECRET,
    { expiresIn: "7d" }
  );
};

const register = async (req, res) => {
  try {
    const payloadUser = req.body.user || req.body;
    const name = payloadUser?.name?.trim();
    const email = payloadUser?.email?.trim().toLowerCase();
    const password = payloadUser?.password;

    if (!name || !email || !password) {
      return sendError(res, { statusCode: 400, message: "name, email and password are required" });
    }

    const existing = await findUserByEmail(email);
    if (existing) {
      return sendError(res, { statusCode: 409, message: "Email already registered" });
    }

    const passwordHash = await bcrypt.hash(password, 10);
    const otpCode = generateOtp();
    const otpExpiresAt = getOtpExpiry(10);

    const user = await createUser({ name, email, passwordHash, otpCode, otpExpiresAt });
    await sendOtpEmail({ email, otp: otpCode, purpose: "verification" });

    return sendSuccess(res, {
      statusCode: 201,
      message: "Registered successfully. OTP sent to email",
      data: {
        id: user.id,
        email: user.email,
      },
    });
  } catch (error) {
    return sendError(res, { statusCode: 500, message: error.message || "Failed to register" });
  }
};

const login = async (req, res) => {
  try {
    const email = (req.body.username || req.body.email || "").trim().toLowerCase();
    const password = req.body.password;

    if (!email || !password) {
      return sendError(res, { statusCode: 400, message: "username/email and password are required" });
    }

    const user = await findUserByEmail(email);
    if (!user) {
      return sendError(res, { statusCode: 401, message: "Invalid credentials" });
    }

    const isMatch = await bcrypt.compare(password, user.password_hash);
    if (!isMatch) {
      return sendError(res, { statusCode: 401, message: "Invalid credentials" });
    }

    if (!user.is_verified) {
      const otpCode = generateOtp();
      const otpExpiresAt = getOtpExpiry(10);
      await updateOtp({ email: user.email, otpCode, otpExpiresAt });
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

    await updateOtp({ email, otpCode, otpExpiresAt });
    await sendOtpEmail({ email, otp: otpCode, purpose: "reset" });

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

    const verifiedUser = await verifyUserByEmail(email);
    const accessToken = signToken(verifiedUser);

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
    const email = (req.body.email || "").trim().toLowerCase();
    const newPassword = req.body.new_password;
    const confirmPassword = req.body.confirm_password;

    if (!email || !newPassword || !confirmPassword) {
      return sendError(res, {
        statusCode: 400,
        message: "email, new_password and confirm_password are required",
      });
    }

    if (newPassword !== confirmPassword) {
      return sendError(res, { statusCode: 400, message: "Passwords do not match" });
    }

    const user = await findUserByEmail(email);
    if (!user) {
      return sendError(res, { statusCode: 404, message: "User not found" });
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

module.exports = {
  register,
  login,
  forgotPassword,
  verifyOtp,
  resetPassword,
};
