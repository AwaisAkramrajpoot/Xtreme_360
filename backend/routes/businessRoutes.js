const express = require("express");
const fs = require("fs");
const path = require("path");
const multer = require("multer");
const authMiddleware = require("../middleware/authMiddleware");
const {
  registerBusiness,
  getBusinessDetails,
  updateBusinessDetails,
} = require("../controllers/businessController");

const router = express.Router();
const uploadsDir = path.join(__dirname, "..", "uploads", "business");
fs.mkdirSync(uploadsDir, { recursive: true });

const storage = multer.diskStorage({
  destination: (req, file, cb) => cb(null, uploadsDir),
  filename: (req, file, cb) => {
    const ext = path.extname(file.originalname || "").toLowerCase();
    const safeExt = ext && ext.length <= 8 ? ext : ".jpg";
    const uniqueName = `${Date.now()}-${Math.round(Math.random() * 1e9)}${safeExt}`;
    cb(null, uniqueName);
  },
});

const upload = multer({ storage });

router.post("/:id", authMiddleware, upload.single("business_logo"), registerBusiness);
router.get("/me", authMiddleware, getBusinessDetails);
router.patch("/:businessId", authMiddleware, upload.single("business_logo"), updateBusinessDetails);

module.exports = router;

