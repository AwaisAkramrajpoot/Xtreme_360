const express = require("express");
const fs = require("fs");
const path = require("path");
const multer = require("multer");
const authMiddleware = require("../middleware/authMiddleware");
const { addItem, getItems, convertItemPricing } = require("../controllers/itemCatalogController");

const router = express.Router();
const uploadsDir = path.join(__dirname, "..", "uploads", "items");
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

router.post("/", authMiddleware, upload.single("item_image"), addItem);
router.post("/convert-pricing", authMiddleware, convertItemPricing);
router.get("/", authMiddleware, getItems);

module.exports = router;
