const express = require("express");
const authMiddleware = require("../middleware/authMiddleware");
const { listEvents, addEvent, editEvent, removeEvent } = require("../controllers/calendarController");

const router = express.Router();

router.get("/", authMiddleware, listEvents);
router.post("/", authMiddleware, addEvent);
router.patch("/:eventId", authMiddleware, editEvent);
router.delete("/:eventId", authMiddleware, removeEvent);

module.exports = router;
