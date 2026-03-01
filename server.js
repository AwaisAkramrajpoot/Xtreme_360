require("dotenv").config();
const express = require("express");
const cors = require("cors");
const path = require("path");
const { testDbConnection } = require("./config/db");
const { createUsersTable } = require("./models/userModel");
const { createBusinessesTable } = require("./models/businessModel");
const authRoutes = require("./routes/authRoutes");
const userRoutes = require("./routes/userRoutes");
const businessRoutes = require("./routes/businessRoutes");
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

