const {
  findSettingsByUserId,
  updateSettingsByUserId,
} = require("../models/settingsModel");
const { sendSuccess, sendError } = require("../utils/response");

const toBool = (value, fallback) => {
  if (typeof value === "boolean") return value;
  if (value === "true" || value === "1" || value === 1) return true;
  if (value === "false" || value === "0" || value === 0) return false;
  return fallback;
};

const getGeneralSettings = async (req, res) => {
  try {
    const userId = String(req.user?.id || "");
    const settings = await findSettingsByUserId(userId);
    return sendSuccess(res, {
      message: "Settings fetched",
      data: {
        enable_tax: Boolean(settings.enable_tax),
        enable_discount: Boolean(settings.enable_discount),
        settings_json: settings.settings_json || {},
      },
    });
  } catch (error) {
    return sendError(res, { statusCode: 500, message: error.message || "Failed to fetch settings" });
  }
};

const updateGeneralSettings = async (req, res) => {
  try {
    const userId = String(req.user?.id || "");
    const body = req.body || {};

    const settings = await updateSettingsByUserId({
      userId,
      enableTax:
        body.enable_tax !== undefined || body.enableTax !== undefined
          ? toBool(body.enable_tax ?? body.enableTax)
          : undefined,
      enableDiscount:
        body.enable_discount !== undefined || body.enableDiscount !== undefined
          ? toBool(body.enable_discount ?? body.enableDiscount)
          : undefined,
      settingsJson: body.settings_json || body.settingsJson || undefined,
    });

    return sendSuccess(res, {
      message: "Settings updated",
      data: {
        enable_tax: Boolean(settings?.enable_tax),
        enable_discount: Boolean(settings?.enable_discount),
        settings_json: settings?.settings_json || {},
      },
    });
  } catch (error) {
    return sendError(res, { statusCode: 500, message: error.message || "Failed to update settings" });
  }
};

module.exports = {
  getGeneralSettings,
  updateGeneralSettings,
};
