// seed seat_status for all shows x seats; idempotent (ON CONFLICT DO NOTHING)
const path = require("path");
const { getPool } = require("@cinemaseat/shared");

(async () => {
  await require(path.join(__dirname, "migrate.js"))();
  const pool = getPool();
  const r = await pool.query(`
    INSERT INTO seats.seat_status(seat_id, show_id, status)
    SELECT st.id, sh.id, 'AVAILABLE'
    FROM catalog.shows sh
    JOIN catalog.screens sc ON sc.id = sh.screen_id
    JOIN catalog.seats st ON st.screen_id = sc.screen_id
    ON CONFLICT (seat_id, show_id) DO NOTHING
  `);
  process.stdout.write(`[seats] seed: inserted ${r.rowCount} seat_status rows\n`);
  process.exit(0);
})().catch((e) => {
  process.stderr.write(`[seats] seed failed: ${e.message}\n`);
  process.exit(1);
});