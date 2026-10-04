/**
 * Role-based access
 *
 * owner   – the account that registered the business; full access.
 * manager – day-to-day operations incl. purchases, accounts, expenses and reports;
 *           cannot manage the team, restore backups or close financial years.
 * staff   – sales counter: sales documents, POS, parties, calendar; read-only items;
 *           cannot delete, and has no access to purchases, accounts, expenses or reports.
 *
 * Each rule is [path prefix, minimum role to read (GET), minimum role to write].
 * DELETE additionally requires at least "manager" unless the rule says otherwise.
 * The most specific (longest) matching prefix wins; unmatched paths need "staff".
 */

const ROLE_RANK = { staff: 1, manager: 2, owner: 3 };
const ROLES = Object.keys(ROLE_RANK);

const SALES_DOCS = ["quotations", "sale-orders", "sales-invoices", "payment-ins", "sales-returns", "delivery-notes"];
const PURCHASE_DOCS = ["purchase-orders", "purchase-bills", "payment-outs", "purchase-returns"];

const RULES = [
  ["/api/team", "owner", "owner"],
  ["/api/support-tickets", "staff", "staff"],
  ["/api/users/me", "staff", "staff", { deleteRole: "owner" }],
  ["/api/businesses", "staff", "owner"],
  ["/api/settings", "staff", "manager"],
  ["/api/dashboard", "manager", "manager"],
  ["/api/reports", "manager", "manager"],
  ["/api/cash-bank", "manager", "manager"],
  ["/api/expenses", "manager", "manager"],
  ["/api/other-income", "manager", "manager"],
  ["/api/employees", "manager", "manager"],
  ["/api/items", "staff", "manager"],
  ["/api/item-categories", "staff", "manager"],
  ["/api/units", "staff", "manager"],
  ["/api/manufacturing", "staff", "manager"],
  ["/api/parties", "staff", "staff"],
  ["/api/pos", "staff", "staff", { deleteRole: "staff" }], // staff may discard their own held bills
  ["/api/pos/tables", "staff", "manager"], // the floor plan; cashiers only read it
  ["/api/calendar-events", "staff", "staff", { deleteRole: "staff" }],
  ["/api/data-tools", "manager", "manager"],
  ["/api/data-tools/backup", "owner", "owner"],
  ["/api/data-tools/restore", "owner", "owner"],
  ["/api/data-tools/financial-years", "manager", "owner"],
  ...SALES_DOCS.map((p) => [`/api/${p}`, "staff", "staff"]),
  ...PURCHASE_DOCS.map((p) => [`/api/${p}`, "manager", "manager"]),
].sort((a, b) => b[0].length - a[0].length);

const findRule = (path) => RULES.find(([prefix]) => path === prefix || path.startsWith(`${prefix}/`));

/** Minimum role required for a request, e.g. requiredRole("/api/reports/sale-report", "GET") → "manager". */
const requiredRole = (path, method) => {
  const rule = findRule(path);
  const [, readRole, writeRole, options = {}] = rule || [null, "staff", "staff"];
  const verb = String(method || "GET").toUpperCase();
  if (verb === "GET" || verb === "HEAD" || verb === "OPTIONS") return readRole;
  if (verb === "DELETE") {
    const deleteRole = options.deleteRole || "manager";
    return ROLE_RANK[deleteRole] > ROLE_RANK[writeRole] ? deleteRole : writeRole;
  }
  return writeRole;
};

const hasRole = (role, minimum) => (ROLE_RANK[role] || 0) >= (ROLE_RANK[minimum] || 0);

module.exports = { ROLES, ROLE_RANK, requiredRole, hasRole };
