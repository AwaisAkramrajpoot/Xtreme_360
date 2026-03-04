const express = require("express");
const authMiddleware = require("../middleware/authMiddleware");
const {
  addManufacturing,
  getManufacturing,
} = require("../controllers/manufacturingController");

const router = express.Router();

router.post("/", authMiddleware, addManufacturing);
router.get("/", authMiddleware, getManufacturing);

module.exports = router;
