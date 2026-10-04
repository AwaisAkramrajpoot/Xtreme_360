const express = require("express");
const fs = require("fs");
const path = require("path");
const multer = require("multer");
const superAdminAuth = require("../middleware/superAdminAuth");
const controller = require("../controllers/superAdminController");
const platform = require("../controllers/superAdminPlatformController");
const { sendError } = require("../utils/response");

/**
 * /api/super-admin — the Super Admin panel's API.
 * Only POST /auth/login is public; every other route requires a live Super Admin session
 * (superAdminAuth). Normal user tokens are rejected here, and these tokens are rejected
 * everywhere else.
 */
const router = express.Router();

const IMAGE_TYPES = { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", webp: "image/webp", gif: "image/gif" };
const RECEIPT_TYPES = { ...IMAGE_TYPES, pdf: "application/pdf" };

/**
 * Single-file upload. `dir` is absolute; receipts go to a private folder served only through the
 * authenticated attachment route, logos to the public uploads folder the app already serves.
 */
const upload = ({ dir, field, types, maxMb, label }) => {
  fs.mkdirSync(dir, { recursive: true });
  const mimes = new Set(Object.values(types));
  const handler = multer({
    storage: multer.diskStorage({
      destination: (req, file, cb) => cb(null, dir),
      filename: (req, file, cb) => {
        const ext = path.extname(file.originalname || "").toLowerCase().slice(1);
        const safeExt = types[ext] === file.mimetype ? ext : Object.keys(types).find((k) => types[k] === file.mimetype);
        cb(null, `${Date.now()}-${Math.round(Math.random() * 1e9)}.${safeExt}`);
      },
    }),
    limits: { fileSize: maxMb * 1024 * 1024 },
    fileFilter: (req, file, cb) => {
      if (mimes.has(file.mimetype)) return cb(null, true);
      const error = new Error(`${label} must be ${Object.keys(types).join(", ").toUpperCase()}`);
      error.statusCode = 400;
      return cb(error);
    },
  }).single(field);

  // Upload errors answer 400; a file saved for a request that then fails is removed again.
  return (req, res, next) =>
    handler(req, res, (error) => {
      if (error) {
        const tooLarge = error.code === "LIMIT_FILE_SIZE";
        return sendError(res, {
          statusCode: 400,
          message: tooLarge ? `${label} must be ${maxMb} MB or smaller` : error.message || "Upload failed",
        });
      }
      if (req.file) {
        res.on("finish", () => {
          if (res.statusCode >= 400) fs.unlink(req.file.path, () => undefined);
        });
      }
      return next();
    });
};

const publicDir = (folder) => path.join(__dirname, "..", "uploads", folder);
const withLogo = (folder, field) => upload({ dir: publicDir(folder), field, types: IMAGE_TYPES, maxMb: 5, label: "Logo" });
const withReceipt = upload({
  dir: path.join(platform.PRIVATE_UPLOADS, "payments"),
  field: "attachment",
  types: RECEIPT_TYPES,
  maxMb: 10,
  label: "Attachment",
});

// Auth
router.post("/auth/login", express.json(), controller.login);
router.get("/auth/me", superAdminAuth, controller.me);
router.post("/auth/logout", superAdminAuth, controller.logout);
router.post("/auth/logout-all", superAdminAuth, controller.logoutAll);
router.get("/auth/sessions", superAdminAuth, controller.sessions);
router.delete("/auth/sessions/:sessionId", superAdminAuth, controller.revokeOneSession);

// Dashboard
router.get("/dashboard", superAdminAuth, controller.dashboard);

// Companies
router.get("/companies", superAdminAuth, controller.listCompanies);
router.get("/companies/options", superAdminAuth, controller.companyOptions);
router.post("/companies", superAdminAuth, withLogo("business", "business_logo"), controller.createCompany);
router.patch("/companies/:id", superAdminAuth, withLogo("business", "business_logo"), controller.updateCompany);
router.patch("/companies/:id/status", superAdminAuth, controller.setCompanyStatus);
router.delete("/companies/:id", superAdminAuth, controller.deleteCompany);

// Branches
router.get("/branches", superAdminAuth, controller.listBranches);
router.post("/branches", superAdminAuth, withLogo("branches", "logo"), controller.createBranch);
router.patch("/branches/:id", superAdminAuth, withLogo("branches", "logo"), controller.updateBranch);
router.delete("/branches/:id", superAdminAuth, controller.deleteBranch);

// Users
router.get("/users", superAdminAuth, controller.listUsers);
router.patch("/users/:id/status", superAdminAuth, controller.setUserStatus);
router.patch("/users/:id/verify", superAdminAuth, controller.verifyUser);
router.patch("/users/:id/approval", superAdminAuth, platform.reviewUser);

// Users (create / edit / delete, overview for the cards and activity)
router.get("/users/overview", superAdminAuth, platform.userOverview);
router.post("/users", superAdminAuth, platform.addUser);
router.patch("/users/:id", superAdminAuth, platform.editUser);
router.delete("/users/:id", superAdminAuth, platform.removeUser);

// Devices
router.get("/devices", superAdminAuth, platform.getDevices);
router.post("/devices", superAdminAuth, platform.addDevice);
router.patch("/devices/:id", superAdminAuth, platform.editDevice);
router.delete("/devices/:id", superAdminAuth, platform.removeDevice);

// Licenses
router.get("/licenses", superAdminAuth, platform.getLicenses);
router.post("/licenses", superAdminAuth, platform.assignLicense);
router.post("/licenses/generate", superAdminAuth, platform.generateKeys);
router.patch("/licenses/:id", superAdminAuth, platform.editLicense);
router.post("/licenses/:id/renew", superAdminAuth, platform.renewLicense);
router.post("/licenses/:id/expire", superAdminAuth, platform.expireLicense);
router.delete("/licenses/:id", superAdminAuth, platform.removeLicense);
router.get("/companies/:id/assignables", superAdminAuth, platform.getCompanyAssignables);

// Payments
router.get("/payments", superAdminAuth, platform.getPayments);
router.post("/payments", superAdminAuth, withReceipt, platform.addPayment);
router.patch("/payments/:id", superAdminAuth, withReceipt, platform.editPayment);
router.post("/payments/:id/review", superAdminAuth, platform.reviewPayment);
router.delete("/payments/:id", superAdminAuth, platform.removePayment);
router.get("/payments/:id/attachment", superAdminAuth, platform.downloadAttachment);

// Support tickets
router.get("/support-tickets", superAdminAuth, platform.getTickets);
router.get("/support-tickets/:id", superAdminAuth, platform.getTicket);
router.patch("/support-tickets/:id", superAdminAuth, platform.editTicket);

// Reports
router.get("/reports/overview", superAdminAuth, platform.reportOverview);
router.get("/reports/activity", superAdminAuth, platform.reportActivity);

// Settings and admin accounts
router.get("/settings", superAdminAuth, platform.getPlatformSettings);
router.patch("/settings/:section", superAdminAuth, platform.updatePlatformSettings);
router.get("/admins", superAdminAuth, platform.getAdmins);
router.post("/admins", superAdminAuth, platform.addAdmin);
router.patch("/admins/:id", superAdminAuth, platform.editAdmin);
router.delete("/admins/:id", superAdminAuth, platform.removeAdmin);

module.exports = router;
