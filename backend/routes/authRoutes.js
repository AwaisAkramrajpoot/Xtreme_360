const express = require("express");
const multer = require("multer");
const authMiddleware = require("../middleware/authMiddleware");
const {
  register,
  login,
  forgotPassword,
  verifyOtp,
  resetPassword,
  logout,
} = require("../controllers/authController");

const router = express.Router();
const upload = multer();

router.post("/register", register);
router.post("/login", upload.none(), login);
router.post("/forgot-password", forgotPassword);
router.post("/verify-otp", verifyOtp);
router.post("/reset-password", resetPassword);
router.post("/logout", authMiddleware, logout);

module.exports = router;
