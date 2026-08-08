// otp-service: sends OTP via mock-gateway, verifies, locks after N wrong attempts
const path = require("path");
const express = require("express");
const { z } = require("zod");

const shared = require("@cinemaseat/shared");
const {
  makeLogger, makeHttpLogger, getPool,
  callService, validate, authRequired, requireInternal,
  notFound, errorHandler,
} = shared;

const logger = makeLogger("otp-service");
const MAX_ATTEMPTS = Number(process.env.MAX_ATTEMPTS || 5);
const GATEWAY = process.env.GATEWAY_URL || "http://gateway:9000";

async function main() {
  await require(path.join(__dirname, "migrate.js"))();

  const app = express();
  app.use(makeHttpLogger(logger));
  const { httpMetricsMiddleware, metricsHandler } = shared.makeMetrics("otp-service");
  app.use(httpMetricsMiddleware);
  app.use(express.json({ limit: "64kb" }));

  app.get("/health", async (_req, res) => {
    try {
      await getPool().query("SELECT 1");
      res.json({ status: "ok", service: "otp-service" });
    } catch (e) {
      res.status(503).json({ status: "down", error: e.message });
    }
  });
  app.get("/metrics", metricsHandler);

  // user-initiated send (rate-limited upstream via gateway)
  const sendBody = z.object({
    phone: z.string().min(6).max(20),
    ref: z.string().min(1).max(120),
  });

  app.post("/api/otp/send", authRequired, validate(sendBody), async (req, res, next) => {
    try {
      const { phone, ref } = req.body;
      // upsert a PENDING row
      await getPool().query(
        `INSERT INTO otp.otp_verifications(ref, phone, status, attempts)
         VALUES ($1,$2,'PENDING',0)
         ON CONFLICT (ref) DO UPDATE
            SET phone = EXCLUDED.phone,
                status = CASE WHEN otp.otp_verifications.status IN ('VERIFIED','LOCKED')
                              THEN otp.otp_verifications.status
                              ELSE 'PENDING' END,
                attempts = CASE WHEN otp.otp_verifications.status IN ('VERIFIED','LOCKED')
                                THEN otp.otp_verifications.attempts
                                ELSE 0 END,
                updated_at = now()`,
        [ref, phone]
      );
      const r = await callService(`${GATEWAY}/otp/send`, {
        method: "POST",
        body: { phone, ref },
        timeoutMs: 4000,
      });
      await getPool().query(
        `UPDATE otp.otp_verifications SET gateway_ref = $2, updated_at = now() WHERE ref = $1`,
        [ref, r.ref || null]
      );
      res.status(202).json({ status: "SENT", gateway_ref: r.ref, ttl_seconds: r.ttl_seconds || 60 });
    } catch (e) {
      if (e.status === 429) return res.status(429).json({ error: "rate_limited" });
      next(e);
    }
  });

  const verifyBody = z.object({
    ref: z.string().min(1).max(120),
    code: z.string().min(4).max(10),
  });

  app.post("/api/otp/verify", authRequired, validate(verifyBody), async (req, res, next) => {
    try {
      const { ref, code } = req.body;
      const r = await getPool().query(
        `SELECT ref, phone, status, attempts FROM otp.otp_verifications WHERE ref = $1`,
        [ref]
      );
      if (r.rows.length === 0) return res.status(404).json({ error: "no_otp_for_ref" });
      const row = r.rows[0];
      if (row.status === "VERIFIED") return res.json({ status: "VERIFIED", idempotent: true });
      if (row.status === "LOCKED")   return res.status(423).json({ error: "locked" });

      try {
        await callService(`${GATEWAY}/otp/verify`, {
          method: "POST",
          body: { ref: row.gateway_ref || ref, code },
          timeoutMs: 4000,
        });
      } catch (e) {
        if (e.upstream && (e.upstream.status === "FAILED" || e.upstream.error === "invalid_code")) {
          const newAttempts = row.attempts + 1;
          const newStatus = newAttempts >= MAX_ATTEMPTS ? "LOCKED" : "FAILED";
          await getPool().query(
            `UPDATE otp.otp_verifications SET attempts=$2, status=$3, updated_at=now() WHERE ref=$1`,
            [ref, newAttempts, newStatus]
          );
          if (newStatus === "LOCKED") return res.status(423).json({ error: "locked", attempts: newAttempts });
          return res.status(400).json({ error: "invalid_code", attempts: newAttempts, attempts_left: MAX_ATTEMPTS - newAttempts });
        }
        throw e;
      }

      await getPool().query(
        `UPDATE otp.otp_verifications SET status='VERIFIED', attempts=attempts+1, verified_at=now(), updated_at=now() WHERE ref=$1`,
        [ref]
      );
      res.json({ status: "VERIFIED" });
    } catch (e) { next(e); }
  });

  // internal helper for bookings-service: status-only lookup
  app.get("/internal/otp/status/:ref", requireInternal, async (req, res, next) => {
    try {
      const r = await getPool().query(
        `SELECT ref, phone, status, attempts FROM otp.otp_verifications WHERE ref = $1`,
        [req.params.ref]
      );
      if (r.rows.length === 0) return res.status(404).json({ error: "not_found" });
      res.json(r.rows[0]);
    } catch (e) { next(e); }
  });

  // internal: send (called by bookings-service, no user JWT required)
  const internalSendBody = z.object({
    phone: z.string().min(6).max(20),
    ref: z.string().min(1).max(120),
  });

  app.post("/internal/otp/send", requireInternal, validate(internalSendBody), async (req, res, next) => {
    try {
      const { phone, ref } = req.body;
      await getPool().query(
        `INSERT INTO otp.otp_verifications(ref, phone, status, attempts)
         VALUES ($1,$2,'PENDING',0)
         ON CONFLICT (ref) DO UPDATE
            SET phone = EXCLUDED.phone,
                status = CASE WHEN otp.otp_verifications.status IN ('VERIFIED','LOCKED')
                              THEN otp.otp_verifications.status
                              ELSE 'PENDING' END,
                attempts = CASE WHEN otp.otp_verifications.status IN ('VERIFIED','LOCKED')
                                THEN otp.otp_verifications.attempts
                                ELSE 0 END,
                updated_at = now()`,
        [ref, phone]
      );
      const r = await callService(`${GATEWAY}/otp/send`, {
        method: "POST",
        body: { phone, ref },
        timeoutMs: 4000,
      });
      await getPool().query(
        `UPDATE otp.otp_verifications SET gateway_ref = $2, updated_at = now() WHERE ref = $1`,
        [ref, r.ref || null]
      );
      res.status(202).json({ status: "SENT", ref, gateway_ref: r.ref, ttl_seconds: r.ttl_seconds || 60 });
    } catch (e) {
      if (e.status === 429) return res.status(429).json({ error: "rate_limited" });
      next(e);
    }
  });

  // internal: verify (called by bookings-service, no user JWT required)
  const internalVerifyBody = z.object({
    ref: z.string().min(1).max(120),
    code: z.string().min(4).max(10),
  });

  app.post("/internal/otp/verify", requireInternal, validate(internalVerifyBody), async (req, res, next) => {
    try {
      const { ref, code } = req.body;
      const r = await getPool().query(
        `SELECT ref, phone, status, attempts, gateway_ref FROM otp.otp_verifications WHERE ref = $1`,
        [ref]
      );
      if (r.rows.length === 0) return res.status(404).json({ error: "no_otp_for_ref" });
      const row = r.rows[0];
      if (row.status === "VERIFIED") return res.json({ status: "VERIFIED", idempotent: true });
      if (row.status === "LOCKED")   return res.status(423).json({ error: "locked" });

      try {
        await callService(`${GATEWAY}/otp/verify`, {
          method: "POST",
          body: { ref: row.gateway_ref || ref, code },
          timeoutMs: 4000,
        });
      } catch (e) {
        if (e.upstream && (e.upstream.status === "FAILED" || e.upstream.error === "invalid_code")) {
          const newAttempts = row.attempts + 1;
          const newStatus = newAttempts >= MAX_ATTEMPTS ? "LOCKED" : "FAILED";
          await getPool().query(
            `UPDATE otp.otp_verifications SET attempts=$2, status=$3, updated_at=now() WHERE ref=$1`,
            [ref, newAttempts, newStatus]
          );
          if (newStatus === "LOCKED") return res.status(423).json({ error: "locked", attempts: newAttempts });
          return res.status(400).json({ error: "invalid_code", attempts: newAttempts, attempts_left: MAX_ATTEMPTS - newAttempts });
        }
        throw e;
      }

      await getPool().query(
        `UPDATE otp.otp_verifications SET status='VERIFIED', attempts=attempts+1, verified_at=now(), updated_at=now() WHERE ref=$1`,
        [ref]
      );
      res.json({ status: "VERIFIED" });
    } catch (e) { next(e); }
  });

  app.use(notFound);
  app.use(errorHandler(logger));

  const port = Number(process.env.PORT || 4004);
  app.listen(port, () => logger.info({ port, max_attempts: MAX_ATTEMPTS }, "otp-service listening"));
}

main().catch((e) => {
  logger.error({ err: e.message }, "otp-service failed to start");
  process.exit(1);
});