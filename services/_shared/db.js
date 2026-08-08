// postgres pool factory
const { Pool } = require("pg");

let _pool;
function getPool() {
  if (_pool) return _pool;
  _pool = new Pool({
    connectionString: process.env.DB_URL,
    max: 10,
    idleTimeoutMillis: 30_000,
  });
  _pool.on("error", (err) => {
    // eslint-disable-next-line no-console
    console.error("[pg pool error]", err.message);
  });
  return _pool;
}

async function withTx(fn) {
  const client = await getPool().connect();
  try {
    await client.query("BEGIN");
    const out = await fn(client);
    await client.query("COMMIT");
    return out;
  } catch (e) {
    await client.query("ROLLBACK");
    throw e;
  } finally {
    client.release();
  }
}

module.exports = { getPool, withTx };