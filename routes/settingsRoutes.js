const express = require("express");
const authMiddleware = require("../middleware/authMiddleware");
const {
  getGeneralSettings,
  updateGeneralSettings,
} = require("../controllers/settingsController");

const router = express.Router();

router.get("/general", authMiddleware, getGeneralSettings);
router.patch("/general", authMiddleware, updateGeneralSettings);

module.exports = router;
