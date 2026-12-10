const express = require("express");
const authMiddleware = require("../middleware/authMiddleware");
const {
  addUnit,
  getUnits,
  addUnitConversion,
  getUnitConversions,
  getUnitConversionsByBase,
  getUnitsOverview,
  calculateConvertedRate,
} = require("../controllers/unitController");

const router = express.Router();

router.post("/", authMiddleware, addUnit);
router.get("/", authMiddleware, getUnits);
router.get("/overview", authMiddleware, getUnitsOverview);
router.post("/conversions/calculate", authMiddleware, calculateConvertedRate);
router.get("/conversions/by-base", authMiddleware, getUnitConversionsByBase);
router.post("/conversions", authMiddleware, addUnitConversion);
router.get("/conversions", authMiddleware, getUnitConversions);

module.exports = router;
