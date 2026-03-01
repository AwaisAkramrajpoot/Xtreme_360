const { createBusiness } = require("../models/businessModel");
const { sendSuccess, sendError } = require("../utils/response");

const registerBusiness = async (req, res) => {
  try {
    const userIdFromToken = String(req.user?.id || "");
    const userIdFromParams = String(req.params.id || "");

    if (!userIdFromToken || !userIdFromParams || userIdFromToken !== userIdFromParams) {
      return sendError(res, { statusCode: 403, message: "You are not allowed to register this business" });
    }

    const name = (req.body.business_name || "").trim();
    const email = (req.body.business_email || "").trim().toLowerCase();
    const type = (req.body.business_type || "").trim();
    const category = (req.body.business_category || "").trim();
    const personName = (req.body.business_person_name || "").trim();
    const address = (req.body.business_address || "").trim();
    const description = (req.body.business_description || "").trim();
    const mobileNumber = (req.body.business_phone || "").trim();
    const emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

    if (
      !name ||
      !email ||
      !type ||
      !category ||
      !personName ||
      !address ||
      !description ||
      !mobileNumber
    ) {
      return sendError(res, { statusCode: 400, message: "All business fields are required" });
    }

    if (!emailPattern.test(email)) {
      return sendError(res, { statusCode: 400, message: "Invalid business email format" });
    }

    const business = await createBusiness({
      userId: userIdFromToken,
      name,
      email,
      type,
      category,
      personName,
      address,
      description,
      mobileNumber,
    });

    return sendSuccess(res, {
      statusCode: 201,
      message: "Business registered successfully",
      data: business || {},
    });
  } catch (error) {
    return sendError(res, { statusCode: 500, message: error.message || "Failed to register business" });
  }
};

module.exports = {
  registerBusiness,
};
