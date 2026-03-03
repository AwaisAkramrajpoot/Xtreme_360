const express = require("express");
const authMiddleware = require("../middleware/authMiddleware");
const {
  addItemCategory,
  getItemCategories,
  deleteItemCategory,
} = require("../controllers/itemCategoryController");

const router = express.Router();

router.post("/", authMiddleware, addItemCategory);
router.get("/", authMiddleware, getItemCategories);
router.delete("/:categoryId", authMiddleware, deleteItemCategory);

module.exports = router;
