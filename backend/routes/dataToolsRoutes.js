const express = require("express");
const nodemailer = require("nodemailer");
const authMiddleware = require("../middleware/authMiddleware");
const { pool } = require("../config/db");
const { sendSuccess, sendError } = require("../utils/response");
const { findSettingsByUserId } = require("../models/settingsModel");
const { periodTotals } = require("../models/reportsModel");
const { restoreSalesDocument } = require("../models/salesModel");
const {
  assertPeriodOpen,
  listFinancialYears,
  closeFinancialYear,
  reopenLatestFinancialYear,
} = require("../models/financialYearModel");
const { ENTITIES, listBin, findBinEntry, restoreSimple, deleteBinEntry, emptyBin } = require("../models/recycleBinModel");

const router = express.Router();
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const userOf = (req) => String(req.user?.id || "");
const fail = (res, error, fallback) =>
  sendError(res, { statusCode: error.statusCode || 500, message: error.message || fallback });

/* ------------------------------------------------------------------ */
/* Financial years                                                     */
/* ------------------------------------------------------------------ */

const startMonthFor = async (userId) => {
  const settings = await findSettingsByUserId(userId);
  const month = Number(settings?.settings_json?.general?.fyStartMonth);
  return month >= 1 && month <= 12 ? month : 7; // default: July–June financial year
};

router.get("/financial-years", authMiddleware, async (req, res) => {
  try {
    const userId = userOf(req);
    const data = await listFinancialYears(userId, await startMonthFor(userId), periodTotals);
    return sendSuccess(res, { message: "Financial years fetched", data });
  } catch (error) {
    return fail(res, error, "Failed to load financial years");
  }
});

router.post("/financial-years/close", authMiddleware, async (req, res) => {
  try {
    const startDate = String(req.body?.start_date || "");
    const endDate = String(req.body?.end_date || "");
    if (!DATE_RE.test(startDate) || !DATE_RE.test(endDate) || startDate >= endDate) {
      return sendError(res, { statusCode: 400, message: "Invalid financial year dates" });
    }
    await closeFinancialYear(userOf(req), startDate, endDate);
    return sendSuccess(res, { message: "Financial year closed", data: {} });
  } catch (error) {
    return fail(res, error, "Failed to close financial year");
  }
});

router.post("/financial-years/reopen", authMiddleware, async (req, res) => {
  try {
    if (!(await reopenLatestFinancialYear(userOf(req)))) {
      return sendError(res, { statusCode: 404, message: "No closed financial year to reopen" });
    }
    return sendSuccess(res, { message: "Financial year reopened", data: {} });
  } catch (error) {
    return fail(res, error, "Failed to reopen financial year");
  }
});

/* ------------------------------------------------------------------ */
/* Recycle bin                                                         */
/* ------------------------------------------------------------------ */

router.get("/recycle-bin", authMiddleware, async (req, res) => {
  try {
    return sendSuccess(res, { message: "Recycle bin fetched", data: await listBin(userOf(req)) });
  } catch (error) {
    return fail(res, error, "Failed to load recycle bin");
  }
});

router.post("/recycle-bin/:id/restore", authMiddleware, async (req, res) => {
  const userId = userOf(req);
  const entry = await findBinEntry(userId, Number(req.params.id || 0)).catch(() => null);
  if (!entry) return sendError(res, { statusCode: 404, message: "Item not found in recycle bin" });

  const client = await pool.connect();
  try {
    const date = entry.entity_type === "sales_document" ? entry.snapshot?.document?.doc_date : entry.entry_date || entry.snapshot?.date;
    await assertPeriodOpen(userId, date);

    await client.query("BEGIN");
    if (entry.entity_type === "sales_document") await restoreSalesDocument(client, userId, entry.snapshot);
    else if (ENTITIES[entry.entity_type]) await restoreSimple(client, entry);
    else throw Object.assign(new Error("This item type cannot be restored"), { statusCode: 400 });
    await client.query(`DELETE FROM recycle_bin WHERE id = $1`, [entry.id]);
    await client.query("COMMIT");
    return sendSuccess(res, { message: `${entry.kind} restored`, data: {} });
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    return fail(res, error, "Failed to restore");
  } finally {
    client.release();
  }
});

router.delete("/recycle-bin/:id", authMiddleware, async (req, res) => {
  try {
    if (!(await deleteBinEntry(userOf(req), Number(req.params.id || 0)))) {
      return sendError(res, { statusCode: 404, message: "Item not found in recycle bin" });
    }
    return sendSuccess(res, { message: "Deleted permanently", data: {} });
  } catch (error) {
    return fail(res, error, "Failed to delete");
  }
});

router.delete("/recycle-bin", authMiddleware, async (req, res) => {
  try {
    const count = await emptyBin(userOf(req));
    return sendSuccess(res, { message: "Recycle bin emptied", data: { deleted: count } });
  } catch (error) {
    return fail(res, error, "Failed to empty recycle bin");
  }
});

/* ------------------------------------------------------------------ */
/* Backup & restore                                                    */
/* ------------------------------------------------------------------ */

const BACKUP_FORMAT = "xtreme360-backup";
const BACKUP_VERSION = 1;

/**
 * Tables in insert order (parents before children). Child tables without user_id are
 * selected through their parent.
 */
const BACKUP_TABLES = [
  { name: "businesses" },
  { name: "user_settings" },
  { name: "parties" },
  { name: "employees" },
  { name: "item_categories" },
  { name: "units" },
  { name: "unit_conversions" },
  { name: "item_catalog" },
  { name: "manufacturing" },
  { name: "manufacturing_raw_items", parent: { table: "manufacturing", column: "manufacturing_id" } },
  { name: "expense_categories" },
  { name: "expenses" },
  { name: "sales_documents" },
  { name: "sales_document_items", parent: { table: "sales_documents", column: "document_id" } },
  { name: "bank_accounts" },
  { name: "cash_bank_transactions" },
  { name: "calendar_events" },
  { name: "other_incomes" },
  { name: "financial_years" },
];

// to_jsonb keeps dates and timestamps exactly as stored (no JS timezone conversion).
const selectTable = async (client, userId, table) => {
  const { rows } = table.parent
    ? await client.query(
        `SELECT to_jsonb(c) AS row FROM ${table.name} c JOIN ${table.parent.table} p ON p.id = c.${table.parent.column} WHERE p.user_id = $1 ORDER BY c.id`,
        [userId]
      )
    : await client.query(`SELECT to_jsonb(t) AS row FROM ${table.name} t WHERE t.user_id = $1 ORDER BY t.id`, [userId]);
  return rows.map((r) => r.row);
};

const buildBackup = async (userId) => {
  const tables = {};
  for (const table of BACKUP_TABLES) tables[table.name] = await selectTable(pool, userId, table);
  return {
    format: BACKUP_FORMAT,
    version: BACKUP_VERSION,
    user_id: userId,
    created_at: new Date().toISOString(),
    counts: Object.fromEntries(Object.entries(tables).map(([k, v]) => [k, v.length])),
    tables,
  };
};

const backupFileName = () => `xtreme360-backup-${new Date().toLocaleDateString("en-CA")}.json`;

router.get("/backup", authMiddleware, async (req, res) => {
  try {
    const backup = await buildBackup(userOf(req));
    res.setHeader("Content-Disposition", `attachment; filename="${backupFileName()}"`);
    return res.status(200).json(backup);
  } catch (error) {
    return fail(res, error, "Failed to create backup");
  }
});

router.post("/backup/email", authMiddleware, async (req, res) => {
  try {
    const userId = userOf(req);
    const { rows } = await pool.query(`SELECT email, name FROM users WHERE user_id = $1`, [userId]);
    const email = rows[0]?.email;
    if (!email) return sendError(res, { statusCode: 400, message: "No email address on this account" });

    const backup = await buildBackup(userId);
    const transporter = nodemailer.createTransport({
      host: process.env.SMTP_HOST,
      port: Number(process.env.SMTP_PORT) || 587,
      secure: Number(process.env.SMTP_PORT) === 465,
      auth: { user: (process.env.SMTP_USER || "").trim(), pass: (process.env.SMTP_PASS || "").trim() },
    });
    await transporter.sendMail({
      from: process.env.SMTP_FROM,
      to: email,
      subject: "Your Xtreme360 backup",
      text: `Hi ${rows[0]?.name || ""}, your Xtreme360 backup from ${new Date().toLocaleString()} is attached. Keep it somewhere safe.`,
      attachments: [{ filename: backupFileName(), content: JSON.stringify(backup), contentType: "application/json" }],
    });
    return sendSuccess(res, { message: `Backup emailed to ${email}`, data: { email } });
  } catch (error) {
    return fail(res, error, "Failed to email backup");
  }
});

/**
 * Replaces all of this account's data with the backup. Only backups made from the same account
 * are accepted, so record ids never collide with another account's data.
 */
router.post("/restore", authMiddleware, async (req, res) => {
  const userId = userOf(req);
  const backup = req.body || {};
  if (backup.format !== BACKUP_FORMAT || backup.version !== BACKUP_VERSION || typeof backup.tables !== "object") {
    return sendError(res, { statusCode: 400, message: "This is not a valid Xtreme360 backup file" });
  }
  if (backup.user_id !== userId) {
    return sendError(res, { statusCode: 403, message: "This backup belongs to a different account and cannot be restored here" });
  }
  for (const table of BACKUP_TABLES) {
    const rows = backup.tables[table.name] ?? [];
    if (!Array.isArray(rows)) return sendError(res, { statusCode: 400, message: `Backup table ${table.name} is invalid` });
    if (!table.parent && rows.some((r) => r?.user_id !== userId)) {
      return sendError(res, { statusCode: 400, message: `Backup table ${table.name} contains data from another account` });
    }
  }

  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    // Remove current data (children are removed by ON DELETE CASCADE), newest dependencies first.
    for (const table of [...BACKUP_TABLES].reverse()) {
      if (!table.parent) await client.query(`DELETE FROM ${table.name} WHERE user_id = $1`, [userId]);
    }
    await client.query(`DELETE FROM recycle_bin WHERE user_id = $1`, [userId]);
    const restored = {};
    for (const table of BACKUP_TABLES) {
      const rows = backup.tables[table.name] ?? [];
      if (rows.length) {
        await client.query(
          `INSERT INTO ${table.name} SELECT * FROM jsonb_populate_recordset(NULL::${table.name}, $1::jsonb)`,
          [JSON.stringify(rows)]
        );
      }
      restored[table.name] = rows.length;
    }
    // Keep every id sequence ahead of restored ids.
    for (const table of BACKUP_TABLES) {
      await client.query(
        `SELECT setval(pg_get_serial_sequence('${table.name}', 'id'), GREATEST((SELECT COALESCE(MAX(id), 0) FROM ${table.name}), 1))`
      );
    }
    await client.query("COMMIT");
    return sendSuccess(res, { message: "Backup restored", data: { restored } });
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    return fail(res, error, "Failed to restore backup");
  } finally {
    client.release();
  }
});

module.exports = router;
