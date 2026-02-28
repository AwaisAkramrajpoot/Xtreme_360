const express = require("express");
const multer = require("multer");
const {
  register,
  login,
  forgotPassword,
  verifyOtp,
  resetPassword,
} = require("../controllers/authController");

const router = express.Router();
const upload = multer();

router.post("/signup", register);
router.post("/signin", upload.none(), login);
router.post("/register", register);
router.post("/login", upload.none(), login);
router.post("/forgot-password", forgotPassword);
router.post("/verify-otp", verifyOtp);
router.post("/reset-password", resetPassword);

module.exports = router;
