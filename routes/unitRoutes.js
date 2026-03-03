const express = require("express");
const authMiddleware = require("../middleware/authMiddleware");
const {
  addUnit,
  getUnits,
  addUnitConversion,
  getUnitConversions,
} = require("../controllers/unitController");

const router = express.Router();

router.post("/", authMiddleware, addUnit);
router.get("/", authMiddleware, getUnits);
router.post("/conversions", authMiddleware, addUnitConversion);
router.get("/conversions", authMiddleware, getUnitConversions);

module.exports = router;
