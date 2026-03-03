const {
  createUnit,
  findUnitsByUserId,
  createUnitConversion,
  countConversionsByBaseUnit,
  findConversionByPair,
  findUnitConversionsByUserId,
} = require("../models/unitModel");
const { sendSuccess, sendError } = require("../utils/response");

const toNumberOrZero = (value) => {
  const num = Number(value);
  return Number.isFinite(num) ? num : 0;
};

const addUnit = async (req, res) => {
  try {
    const userId = String(req.user?.id || "");
    const name = (req.body.name || "").trim();
    const abbreviation = (req.body.abbreviation || "").trim();
    if (!name || !abbreviation) {
      return sendError(res, { statusCode: 400, message: "name and abbreviation are required" });
    }

    const unit = await createUnit({ userId, name, abbreviation });
    return sendSuccess(res, {
      statusCode: 201,
      message: "Unit added successfully",
      data: unit || {},
    });
  } catch (error) {
    return sendError(res, { statusCode: 500, message: error.message || "Failed to add unit" });
  }
};

const getUnits = async (req, res) => {
  try {
    const userId = String(req.user?.id || "");
    const units = await findUnitsByUserId(userId);
    return sendSuccess(res, {
      message: "Units fetched successfully",
      data: units,
    });
  } catch (error) {
    return sendError(res, { statusCode: 500, message: error.message || "Failed to fetch units" });
  }
};

const addUnitConversion = async (req, res) => {
  try {
    const userId = String(req.user?.id || "");
    const baseUnit = (req.body.base_unit || "").trim();
    const secondaryUnit = (req.body.secondary_unit || "").trim();
    const baseUnitQty = toNumberOrZero(req.body.base_unit_qty);
    const secondaryUnitQty = toNumberOrZero(req.body.secondary_unit_qty);

    if (!baseUnit || !secondaryUnit || !baseUnitQty || !secondaryUnitQty) {
      return sendError(res, {
        statusCode: 400,
        message: "base_unit, secondary_unit, base_unit_qty and secondary_unit_qty are required",
      });
    }

    if (baseUnit.toLowerCase() === secondaryUnit.toLowerCase()) {
      return sendError(res, {
        statusCode: 400,
        message: "base_unit and secondary_unit cannot be the same",
      });
    }

    if (baseUnitQty <= 0 || secondaryUnitQty <= 0) {
      return sendError(res, {
        statusCode: 400,
        message: "base_unit_qty and secondary_unit_qty must be greater than 0",
      });
    }

    const existing = await findConversionByPair({
      userId,
      baseUnit,
      secondaryUnit,
    });
    if (existing) {
      return sendError(res, {
        statusCode: 409,
        message: "Conversion already exists for this base and secondary unit pair",
      });
    }

    const conversionCount = await countConversionsByBaseUnit({ userId, baseUnit });
    if (conversionCount >= 4) {
      return sendError(res, {
        statusCode: 400,
        message: "Maximum 4 conversions allowed for a base unit",
      });
    }

    const conversion = await createUnitConversion({
      userId,
      baseUnit,
      secondaryUnit,
      baseUnitQty,
      secondaryUnitQty,
    });
    return sendSuccess(res, {
      statusCode: 201,
      message: "Unit conversion saved successfully",
      data: conversion || {},
    });
  } catch (error) {
    return sendError(res, {
      statusCode: 500,
      message: error.message || "Failed to save unit conversion",
    });
  }
};

const getUnitConversions = async (req, res) => {
  try {
    const userId = String(req.user?.id || "");
    const conversions = await findUnitConversionsByUserId(userId);
    return sendSuccess(res, {
      message: "Unit conversions fetched successfully",
      data: conversions,
    });
  } catch (error) {
    return sendError(res, {
      statusCode: 500,
      message: error.message || "Failed to fetch unit conversions",
    });
  }
};

module.exports = {
  addUnit,
  getUnits,
  addUnitConversion,
  getUnitConversions,
};
