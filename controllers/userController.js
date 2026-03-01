const { findUserById } = require("../models/userModel");
const { findBusinessesByUserId } = require("../models/businessModel");
const { sendSuccess, sendError } = require("../utils/response");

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
        ...user,
        businesses,
      },
    });
  } catch (error) {
    return sendError(res, { statusCode: 500, message: error.message || "Failed to fetch profile" });
  }
};

module.exports = {
  getMe,
};

