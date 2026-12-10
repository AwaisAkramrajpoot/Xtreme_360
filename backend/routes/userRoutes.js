const express = require("express");
const fs = require("fs");
const path = require("path");
const multer = require("multer");
const authMiddleware = require("../middleware/authMiddleware");
const { getMe, updateMe } = require("../controllers/userController");
const { sendError } = require("../utils/response");

const router = express.Router();
const uploadsDir = path.join(__dirname, "..", "uploads", "profiles");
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

const upload = multer({
  storage,
  limits: { fileSize: 5 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => {
    if (file.mimetype.startsWith("image/")) {
      cb(null, true);
      return;
    }
    cb(new Error("Only image files are allowed"));
  },
});

const handleProfileUpload = (req, res, next) => {
  upload.single("profile_image")(req, res, (err) => {
    if (!err) {
      next();
      return;
    }

    if (err instanceof multer.MulterError && err.code === "LIMIT_FILE_SIZE") {
      return sendError(res, { statusCode: 400, message: "Image must be 5 MB or smaller" });
    }

    return sendError(res, {
      statusCode: 400,
      message: err.message || "Invalid profile image upload",
    });
  });
};

router.get("/me", authMiddleware, getMe);
router.patch("/me", authMiddleware, handleProfileUpload, updateMe);

module.exports = router;

