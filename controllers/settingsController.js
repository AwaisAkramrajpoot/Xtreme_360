const {
  SETTINGS_SECTIONS,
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

const MAX_STRING_LENGTH = 200;
const MAX_TAX_RATES = 100;

const isPlainObject = (value) =>
  value !== null && typeof value === "object" && !Array.isArray(value);

const isScalarSetting = (value) =>
  typeof value === "boolean" ||
  (typeof value === "number" && Number.isFinite(value)) ||
  (typeof value === "string" && value.length <= MAX_STRING_LENGTH);

const validateTaxRates = (rates) => {
  if (!Array.isArray(rates)) return "taxes.rates must be an array";
  if (rates.length > MAX_TAX_RATES) return `A maximum of ${MAX_TAX_RATES} tax rates is allowed`;
  for (const rate of rates) {
    if (!isPlainObject(rate)) return "Each tax rate must be an object";
    if (typeof rate.id !== "string" || !rate.id.trim()) return "Each tax rate needs an id";
    if (typeof rate.name !== "string" || !rate.name.trim() || rate.name.length > 60) {
      return "Tax rate name is required (max 60 characters)";
    }
    if (typeof rate.rate !== "number" || !Number.isFinite(rate.rate) || rate.rate < 0 || rate.rate > 100) {
      return "Tax rate must be a number between 0 and 100";
    }
  }
  return null;
};

/** Returns an error message for an invalid settings_json patch, or null when valid. */
const validateSettingsJson = (settingsJson) => {
  if (!isPlainObject(settingsJson)) return "settings_json must be an object";
  for (const [section, patch] of Object.entries(settingsJson)) {
    if (!SETTINGS_SECTIONS.includes(section)) return `Unknown settings section: ${section}`;
    if (!isPlainObject(patch)) return `Settings section "${section}" must be an object`;
    for (const [key, value] of Object.entries(patch)) {
      if (section === "taxes" && key === "rates") {
        const error = validateTaxRates(value);
        if (error) return error;
        continue;
      }
      if (!isScalarSetting(value)) return `Invalid value for ${section}.${key}`;
    }
  }
  return null;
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
    const settingsJson = body.settings_json ?? body.settingsJson;

    if (settingsJson !== undefined) {
      const validationError = validateSettingsJson(settingsJson);
      if (validationError) {
        return sendError(res, { statusCode: 400, message: validationError });
      }
    }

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
      settingsJson,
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
