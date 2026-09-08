const express = require("express");
const fs = require("fs");
const path = require("path");
const multer = require("multer");
const authMiddleware = require("../middleware/authMiddleware");
const {
  addParty,
  getParties,
  deleteParty,
  updateParty,
} = require("../controllers/partyController");

const router = express.Router();
const uploadsDir = path.join(__dirname, "..", "uploads", "parties");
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
const uploadFields = upload.fields([
  { name: "cnc_front_picture", maxCount: 1 },
  { name: "cnc_back_picture", maxCount: 1 },
]);

router.post("/", authMiddleware, uploadFields, addParty);
router.get("/", authMiddleware, getParties);
router.patch("/:partyId", authMiddleware, uploadFields, updateParty);
router.delete("/:partyId", authMiddleware, deleteParty);

module.exports = router;
