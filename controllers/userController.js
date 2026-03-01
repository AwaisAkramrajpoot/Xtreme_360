const {
  findUserById,
  findUserByPhone,
  updateUserProfileByUserId,
} = require("../models/userModel");
const { findBusinessesByUserId } = require("../models/businessModel");
const { sendSuccess, sendError } = require("../utils/response");

const toAbsoluteImageUrl = (req, imagePath) => {
  if (!imagePath) return null;
  if (imagePath.startsWith("http://") || imagePath.startsWith("https://")) return imagePath;
  const baseUrl = process.env.FILE_BASE_URL || `${req.protocol}://${req.get("host")}`;
  return `${baseUrl}${imagePath}`;
};

const mapUserResponse = (req, user) => ({
  ...user,
  profile_image: toAbsoluteImageUrl(req, user.profile_image),
});

const getMe = async (req, res) => {
  try {
    const userId = req.user.id;
    const user = await findUserById(userId);
    const businesses = await findBusinessesByUserId(userId);

    if (!user) {
      return sendError(res, { statusCode: 404, message: "User not found" });
    }

    return sendSuccess(res, {
      message: "Profile fetched successfully",
      data: {
        ...mapUserResponse(req, user),
        businesses,
      },
    });
  } catch (error) {
    return sendError(res, { statusCode: 500, message: error.message || "Failed to fetch profile" });
  }
};

const updateMe = async (req, res) => {
  try {
    const userId = req.user.id;
    const existingUser = await findUserById(userId);

    if (!existingUser) {
      return sendError(res, { statusCode: 404, message: "User not found" });
    }

    const name = (req.body.name || "").trim();
    const rawPhone = (req.body.phone || "").trim();
    const phone = rawPhone ? rawPhone.replace(/[^\d+]/g, "") : "";
    const phonePattern = /^[+]?[0-9]{7,15}$/;

    if (rawPhone && !phonePattern.test(phone)) {
      return sendError(res, { statusCode: 400, message: "Invalid phone format" });
    }

    if (phone) {
      const phoneOwner = await findUserByPhone(phone);
      if (phoneOwner && phoneOwner.user_id !== userId) {
        return sendError(res, { statusCode: 409, message: "Phone number already in use" });
      }
    }

    const uploadedImagePath = req.file ? `/uploads/profiles/${req.file.filename}` : null;
    const profileImageFromBody = (req.body.profile_image || "").trim();
    const profileImage = uploadedImagePath || profileImageFromBody || null;

    const updatedUser = await updateUserProfileByUserId({
      userId,
      name: name || null,
      phone: phone || null,
      profileImage,
    });

    return sendSuccess(res, {
      message: "Profile updated successfully",
      data: mapUserResponse(req, updatedUser),
    });
  } catch (error) {
    return sendError(res, { statusCode: 500, message: error.message || "Failed to update profile" });
  }
};

module.exports = {
  getMe,
  updateMe,
};

