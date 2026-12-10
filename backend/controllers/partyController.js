const {
  createParty,
  findPartiesByUserId,
  deletePartyByIdAndUserId,
  updatePartyByIdAndUserId,
} = require("../models/partyModel");
const { sendSuccess, sendError } = require("../utils/response");
const { deleteToBin } = require("../models/recycleBinModel");

const toAbsoluteImageUrl = (req, imagePath) => {
  if (!imagePath) return null;
  if (imagePath.startsWith("http://") || imagePath.startsWith("https://")) return imagePath;
  const baseUrl = process.env.FILE_BASE_URL || `${req.protocol}://${req.get("host")}`;
  return `${baseUrl}${imagePath}`;
};

const mapPartyResponse = (req, party) => ({
  ...party,
  cnc_front_picture: toAbsoluteImageUrl(req, party.cnc_front_picture),
  cnc_back_picture: toAbsoluteImageUrl(req, party.cnc_back_picture),
});

const parseBooleanOrNull = (value) => {
  if (typeof value === "boolean") return value;
  if (typeof value === "string") {
    const normalized = value.trim().toLowerCase();
    if (normalized === "true" || normalized === "1") return true;
    if (normalized === "false" || normalized === "0") return false;
  }
  return null;
};

const addParty = async (req, res) => {
  try {
    const userId = String(req.user?.id || "");
    const files = req.files || {};

    const partyName = (req.body.party_name || "").trim();
    if (!partyName) {
      return sendError(res, { statusCode: 400, message: "party_name is required" });
    }

    const frontFile = files.cnc_front_picture?.[0];
    const backFile = files.cnc_back_picture?.[0];

    const party = await createParty({
      userId,
      openingDate: (req.body.opening_date || "").trim(),
      isActive: parseBooleanOrNull(req.body.is_active),
      partyType: (req.body.party_type || "").trim(),
      partyCategory: (req.body.party_category || "").trim(),
      partyName,
      openingBalance: (req.body.opening_balance || "").trim(),
      mobileNumber: (req.body.mobile_number || "").trim(),
      country: (req.body.country || "").trim(),
      city: (req.body.city || "").trim(),
      area: (req.body.area || "").trim(),
      zone: (req.body.zone || "").trim(),
      cncNumber: (req.body.cnc_number || "").trim(),
      cncFrontPicture: frontFile ? `/uploads/parties/${frontFile.filename}` : null,
      cncBackPicture: backFile ? `/uploads/parties/${backFile.filename}` : null,
      address: (req.body.address || "").trim(),
      emergencyNumber: (req.body.emergency_number || "").trim(),
      tinNumber: (req.body.tin_number || "").trim(),
      shippingAddress: (req.body.shipping_address || "").trim(),
    });

    return sendSuccess(res, {
      statusCode: 201,
      message: "Party added successfully",
      data: mapPartyResponse(req, party || {}),
    });
  } catch (error) {
    return sendError(res, { statusCode: 500, message: error.message || "Failed to add party" });
  }
};

const getParties = async (req, res) => {
  try {
    const userId = String(req.user?.id || "");
    const parties = await findPartiesByUserId(userId);
    return sendSuccess(res, {
      message: "Parties fetched successfully",
      data: parties.map((party) => mapPartyResponse(req, party)),
    });
  } catch (error) {
    return sendError(res, { statusCode: 500, message: error.message || "Failed to fetch parties" });
  }
};

const deleteParty = async (req, res) => {
  try {
    const userId = String(req.user?.id || "");
    const id = Number(req.params.partyId || 0);
    if (!id) {
      return sendError(res, { statusCode: 400, message: "Invalid party id" });
    }

    const deleted = await deleteToBin({ userId, entityType: "party", id });
    if (!deleted) {
      return sendError(res, { statusCode: 404, message: "Party not found" });
    }

    return sendSuccess(res, {
      message: "Party deleted successfully",
      data: {},
    });
  } catch (error) {
    return sendError(res, { statusCode: 500, message: error.message || "Failed to delete party" });
  }
};

const updateParty = async (req, res) => {
  try {
    const userId = String(req.user?.id || "");
    const id = Number(req.params.partyId || 0);
    const files = req.files || {};

    if (!id) {
      return sendError(res, { statusCode: 400, message: "Invalid party id" });
    }

    const partyName = (req.body.party_name || "").trim();
    if (!partyName) {
      return sendError(res, { statusCode: 400, message: "party_name is required" });
    }

    const frontFile = files.cnc_front_picture?.[0];
    const backFile = files.cnc_back_picture?.[0];

    const party = await updatePartyByIdAndUserId({
      id,
      userId,
      openingDate: (req.body.opening_date || "").trim(),
      isActive: parseBooleanOrNull(req.body.is_active),
      partyType: (req.body.party_type || "").trim(),
      partyCategory: (req.body.party_category || "").trim(),
      partyName,
      openingBalance: (req.body.opening_balance || "").trim(),
      mobileNumber: (req.body.mobile_number || "").trim(),
      country: (req.body.country || "").trim(),
      city: (req.body.city || "").trim(),
      area: (req.body.area || "").trim(),
      zone: (req.body.zone || "").trim(),
      cncNumber: (req.body.cnc_number || "").trim(),
      cncFrontPicture: frontFile ? `/uploads/parties/${frontFile.filename}` : null,
      cncBackPicture: backFile ? `/uploads/parties/${backFile.filename}` : null,
      address: (req.body.address || "").trim(),
      emergencyNumber: (req.body.emergency_number || "").trim(),
      tinNumber: (req.body.tin_number || "").trim(),
      shippingAddress: (req.body.shipping_address || "").trim(),
    });

    if (!party) {
      return sendError(res, { statusCode: 404, message: "Party not found" });
    }

    return sendSuccess(res, {
      message: "Party updated successfully",
      data: mapPartyResponse(req, party),
    });
  } catch (error) {
    return sendError(res, { statusCode: 500, message: error.message || "Failed to update party" });
  }
};

module.exports = {
  addParty,
  getParties,
  deleteParty,
  updateParty,
};
