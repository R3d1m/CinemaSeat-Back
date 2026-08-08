// hold-expiry sweeper - background process inside the seats-service container
// Runs every SWEEP_INTERVAL_SECONDS, marks HELD seats whose held_until < now as AVAILABLE.
// Same image, second process via `command:` override in docker-compose.

const { getPool, cacheDelPattern, getPublisher, makeLogger } = require("@cinemaseat/shared");

const logger = makeLogger("seats-sweeper");
const INTERVAL = Number(process.env.SWEEP_INTERVAL_SECONDS || 5) * 1000;

async function sweepOnce() {
  const r = await getPool().query(
    `UPDATE seats.seat_status
        SET status='AVAILABLE', held_by=NULL, held_until=NULL, booking_id=NULL, updated_at=now()
      WHERE status = 'HELD' AND held_until < now()
      RETURNING seat_id, show_id`
  );
  if (r.rowCount > 0) {
    const byShow = new Map();
    for (const row of r.rows) {
      if (!byShow.has(row.show_id)) byShow.set(row.show_id, []);
      byShow.get(row.show_id).push(row.seat_id);
    }
    for (const [showId, seats] of byShow) {
      await cacheDelPattern(`seats:map:${showId}`);
      try {
        const pub = getPublisher();
        if (pub) await pub.publish(`seats:events:${showId}`, JSON.stringify({ type: "expired", seats }));
      } catch {}
    }
    logger.info({ count: r.rowCount, shows: byShow.size }, "swept expired holds");
  }
}

(async () => {
  // wait briefly for db to be reachable
  await new Promise((r) => setTimeout(r, 1500));
  logger.info({ interval_ms: INTERVAL }, "seats-sweeper starting");
  // run immediately, then on interval
  await sweepOnce().catch((e) => logger.warn({ err: e.message }, "sweep err"));
  setInterval(() => {
    sweepOnce().catch((e) => logger.warn({ err: e.message }, "sweep err"));
  }, INTERVAL);
})();