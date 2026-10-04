const express = require("express");
const authMiddleware = require("../middleware/authMiddleware");
const {
  listDocuments,
  getDocument,
  getNextNumber,
  createDocument,
  updateDocument,
  removeDocument,
  convertDocument,
} = require("../controllers/salesController");

const createSalesRouter = (docType) => {
  const router = express.Router();

  router.get("/", authMiddleware, listDocuments(docType));
  router.get("/next-number", authMiddleware, getNextNumber(docType));
  router.get("/:id", authMiddleware, getDocument(docType));
  router.post("/", authMiddleware, createDocument(docType));
  router.patch("/:id", authMiddleware, updateDocument(docType));
  router.delete("/:id", authMiddleware, removeDocument(docType));

  if (["quotation", "sale_order", "delivery_note", "purchase_order"].includes(docType)) {
    router.post("/:id/convert", authMiddleware, convertDocument(docType));
  }

  return router;
};

module.exports = {
  createSalesRouter,
  quotationRoutes: createSalesRouter("quotation"),
  saleOrderRoutes: createSalesRouter("sale_order"),
  salesInvoiceRoutes: createSalesRouter("sales_invoice"),
  paymentInRoutes: createSalesRouter("payment_in"),
  salesReturnRoutes: createSalesRouter("sales_return"),
  deliveryNoteRoutes: createSalesRouter("delivery_note"),
  purchaseOrderRoutes: createSalesRouter("purchase_order"),
  purchaseBillRoutes: createSalesRouter("purchase_bill"),
  paymentOutRoutes: createSalesRouter("payment_out"),
  purchaseReturnRoutes: createSalesRouter("purchase_return"),
};
