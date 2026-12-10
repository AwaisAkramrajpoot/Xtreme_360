const { pool } = require("../config/db");

const createCalendarTable = async () => {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS calendar_events (
      id SERIAL PRIMARY KEY,
      user_id VARCHAR(36) NOT NULL REFERENCES users(user_id) ON DELETE CASCADE,
      title VARCHAR(160) NOT NULL,
      event_date DATE NOT NULL,
      event_time VARCHAR(10),
      description TEXT,
      created_at TIMESTAMP DEFAULT NOW(),
      updated_at TIMESTAMP DEFAULT NOW()
    );
  `);
  await pool.query(`
    CREATE INDEX IF NOT EXISTS idx_calendar_events_user_date ON calendar_events (user_id, event_date);
  `);
};

/** Events in [from, to] inclusive, ordered by date then time. */
const findEvents = async ({ userId, from, to }) => {
  const params = [userId];
  let where = "user_id = $1";
  if (from) {
    params.push(from);
    where += ` AND event_date >= $${params.length}`;
  }
  if (to) {
    params.push(to);
    where += ` AND event_date <= $${params.length}`;
  }
  const { rows } = await pool.query(
    `
      SELECT id, title, TO_CHAR(event_date, 'YYYY-MM-DD') AS event_date, event_time, description, created_at, updated_at
      FROM calendar_events
      WHERE ${where}
      ORDER BY event_date ASC, event_time ASC NULLS FIRST, id ASC
    `,
    params
  );
  return rows;
};

const createEvent = async ({ userId, title, eventDate, eventTime, description }) => {
  const { rows } = await pool.query(
    `
      INSERT INTO calendar_events (user_id, title, event_date, event_time, description)
      VALUES ($1,$2,$3,$4,$5)
      RETURNING id, title, TO_CHAR(event_date, 'YYYY-MM-DD') AS event_date, event_time, description
    `,
    [userId, title, eventDate, eventTime || null, description || null]
  );
  return rows[0];
};

const updateEvent = async ({ userId, id, title, eventDate, eventTime, description }) => {
  const { rows } = await pool.query(
    `
      UPDATE calendar_events
      SET title = $3, event_date = $4, event_time = $5, description = $6, updated_at = NOW()
      WHERE id = $1 AND user_id = $2
      RETURNING id, title, TO_CHAR(event_date, 'YYYY-MM-DD') AS event_date, event_time, description
    `,
    [id, userId, title, eventDate, eventTime || null, description || null]
  );
  return rows[0] || null;
};

const deleteEvent = async ({ userId, id }) => {
  const { rowCount } = await pool.query(`DELETE FROM calendar_events WHERE id = $1 AND user_id = $2`, [id, userId]);
  return rowCount > 0;
};

module.exports = { createCalendarTable, findEvents, createEvent, updateEvent, deleteEvent };
