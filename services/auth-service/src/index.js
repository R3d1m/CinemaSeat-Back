// auth-service - signup/login, JWT issuance
const path = require("path");
const express = require("express");
const bcrypt = require("bcryptjs");
const { z } = require("zod");

const shared = require("@cinemaseat/shared");
const { makeLogger, makeHttpLogger, getPool, validate, jwtSign, notFound, errorHandler } = shared;

const logger = makeLogger("auth-service");

async function main() {
  // run migrations on entrypoint (idempotent)
  await require(path.join(__dirname, "migrate.js"))();

  const app = express();
  app.use(makeHttpLogger(logger));
  const { httpMetricsMiddleware, metricsHandler } = shared.makeMetrics("auth-service");
  app.use(httpMetricsMiddleware);
  app.use(express.json({ limit: "64kb" }));

  app.get("/health", async (_req, res) => {
    try {
      await getPool().query("SELECT 1");
      res.json({ status: "ok", service: "auth-service" });
    } catch (e) {
      res.status(503).json({ status: "down", error: e.message });
    }
  });
  app.get("/metrics", metricsHandler);

  const signupBody = z.object({
    email: z.string().email(),
    password: z.string().min(8).max(200),
    display_name: z.string().min(1).max(80).optional(),
  });

  app.post("/api/auth/signup", validate(signupBody), async (req, res, next) => {
    try {
      const { email, password, display_name } = req.body;
      const hash = await bcrypt.hash(password, 10);
      let row;
      try {
        const r = await getPool().query(
          `INSERT INTO auth.users(email, password, display_name)
           VALUES (lower($1), $2, $3)
           RETURNING id, email, display_name`,
          [email, hash, display_name || null]
        );
        row = r.rows[0];
      } catch (e) {
        if (e.code === "23505") return res.status(409).json({ error: "email_taken" });
        throw e;
      }
      const token = jwtSign({ sub: row.id, email: row.email, name: row.display_name });
      res.status(201).json({ user: { id: row.id, email: row.email, display_name: row.display_name }, token });
    } catch (e) {
      next(e);
    }
  });

  const loginBody = z.object({
    email: z.string().email(),
    password: z.string().min(1).max(200),
  });

  app.post("/api/auth/login", validate(loginBody), async (req, res, next) => {
    try {
      const { email, password } = req.body;
      const r = await getPool().query(
        `SELECT id, email, password, display_name FROM auth.users WHERE email = lower($1)`,
        [email]
      );
      const row = r.rows[0];
      if (!row) return res.status(401).json({ error: "invalid_credentials" });
      const ok = await bcrypt.compare(password, row.password);
      if (!ok) return res.status(401).json({ error: "invalid_credentials" });
      const token = jwtSign({ sub: row.id, email: row.email, name: row.display_name });
      res.json({ user: { id: row.id, email: row.email, display_name: row.display_name }, token });
    } catch (e) {
      next(e);
    }
  });

  app.get("/api/auth/me", shared.authRequired, (req, res) => {
    res.json({ user: { id: req.user.sub, email: req.user.email, name: req.user.name } });
  });

  app.use(notFound);
  app.use(errorHandler(logger));

  const port = Number(process.env.PORT || 4001);
  app.listen(port, () => logger.info({ port }, "auth-service listening"));
}

main().catch((e) => {
  logger.error({ err: e.message }, "auth-service failed to start");
  process.exit(1);
});