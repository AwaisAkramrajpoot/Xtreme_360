const {
  createUnit,
  findUnitByName,
  findUnitsByUserId,
  createUnitConversion,
  countConversionsByBaseUnit,
  findConversionByPair,
  findUnitConversionsByUserId,
  findUnitConversionsByBaseUnit,
  findUnitsOverviewByUserId,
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

    if (await findUnitByName({ userId, name })) {
      return sendError(res, { statusCode: 409, message: `Unit "${name}" already exists` });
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

const getUnitConversionsByBase = async (req, res) => {
  try {
    const userId = String(req.user?.id || "");
    const baseUnit = (req.query.base_unit || "").toString().trim();
    if (!baseUnit) {
      return sendError(res, { statusCode: 400, message: "base_unit query param is required" });
    }

    const conversions = await findUnitConversionsByBaseUnit({ userId, baseUnit });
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

const getUnitsOverview = async (req, res) => {
  try {
    const userId = String(req.user?.id || "");
    const search = (req.query.search || "").toString().trim();
    const units = await findUnitsOverviewByUserId({ userId, search });
    return sendSuccess(res, {
      message: "Units overview fetched successfully",
      data: units,
    });
  } catch (error) {
    return sendError(res, {
      statusCode: 500,
      message: error.message || "Failed to fetch units overview",
    });
  }
};

const calculateConvertedRate = async (req, res) => {
  try {
    const userId = String(req.user?.id || "");
    const fromUnit = (req.body.from_unit || "").trim();
    const toUnit = (req.body.to_unit || "").trim();
    const rate = toNumberOrZero(req.body.rate);

    if (!fromUnit || !toUnit || !rate) {
      return sendError(res, {
        statusCode: 400,
        message: "from_unit, to_unit and rate are required",
      });
    }

    if (rate <= 0) {
      return sendError(res, {
        statusCode: 400,
        message: "rate must be greater than 0",
      });
    }

    if (fromUnit.toLowerCase() === toUnit.toLowerCase()) {
      return sendSuccess(res, {
        message: "Converted rate calculated successfully",
        data: {
          from_unit: fromUnit,
          to_unit: toUnit,
          input_rate: rate,
          converted_rate: rate,
          unit_multiplier: 1,
          steps: [],
        },
      });
    }

    const conversions = await findUnitConversionsByUserId(userId);
    const graph = new Map();

    const addEdge = (from, to, multiplier) => {
      const key = from.toLowerCase();
      if (!graph.has(key)) graph.set(key, []);
      graph.get(key).push({
        unit: to,
        multiplier,
      });
    };

    for (const row of conversions) {
      const base = String(row.base_unit || "").trim();
      const secondary = String(row.secondary_unit || "").trim();
      const baseQty = toNumberOrZero(row.base_unit_qty);
      const secondaryQty = toNumberOrZero(row.secondary_unit_qty);
      if (!base || !secondary || baseQty <= 0 || secondaryQty <= 0) continue;

      // 1 base = (secondaryQty/baseQty) secondary
      const baseToSecondary = secondaryQty / baseQty;
      const secondaryToBase = baseQty / secondaryQty;
      addEdge(base, secondary, baseToSecondary);
      addEdge(secondary, base, secondaryToBase);
    }

    const start = fromUnit.toLowerCase();
    const target = toUnit.toLowerCase();
    const queue = [{ unit: fromUnit, multiplier: 1, steps: [] }];
    const visited = new Set([start]);
    let found = null;

    while (queue.length > 0) {
      const current = queue.shift();
      const currentKey = current.unit.toLowerCase();
      const neighbors = graph.get(currentKey) || [];
      for (const next of neighbors) {
        const nextKey = next.unit.toLowerCase();
        if (visited.has(nextKey)) continue;

        const nextState = {
          unit: next.unit,
          multiplier: current.multiplier * next.multiplier,
          steps: [
            ...current.steps,
            {
              from: current.unit,
              to: next.unit,
              unit_multiplier: next.multiplier,
            },
          ],
        };

        if (nextKey === target) {
          found = nextState;
          break;
        }
        visited.add(nextKey);
        queue.push(nextState);
      }
      if (found) break;
    }

    if (!found || found.multiplier <= 0) {
      return sendError(res, {
        statusCode: 404,
        message: "No conversion path found between from_unit and to_unit",
      });
    }

    const convertedRate = rate / found.multiplier;
    return sendSuccess(res, {
      message: "Converted rate calculated successfully",
      data: {
        from_unit: fromUnit,
        to_unit: toUnit,
        input_rate: rate,
        converted_rate: Number(convertedRate.toFixed(6)),
        unit_multiplier: Number(found.multiplier.toFixed(6)),
        steps: found.steps,
      },
    });
  } catch (error) {
    return sendError(res, {
      statusCode: 500,
      message: error.message || "Failed to calculate converted rate",
    });
  }
};

module.exports = {
  addUnit,
  getUnits,
  addUnitConversion,
  getUnitConversions,
  getUnitConversionsByBase,
  getUnitsOverview,
  calculateConvertedRate,
};
