// catalog-service - read-heavy browse, Redis cache
const path = require("path");
const express = require("express");

const shared = require("@cinemaseat/shared");
const {
  makeLogger, makeHttpLogger, getPool,
  cacheGetJSON, cacheSetJSON,
  notFound, errorHandler, authOptional,
} = shared;

const logger = makeLogger("catalog-service");
const TTL = Number(process.env.CACHE_TTL_SECONDS || 60);

async function main() {
  await require(path.join(__dirname, "migrate.js"))();

  const app = express();
  app.use(makeHttpLogger(logger));
  const { httpMetricsMiddleware, metricsHandler } = shared.makeMetrics("catalog-service");
  app.use(httpMetricsMiddleware);
  app.use(express.json({ limit: "64kb" }));

  app.get("/health", async (_req, res) => {
    try {
      await getPool().query("SELECT 1");
      res.json({ status: "ok", service: "catalog-service" });
    } catch (e) {
      res.status(503).json({ status: "down", error: e.message });
    }
  });
  app.get("/metrics", metricsHandler);

  app.get("/api/catalog/movies", authOptional, async (_req, res, next) => {
    try {
      const key = "catalog:movies:all";
      const cached = await cacheGetJSON(key);
      if (cached) return res.json({ movies: cached, cached: true });
      const r = await getPool().query(`SELECT id, title, description, duration_min, poster_url FROM catalog.movies ORDER BY created_at`);
      await cacheSetJSON(key, r.rows, TTL);
      res.json({ movies: r.rows, cached: false });
    } catch (e) { next(e); }
  });

  app.get("/api/catalog/theatres", authOptional, async (_req, res, next) => {
    try {
      const r = await getPool().query(`SELECT id, name, city, address FROM catalog.theatres ORDER BY name`);
      res.json({ theatres: r.rows });
    } catch (e) { next(e); }
  });

  app.get("/api/catalog/shows", authOptional, async (req, res, next) => {
    try {
      const movieId = req.query.movie_id || null;
      const params = [];
      let where = "";
      if (movieId) {
        params.push(movieId);
        where = "WHERE s.movie_id = $1";
      }
      const r = await getPool().query(
        `SELECT s.id, s.movie_id, s.screen_id, s.starts_at, s.price_cents,
                m.title as movie_title, m.duration_min, m.poster_url,
                sc.name as screen_name, sc.rows_count, sc.cols_count,
                th.name as theatre_name, th.city
           FROM catalog.shows s
           JOIN catalog.movies m  ON m.id = s.movie_id
           JOIN catalog.screens sc ON sc.id = s.screen_id
           JOIN catalog.theatres th ON th.id = sc.theatre_id
           ${where}
           ORDER BY s.starts_at`,
        params
      );
      res.json({ shows: r.rows });
    } catch (e) { next(e); }
  });

  app.get("/api/shows/:id", authOptional, async (req, res, next) => {
    try {
      const key = `catalog:show:${req.params.id}`;
      const cached = await cacheGetJSON(key);
      if (cached) return res.json({ show: cached.show, seats: cached.seats, cached: true });
      const sr = await getPool().query(
        `SELECT s.id, s.movie_id, s.screen_id, s.starts_at, s.price_cents,
                m.title as movie_title, m.duration_min, m.poster_url,
                sc.name as screen_name, sc.rows_count, sc.cols_count,
                th.name as theatre_name, th.city
           FROM catalog.shows s
           JOIN catalog.movies m  ON m.id = s.movie_id
           JOIN catalog.screens sc ON sc.id = s.screen_id
           JOIN catalog.theatres th ON th.id = sc.theatre_id
          WHERE s.id = $1`,
        [req.params.id]
      );
      if (sr.rows.length === 0) return res.status(404).json({ error: "show_not_found" });
      const seatsr = await getPool().query(
        `SELECT id, row_label, col_number, seat_label
           FROM catalog.seats
          WHERE screen_id = $1
          ORDER BY row_label, col_number`,
        [sr.rows[0].screen_id]
      );
      const payload = { show: sr.rows[0], seats: seatsr.rows };
      await cacheSetJSON(key, payload, TTL);
      res.json({ ...payload, cached: false });
    } catch (e) { next(e); }
  });

  // internal: list seat ids for a screen (called by seats-service during show creation? not used right now)
  app.get("/internal/catalog/seats-by-screen", shared.requireInternal, async (req, res, next) => {
    try {
      const r = await getPool().query(
        `SELECT id, seat_label, row_label, col_number FROM catalog.seats WHERE screen_id = $1 ORDER BY row_label, col_number`,
        [req.query.screen_id]
      );
      res.json({ seats: r.rows });
    } catch (e) { next(e); }
  });

  app.use(notFound);
  app.use(errorHandler(logger));

  const port = Number(process.env.PORT || 4002);
  app.listen(port, () => logger.info({ port }, "catalog-service listening"));
}

main().catch((e) => {
  logger.error({ err: e.message }, "catalog-service failed to start");
  process.exit(1);
});