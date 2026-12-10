const express = require("express");
const fs = require("fs");
const path = require("path");
const multer = require("multer");
const authMiddleware = require("../middleware/authMiddleware");
const {
  addEmployee,
  getEmployees,
  deleteEmployee,
  updateEmployee,
} = require("../controllers/employeeController");

const router = express.Router();
const uploadsDir = path.join(__dirname, "..", "uploads", "employees");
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

router.post("/", authMiddleware, uploadFields, addEmployee);
router.get("/", authMiddleware, getEmployees);
router.patch("/:employeeId", authMiddleware, uploadFields, updateEmployee);
router.delete("/:employeeId", authMiddleware, deleteEmployee);

module.exports = router;
