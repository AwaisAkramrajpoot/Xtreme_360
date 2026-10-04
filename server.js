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
const { createPosRestaurantTables } = require("./models/posRestaurantModel");
const { createUserSettingsTable } = require("./models/settingsModel");
const { createCashBankTables } = require("./models/cashBankModel");
const { createCalendarTable } = require("./models/calendarModel");
const { createOtherIncomeTable } = require("./models/otherIncomeModel");
const { createFinancialYearsTable } = require("./models/financialYearModel");
const { createRecycleBinTable } = require("./models/recycleBinModel");
const { createSuperAdminTables, syncSuperAdminFromEnv } = require("./models/superAdminModel");
const { createSuperAdminDataTables } = require("./models/superAdminDataModel");
const { createPlatformTables } = require("./models/platformModel");
const { createLicenseTables } = require("./models/licenseModel");
const { createPaymentSupportTables } = require("./models/paymentSupportModel");
const { startNotificationScheduler } = require("./services/notificationService");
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
  purchaseOrderRoutes,
  purchaseBillRoutes,
  paymentOutRoutes,
  purchaseReturnRoutes,
} = require("./routes/salesRoutes");
const settingsRoutes = require("./routes/settingsRoutes");
const posRoutes = require("./routes/posRoutes");
const cashBankRoutes = require("./routes/cashBankRoutes");
const calendarRoutes = require("./routes/calendarRoutes");
const dashboardRoutes = require("./routes/dashboardRoutes");
const reportsRoutes = require("./routes/reportsRoutes");
const otherIncomeRoutes = require("./routes/otherIncomeRoutes");
const dataToolsRoutes = require("./routes/dataToolsRoutes");
const teamRoutes = require("./routes/teamRoutes");
const superAdminRoutes = require("./routes/superAdminRoutes");
const supportRoutes = require("./routes/supportRoutes");
const { sendError } = require("./utils/response");
const { verifyEmailTransport } = require("./services/emailService");

const app = express();
const PORT = Number(process.env.PORT) || 8000;

app.use(cors());
app.use("/api/data-tools/restore", express.json({ limit: "25mb" }));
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
app.use("/api/purchase-orders", purchaseOrderRoutes);
app.use("/api/purchase-bills", purchaseBillRoutes);
app.use("/api/payment-outs", paymentOutRoutes);
app.use("/api/purchase-returns", purchaseReturnRoutes);
app.use("/api/settings", settingsRoutes);
app.use("/api/pos", posRoutes);
app.use("/api/cash-bank", cashBankRoutes);
app.use("/api/calendar-events", calendarRoutes);
app.use("/api/dashboard", dashboardRoutes);
app.use("/api/reports", reportsRoutes);
app.use("/api/other-income", otherIncomeRoutes);
app.use("/api/data-tools", dataToolsRoutes);
app.use("/api/team", teamRoutes);
app.use("/api/support-tickets", supportRoutes);
// Super Admin panel: own login, tokens and guard (see routes/superAdminRoutes.js). Never cached.
app.use(
  "/api/super-admin",
  (req, res, next) => {
    res.set("Cache-Control", "no-store");
    next();
  },
  superAdminRoutes
);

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
    await createPosRestaurantTables();
    await createUserSettingsTable();
    await createCashBankTables();
    await createCalendarTable();
    await createOtherIncomeTable();
    await createFinancialYearsTable();
    await createRecycleBinTable();
    await createSuperAdminTables();
    await createSuperAdminDataTables();
    await createPlatformTables();
    await createLicenseTables();
    await createPaymentSupportTables();
    await syncSuperAdminFromEnv();
    startNotificationScheduler();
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
