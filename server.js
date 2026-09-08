require("dotenv").config();
const express = require("express");
const cors = require("cors");
const path = require("path");
const { testDbConnection } = require("./config/db");
const { createUsersTable } = require("./models/userModel");
const { createBusinessesTable } = require("./models/businessModel");
const { createEmployeesTable } = require("./models/employeeModel");
const { createPartiesTable } = require("./models/partyModel");
const { createItemCatalogTable } = require("./models/itemCatalogModel");
const { createItemCategoriesTable } = require("./models/itemCategoryModel");
const { createUnitsTables } = require("./models/unitModel");
const { createManufacturingTables } = require("./models/manufacturingModel");
const { createExpenseCategoriesTable, createExpensesTable } = require("./models/expenseModel");
const { createSalesTables } = require("./models/salesModel");
const { createUserSettingsTable } = require("./models/settingsModel");
const authRoutes = require("./routes/authRoutes");
const userRoutes = require("./routes/userRoutes");
const businessRoutes = require("./routes/businessRoutes");
const employeeRoutes = require("./routes/employeeRoutes");
const partyRoutes = require("./routes/partyRoutes");
const itemCatalogRoutes = require("./routes/itemCatalogRoutes");
const itemCategoryRoutes = require("./routes/itemCategoryRoutes");
const unitRoutes = require("./routes/unitRoutes");
const manufacturingRoutes = require("./routes/manufacturingRoutes");
const expenseRoutes = require("./routes/expenseRoutes");
const {
  quotationRoutes,
  saleOrderRoutes,
  salesInvoiceRoutes,
  paymentInRoutes,
  salesReturnRoutes,
  deliveryNoteRoutes,
} = require("./routes/salesRoutes");
const settingsRoutes = require("./routes/settingsRoutes");
const { sendError } = require("./utils/response");
const { verifyEmailTransport } = require("./services/emailService");

const app = express();
const PORT = Number(process.env.PORT) || 8000;

app.use(cors());
app.use(express.json());
app.use(express.urlencoded({ extended: true }));
app.use("/uploads", express.static(path.join(__dirname, "uploads")));

app.get("/", (req, res) => {
  res.status(200).json({ message: "Xtreme360 backend running" });
});

app.use("/api/auth", authRoutes);
app.use("/api/users", userRoutes);
app.use("/api/businesses", businessRoutes);
app.use("/api/employees", employeeRoutes);
app.use("/api/parties", partyRoutes);
app.use("/api/items", itemCatalogRoutes);
app.use("/api/item-categories", itemCategoryRoutes);
app.use("/api/units", unitRoutes);
app.use("/api/manufacturing", manufacturingRoutes);
app.use("/api/expenses", expenseRoutes);
app.use("/api/quotations", quotationRoutes);
app.use("/api/sale-orders", saleOrderRoutes);
app.use("/api/sales-invoices", salesInvoiceRoutes);
app.use("/api/payment-ins", paymentInRoutes);
app.use("/api/sales-returns", salesReturnRoutes);
app.use("/api/delivery-notes", deliveryNoteRoutes);
app.use("/api/settings", settingsRoutes);

app.use((req, res) => {
  return sendError(res, { statusCode: 404, message: "Route not found" });
});

app.use((err, req, res, next) => {
  return sendError(res, { statusCode: 500, message: err.message || "Internal server error" });
});

const startServer = async () => {
  try {
    await testDbConnection();
    await createUsersTable();
    await createBusinessesTable();
    await createEmployeesTable();
    await createPartiesTable();
    await createItemCatalogTable();
    await createItemCategoriesTable();
    await createUnitsTables();
    await createManufacturingTables();
    await createExpenseCategoriesTable();
    await createExpensesTable();
    await createSalesTables();
    await createUserSettingsTable();
    try {
      await verifyEmailTransport();
      console.log("SMTP connected");
    } catch (error) {
      console.error("SMTP verify failed:", error.message);
    }

    app.listen(PORT, () => {
      console.log(`Server is running on port ${PORT}`);
    });
  } catch (error) {
    console.error("Failed to start server:", error.message);
    process.exit(1);
  }
};

startServer();
