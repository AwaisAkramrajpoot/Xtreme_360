const express = require("express");
const authMiddleware = require("../middleware/authMiddleware");
const pos = require("../controllers/posController");

const router = express.Router();

router.get("/catalog", authMiddleware, pos.catalog);
router.get("/next-bill", authMiddleware, pos.nextBill);
router.get("/bills", authMiddleware, pos.listBills);
router.get("/bills/:id", authMiddleware, pos.getBill);
router.post("/checkout", authMiddleware, pos.checkout);
router.post("/hold", authMiddleware, pos.hold);
router.delete("/bills/:id", authMiddleware, pos.removeHeld);

// Restaurant: floor plan (managers edit it), reservations and the order/kitchen board.
router.get("/tables", authMiddleware, pos.tables);
router.post("/tables", authMiddleware, pos.addTable);
router.patch("/tables/:id", authMiddleware, pos.editTable);
router.delete("/tables/:id", authMiddleware, pos.removeTable);
router.get("/reservations", authMiddleware, pos.reservations);
router.post("/reservations", authMiddleware, pos.addReservation);
router.patch("/reservations/:id", authMiddleware, pos.editReservation);
router.post("/reservations/:id/status", authMiddleware, pos.reservationStatus);
router.delete("/reservations/:id", authMiddleware, pos.removeReservation);
router.get("/orders/active", authMiddleware, pos.activeOrders);
router.patch("/orders/:id/status", authMiddleware, pos.orderStatus);

module.exports = router;
