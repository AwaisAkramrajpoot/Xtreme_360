const { Pool, types } = require("pg");

// Return DATE columns as the stored "YYYY-MM-DD" text. By default pg turns them into JS Dates at
// local midnight, which JSON-serialise in UTC — in UTC+5 every date reached the browser one day
// early, and re-saving a document moved its date back another day.
const PG_DATE_OID = 1082;
types.setTypeParser(PG_DATE_OID, (value) => value);

const pool = new Pool({
  user: process.env.DB_USER,
  host: process.env.DB_HOST,
  database: process.env.DB_NAME,
  password: process.env.DB_PASSWORD,
  port: Number(process.env.DB_PORT) || 5432,
});

pool.on("error", (err) => {
  console.error("Unexpected PostgreSQL pool error:", err);
});

const testDbConnection = async () => {
  const client = await pool.connect();
  client.release();
};

module.exports = {
  pool,
  testDbConnection,
};
