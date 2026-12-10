const { pool } = require("../config/db");

const createManufacturingTables = async () => {
  const manufacturingQuery = `
    CREATE TABLE IF NOT EXISTS manufacturing (
      id SERIAL PRIMARY KEY,
      user_id VARCHAR(36) NOT NULL REFERENCES users(user_id) ON DELETE CASCADE,
      name VARCHAR(180) NOT NULL,
      wholesale_price NUMERIC(14,2) DEFAULT 0,
      sale_price NUMERIC(14,2) DEFAULT 0,
      description TEXT,
      created_at TIMESTAMP DEFAULT NOW(),
      updated_at TIMESTAMP DEFAULT NOW()
    );
  `;
  const rawItemsQuery = `
    CREATE TABLE IF NOT EXISTS manufacturing_raw_items (
      id SERIAL PRIMARY KEY,
      manufacturing_id INTEGER NOT NULL REFERENCES manufacturing(id) ON DELETE CASCADE,
      item_name VARCHAR(180) NOT NULL,
      item_type VARCHAR(30) NOT NULL DEFAULT 'item',
      quantity NUMERIC(14,2) DEFAULT 1,
      unit VARCHAR(80),
      rate NUMERIC(14,2) DEFAULT 0,
      discount NUMERIC(14,2) DEFAULT 0,
      amount NUMERIC(14,2) DEFAULT 0,
      created_at TIMESTAMP DEFAULT NOW(),
      updated_at TIMESTAMP DEFAULT NOW()
    );
  `;

  await pool.query(manufacturingQuery);
  await pool.query(rawItemsQuery);

  // Production runs: the finished catalogue item, how many were made, what they cost, and an
  // idempotency key so a retried request cannot move stock twice. Recipe-only rows keep these NULL.
  const alterQueries = [
    `ALTER TABLE manufacturing ADD COLUMN IF NOT EXISTS item_id INTEGER REFERENCES item_catalog(id) ON DELETE SET NULL`,
    `ALTER TABLE manufacturing ADD COLUMN IF NOT EXISTS quantity NUMERIC(14,2)`,
    `ALTER TABLE manufacturing ADD COLUMN IF NOT EXISTS total_cost NUMERIC(14,2)`,
    `ALTER TABLE manufacturing ADD COLUMN IF NOT EXISTS unit_cost NUMERIC(14,2)`,
    `ALTER TABLE manufacturing ADD COLUMN IF NOT EXISTS mfg_date DATE`,
    `ALTER TABLE manufacturing ADD COLUMN IF NOT EXISTS request_key VARCHAR(64)`,
    `CREATE UNIQUE INDEX IF NOT EXISTS manufacturing_user_request_key_idx
       ON manufacturing (user_id, request_key) WHERE request_key IS NOT NULL`,
    `ALTER TABLE manufacturing_raw_items ADD COLUMN IF NOT EXISTS item_id INTEGER REFERENCES item_catalog(id) ON DELETE SET NULL`,
  ];
  for (const query of alterQueries) {
    await pool.query(query);
  }
};

const round2 = (value) => Math.round((Number(value) || 0) * 100) / 100;

const httpError = (statusCode, message) => {
  const error = new Error(message);
  error.statusCode = statusCode;
  return error;
};

const findManufacturingByRequestKey = async (db, { userId, requestKey }) => {
  const { rows } = await db.query(
    `SELECT * FROM manufacturing WHERE user_id = $1 AND request_key = $2 LIMIT 1`,
    [userId, requestKey]
  );
  return rows[0] || null;
};

/**
 * Records a production run and moves stock in one transaction:
 *   - each raw product's stock goes down by the quantity consumed,
 *   - the finished product's stock goes up by the quantity produced.
 * Cost uses each material's purchase_price (the cost basis the stock and profit reports use).
 * Services may be listed as cost lines (e.g. labour) but never move stock.
 * Nothing is written if any material is short; a repeated request_key returns the first run.
 */
const produceManufacturing = async ({
  userId,
  requestKey,
  mfgDate,
  quantity,
  finishedItemId,
  newItem,
  wholesalePrice,
  salePrice,
  updateItemCost,
  description,
  rawItems,
}) => {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");

    if (requestKey) {
      // Serialise concurrent retries of the same request before checking for an earlier run.
      await client.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [`mfg:${userId}:${requestKey}`]);
      const earlier = await findManufacturingByRequestKey(client, { userId, requestKey });
      if (earlier) {
        await client.query("ROLLBACK");
        return { manufacturing: earlier, alreadyExists: true };
      }
    }

    const rawIds = [...new Set(rawItems.map((item) => item.item_id))];
    const lockIds = [...new Set([...rawIds, ...(finishedItemId ? [finishedItemId] : [])])];
    // Lock every touched item in id order so parallel runs cannot deadlock or oversell.
    const { rows: catalogRows } = await client.query(
      `SELECT * FROM item_catalog WHERE user_id = $1 AND id = ANY($2::int[]) ORDER BY id FOR UPDATE`,
      [userId, lockIds]
    );
    const catalog = new Map(catalogRows.map((row) => [row.id, row]));

    let finished = null;
    if (finishedItemId) {
      finished = catalog.get(finishedItemId);
      if (!finished) throw httpError(404, "Finished item not found");
      if ((finished.item_type || "product") !== "product") {
        throw httpError(400, "The finished item must be a product, not a service");
      }
      if (rawIds.includes(finishedItemId)) {
        throw httpError(400, `"${finished.item_name}" cannot be both the finished item and a material`);
      }
    }

    // Cost every line from the catalogue and total the stock each product needs.
    const needed = new Map();
    const lines = rawItems.map((line) => {
      const item = catalog.get(line.item_id);
      if (!item) throw httpError(404, "One of the selected materials no longer exists");
      const isService = (item.item_type || "product") === "service";
      const rate = round2(item.purchase_price);
      if (!isService) needed.set(item.id, round2((needed.get(item.id) || 0) + line.quantity));
      return {
        item_id: item.id,
        item_name: item.item_name,
        item_type: isService ? "service" : "item",
        quantity: line.quantity,
        unit: item.item_unit || null,
        rate,
        discount: 0,
        amount: round2(line.quantity * rate),
      };
    });

    const shortages = [];
    for (const [itemId, qty] of needed) {
      const item = catalog.get(itemId);
      const available = Number(item.opening_stock) || 0;
      if (qty > available) {
        const unit = item.item_unit ? ` ${item.item_unit}` : "";
        shortages.push(`${item.item_name} (need ${qty}${unit}, available ${available}${unit})`);
      }
    }
    if (shortages.length) {
      throw httpError(422, `Not enough stock: ${shortages.join("; ")}`);
    }

    const totalCost = round2(lines.reduce((sum, line) => sum + line.amount, 0));
    const unitCost = round2(totalCost / quantity);

    if (finished) {
      const { rows } = await client.query(
        `
          UPDATE item_catalog
          SET opening_stock = COALESCE(opening_stock, 0) + $1,
              purchase_price = CASE WHEN $2::boolean THEN $3 ELSE purchase_price END,
              wholesale_price = COALESCE($4, wholesale_price),
              sale_price = COALESCE($5, sale_price),
              updated_at = NOW()
          WHERE id = $6 AND user_id = $7
          RETURNING *;
        `,
        [quantity, Boolean(updateItemCost), unitCost, wholesalePrice, salePrice, finished.id, userId]
      );
      finished = rows[0];
    } else {
      const { rows } = await client.query(
        `
          INSERT INTO item_catalog (
            user_id, item_type, item_name, item_code, item_unit, item_category,
            sale_price, purchase_price, wholesale_price, opening_stock, as_of_date, at_price
          )
          VALUES ($1, 'product', $2, $3, $4, $5, $6, $7, $8, $9, $10, $7)
          RETURNING *;
        `,
        [
          userId,
          newItem.name,
          newItem.code,
          newItem.unit || null,
          newItem.category || null,
          salePrice || 0,
          unitCost,
          wholesalePrice || 0,
          quantity,
          mfgDate,
        ]
      );
      finished = rows[0];
    }

    for (const [itemId, qty] of needed) {
      await client.query(
        `UPDATE item_catalog SET opening_stock = COALESCE(opening_stock, 0) - $1, updated_at = NOW()
         WHERE id = $2 AND user_id = $3`,
        [qty, itemId, userId]
      );
    }

    const { rows: mfgRows } = await client.query(
      `
        INSERT INTO manufacturing (
          user_id, name, wholesale_price, sale_price, description,
          item_id, quantity, total_cost, unit_cost, mfg_date, request_key
        )
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
        RETURNING *;
      `,
      [
        userId,
        finished.item_name,
        finished.wholesale_price || 0,
        finished.sale_price || 0,
        description || null,
        finished.id,
        quantity,
        totalCost,
        unitCost,
        mfgDate,
        requestKey || null,
      ]
    );
    const manufacturing = mfgRows[0];

    for (const line of lines) {
      await client.query(
        `
          INSERT INTO manufacturing_raw_items (
            manufacturing_id, item_id, item_name, item_type, quantity, unit, rate, discount, amount
          )
          VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9);
        `,
        [
          manufacturing.id,
          line.item_id,
          line.item_name,
          line.item_type,
          line.quantity,
          line.unit,
          line.rate,
          line.discount,
          line.amount,
        ]
      );
    }

    await client.query("COMMIT");
    return {
      manufacturing: { ...manufacturing, raw_items: lines },
      finishedItem: finished,
      alreadyExists: false,
    };
  } catch (error) {
    await client.query("ROLLBACK");
    // Lost a race on the unique request key: the other request already did the work.
    if (error.code === "23505" && requestKey) {
      const earlier = await findManufacturingByRequestKey(pool, { userId, requestKey });
      if (earlier) return { manufacturing: earlier, alreadyExists: true };
    }
    throw error;
  } finally {
    client.release();
  }
};

const createManufacturing = async ({
  userId,
  name,
  wholesalePrice,
  salePrice,
  description,
  rawItems,
}) => {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");

    const createQuery = `
      INSERT INTO manufacturing (user_id, name, wholesale_price, sale_price, description)
      VALUES ($1, $2, $3, $4, $5)
      RETURNING *;
    `;
    const createValues = [userId, name, wholesalePrice || 0, salePrice || 0, description || null];
    const { rows } = await client.query(createQuery, createValues);
    const manufacturing = rows[0] || null;

    if (manufacturing && Array.isArray(rawItems) && rawItems.length > 0) {
      const rawInsertQuery = `
        INSERT INTO manufacturing_raw_items (
          manufacturing_id, item_name, item_type, quantity, unit, rate, discount, amount
        )
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8);
      `;
      for (const item of rawItems) {
        await client.query(rawInsertQuery, [
          manufacturing.id,
          item.item_name,
          item.item_type || "item",
          item.quantity || 1,
          item.unit || null,
          item.rate || 0,
          item.discount || 0,
          item.amount || 0,
        ]);
      }
    }

    await client.query("COMMIT");
    return manufacturing;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
};

const findManufacturingByUserId = async (userId) => {
  const query = `
    SELECT *
    FROM manufacturing
    WHERE user_id = $1
    ORDER BY id DESC;
  `;
  const { rows } = await pool.query(query, [userId]);
  return rows;
};

const findRawItemsByManufacturingIds = async (manufacturingIds) => {
  if (!Array.isArray(manufacturingIds) || manufacturingIds.length === 0) return [];
  const query = `
    SELECT *
    FROM manufacturing_raw_items
    WHERE manufacturing_id = ANY($1::int[])
    ORDER BY id ASC;
  `;
  const { rows } = await pool.query(query, [manufacturingIds]);
  return rows;
};

module.exports = {
  createManufacturingTables,
  createManufacturing,
  produceManufacturing,
  findManufacturingByUserId,
  findRawItemsByManufacturingIds,
};
