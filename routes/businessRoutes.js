const express = require("express");
const authMiddleware = require("../middleware/authMiddleware");
const { registerBusiness } = require("../controllers/businessController");

const router = express.Router();

router.post("/:id", authMiddleware, registerBusiness);

module.exports = router;

