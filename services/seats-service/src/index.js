// seats-service - hot path
// GET  /api/seats/:showId                        -> current seat map (auth required)
// POST /api/seats/:showId/hold { seat_ids[], held_by, booking_id? }  -> atomic hold
// POST /internal/seats/:showId/release           -> release (internal only)
// POST /internal/seats/:showId/confirm           -> HELD -> BOOKED, idempotent (internal only)

const path = require("path");
const express = require("express");
const { z } = require("zod");

const shared = require("@cinemaseat/shared");
const {
  makeLogger, makeHttpLogger, getPool,
  cacheGetJSON, cacheSetJSON, cacheDelPattern,
  getPublisher,
  authRequired,
  validate,
  notFound, errorHandler, requireInternal,
} = shared;

const logger = makeLogger("seats-service");
const HOLD_TTL = Number(process.env.HOLD_TTL_SECONDS || 120);
const CACHE_TTL = 30;

function cacheKey(showId) { return `seats:map:${showId}`; }

async function publishSeatEvent(showId, payload) {
  try {
    const r = getPublisher();
    if (!r) return;
    await r.publish(`seats:events:${showId}`, JSON.stringify(payload));
  } catch (e) {
    logger.warn({ err: e.message }, "redis publish failed");
  }
}

// THE atomic guarantee: a single conditional UPDATE per seat, inside one transaction.
// Postgres row-level locking serializes concurrent UPDATEs on the same row,
// so under 100 concurrent holds of the same seat, exactly one wins; the rest get 0 rows.
async function performHold({ showId, seat_ids, held_by, booking_id }) {
  const client = await getPool().connect();
  try {
    await client.query("BEGIN");
    const held = [];
    const conflicts = [];
    for (const seatId of seat_ids) {
      const r = await client.query(
        `UPDATE seats.seat_status
            SET status = 'HELD',
                held_by = $1,
                held_until = now() + ($2 || ' seconds')::interval,
                booking_id = COALESCE($3, booking_id),
                updated_at = now()
          WHERE seat_id = $4 AND show_id = $5 AND status = 'AVAILABLE'
          RETURNING seat_id, held_until`,
        [held_by, String(HOLD_TTL), booking_id || null, seatId, showId]
      );
      if (r.rowCount === 1) held.push({ seat_id: seatId, held_until: r.rows[0].held_until });
      else conflicts.push(seatId);
    }
    if (conflicts.length > 0) {
      await client.query("ROLLBACK");
      return { ok: false, conflicts };
    }
    await client.query("COMMIT");
    await cacheDelPattern(cacheKey(showId));
    await publishSeatEvent(showId, { type: "held", seats: held, by: held_by });
    return { ok: true, held };
  } catch (e) {
    try { await client.query("ROLLBACK"); } catch {}
    throw e;
  } finally {
    client.release();
  }
}

async function main() {
  await require(path.join(__dirname, "migrate.js"))();

  const app = express();
  app.use(makeHttpLogger(logger));
  const { httpMetricsMiddleware, metricsHandler } = shared.makeMetrics("seats-service");
  app.use(httpMetricsMiddleware);
  app.use(express.json({ limit: "256kb" }));

  app.get("/health", async (_req, res) => {
    try {
      await getPool().query("SELECT 1");
      res.json({ status: "ok", service: "seats-service" });
    } catch (e) {
      res.status(503).json({ status: "down", error: e.message });
    }
  });
  app.get("/metrics", metricsHandler);

  app.get("/api/seats/:showId", authRequired, async (req, res, next) => {
    try {
      const showId = req.params.showId;
      const cached = await cacheGetJSON(cacheKey(showId));
      if (cached) return res.json({ show_id: showId, seats: cached, cached: true });
      const r = await getPool().query(
        `SELECT st.id as seat_id, st.row_label, st.col_number, st.seat_label,
                ss.status, ss.held_by, ss.held_until
           FROM catalog.seats st
           JOIN seats.seat_status ss
             ON ss.seat_id = st.id AND ss.show_id = $1
          WHERE st.screen_id = (SELECT screen_id FROM catalog.shows WHERE id = $1)
          ORDER BY st.row_label, st.col_number`,
        [showId]
      );
      await cacheSetJSON(cacheKey(showId), r.rows, CACHE_TTL);
      res.json({ show_id: showId, seats: r.rows, cached: false });
    } catch (e) { next(e); }
  });

  const holdBody = z.object({
    seat_ids: z.array(z.string().uuid()).min(1).max(10),
    held_by: z.string().uuid(),
    booking_id: z.string().uuid().optional(),
  });

  app.post(
    "/api/seats/:showId/hold",
    authRequired,
    validate(holdBody),
    async (req, res, next) => {
      try {
        const { showId } = req.params;
        const result = await performHold({ showId, ...req.body });
        if (!result.ok) {
          return res.status(409).json({
            error: "seats_unavailable",
            conflicts: result.conflicts,
            message: `${result.conflicts.length} seat(s) already held or booked`,
          });
        }
        res.status(201).json({ held: result.held, ttl_seconds: HOLD_TTL });
      } catch (e) { next(e); }
    }
  );

  // internal hold used by bookings-service during orchestration
  app.post(
    "/internal/seats/:showId/hold",
    requireInternal,
    validate(holdBody),
    async (req, res, next) => {
      try {
        const { showId } = req.params;
        const result = await performHold({ showId, ...req.body });
        if (!result.ok) {
          return res.status(409).json({
            error: "seats_unavailable",
            conflicts: result.conflicts,
          });
        }
        res.status(201).json({ held: result.held, ttl_seconds: HOLD_TTL });
      } catch (e) { next(e); }
    }
  );

  const releaseBody = z.object({
    held_by: z.string().uuid().optional(),
    booking_id: z.string().uuid().optional(),
    seat_ids: z.array(z.string().uuid()).optional(),
  });

  app.post(
    "/internal/seats/:showId/release",
    requireInternal,
    validate(releaseBody),
    async (req, res, next) => {
      try {
        const { showId } = req.params;
        const { held_by, booking_id, seat_ids } = req.body;
        const params = [showId];
        let where = "status = 'HELD'";
        if (held_by) { params.push(held_by); where += ` AND held_by = $${params.length}`; }
        if (booking_id) { params.push(booking_id); where += ` AND booking_id = $${params.length}`; }
        if (seat_ids?.length) {
          params.push(seat_ids);
          where += ` AND seat_id = ANY($${params.length})`;
        }
        const r = await getPool().query(
          `UPDATE seats.seat_status
              SET status='AVAILABLE', held_by=NULL, held_until=NULL, booking_id=NULL, updated_at=now()
            WHERE show_id = $1 AND ${where}
            RETURNING seat_id`,
          params
        );
        await cacheDelPattern(cacheKey(showId));
        await publishSeatEvent(showId, { type: "released", seats: r.rows });
        res.json({ released: r.rows });
      } catch (e) { next(e); }
    }
  );

  const confirmBody = z.object({
    booking_id: z.string().uuid(),
    held_by: z.string().uuid().optional(),
    seat_ids: z.array(z.string().uuid()).optional(),
  });

  app.post(
    "/internal/seats/:showId/confirm",
    requireInternal,
    validate(confirmBody),
    async (req, res, next) => {
      try {
        const { showId } = req.params;
        const { booking_id, held_by, seat_ids } = req.body;
        const already = await getPool().query(
          `SELECT seat_id FROM seats.seat_status
            WHERE show_id = $1 AND booking_id = $2 AND status = 'BOOKED'`,
          [showId, booking_id]
        );
        if (already.rows.length > 0) {
          return res.json({ confirmed: already.rows, idempotent: true });
        }
        const params = [showId, booking_id];
        let where = "status = 'HELD' AND booking_id = $2";
        if (held_by) { params.push(held_by); where += ` AND held_by = $${params.length}`; }
        if (seat_ids?.length) { params.push(seat_ids); where += ` AND seat_id = ANY($${params.length})`; }
        const r = await getPool().query(
          `UPDATE seats.seat_status
              SET status = 'BOOKED', updated_at = now()
            WHERE show_id = $1 AND ${where}
            RETURNING seat_id`,
          params
        );
        if (r.rowCount === 0) {
          return res.status(409).json({ error: "no_held_seats_to_confirm" });
        }
        await cacheDelPattern(cacheKey(showId));
        await publishSeatEvent(showId, { type: "confirmed", seats: r.rows, booking_id });
        res.json({ confirmed: r.rows });
      } catch (e) { next(e); }
    }
  );

  app.use(notFound);
  app.use(errorHandler(logger));

  const port = Number(process.env.PORT || 4003);
  app.listen(port, () => logger.info({ port, hold_ttl: HOLD_TTL }, "seats-service listening"));
}

main().catch((e) => {
  logger.error({ err: e.message }, "seats-service failed to start");
  process.exit(1);
});