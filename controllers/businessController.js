const {
  createBusiness,
  findLatestBusinessByUserId,
  findBusinessByIdAndUserId,
  updateBusinessByIdAndUserId,
} = require("../models/businessModel");
const { sendSuccess, sendError } = require("../utils/response");

const emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const toAbsoluteImageUrl = (req, imagePath) => {
  if (!imagePath) return null;
  if (imagePath.startsWith("http://") || imagePath.startsWith("https://")) return imagePath;
  const baseUrl = process.env.FILE_BASE_URL || `${req.protocol}://${req.get("host")}`;
  return `${baseUrl}${imagePath}`;
};

const mapBusinessResponse = (req, business) => ({
  ...business,
  business_logo: toAbsoluteImageUrl(req, business.business_logo),
});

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
    const businessSignature = (req.body.business_signature || "").trim();
    const businessLogo = req.file ? `/uploads/business/${req.file.filename}` : null;

    if (!name || !email || !type || !category || !personName || !address || !description || !mobileNumber) {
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
      businessSignature,
      businessLogo,
    });

    return sendSuccess(res, {
      statusCode: 201,
      message: "Business registered successfully",
      data: mapBusinessResponse(req, business || {}),
    });
  } catch (error) {
    return sendError(res, { statusCode: 500, message: error.message || "Failed to register business" });
  }
};

const getBusinessDetails = async (req, res) => {
  try {
    const userId = String(req.user?.id || "");
    const business = await findLatestBusinessByUserId(userId);

    if (!business) {
      return sendError(res, { statusCode: 404, message: "Business detail not found" });
    }

    return sendSuccess(res, {
      message: "Business detail fetched successfully",
      data: mapBusinessResponse(req, business),
    });
  } catch (error) {
    return sendError(res, { statusCode: 500, message: error.message || "Failed to fetch business detail" });
  }
};

const updateBusinessDetails = async (req, res) => {
  try {
    const userId = String(req.user?.id || "");
    const businessId = Number(req.params.businessId || 0);

    if (!businessId) {
      return sendError(res, { statusCode: 400, message: "Invalid business id" });
    }

    const existing = await findBusinessByIdAndUserId({ id: businessId, userId });
    if (!existing) {
      return sendError(res, { statusCode: 404, message: "Business detail not found" });
    }

    const name = (req.body.business_name || "").trim();
    const email = (req.body.business_email || "").trim().toLowerCase();
    const type = (req.body.business_type || "").trim();
    const category = (req.body.business_category || "").trim();
    const personName = (req.body.business_person_name || "").trim();
    const address = (req.body.business_address || "").trim();
    const description = (req.body.business_description || "").trim();
    const mobileNumber = (req.body.business_phone || "").trim();
    const businessSignature = (req.body.business_signature || "").trim();
    const businessLogo = req.file ? `/uploads/business/${req.file.filename}` : null;

    if (email && !emailPattern.test(email)) {
      return sendError(res, { statusCode: 400, message: "Invalid business email format" });
    }

    const updatedBusiness = await updateBusinessByIdAndUserId({
      id: businessId,
      userId,
      name,
      email,
      type,
      category,
      personName,
      address,
      description,
      mobileNumber,
      businessSignature,
      businessLogo,
    });

    return sendSuccess(res, {
      message: "Business detail updated successfully",
      data: mapBusinessResponse(req, updatedBusiness),
    });
  } catch (error) {
    return sendError(res, { statusCode: 500, message: error.message || "Failed to update business detail" });
  }
};

module.exports = {
  registerBusiness,
  getBusinessDetails,
  updateBusinessDetails,
};

