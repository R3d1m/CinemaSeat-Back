// tiny migration runner - reads all *.sql files in a directory and runs them in order
// uses IF NOT EXISTS guards to make re-runs idempotent
const fs = require("fs");
const path = require("path");
const { getPool } = require("./db");

async function runMigrations(dir) {
  const pool = getPool();
  const files = fs.readdirSync(dir).filter((f) => f.endsWith(".sql")).sort();
  for (const f of files) {
    const sql = fs.readFileSync(path.join(dir, f), "utf8");
    process.stdout.write(`[migrate] ${f}\n`);
    await pool.query(sql);
  }
}

module.exports = { runMigrations };