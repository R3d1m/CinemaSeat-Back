// payments-service
// POST /api/payments/charge { booking_id, amount_cents, currency? } - user-facing, idempotent
// POST /api/payments/webhook - mock gateway callback (HMAC verified)
// internal /internal/payments/:id - read
//
// callback_url sent to gateway uses compose service name "payments-service" so mock gateway can hit us.

const path = require("path");
const express = require("express");
const { z } = require("zod");

const shared = require("@cinemaseat/shared");
const {
  makeLogger, makeHttpLogger, getPool,
  callService, validate, verifyHmac, authRequired, requireInternal,
  notFound, errorHandler,
} = shared;

const logger = makeLogger("payments-service");
const GATEWAY = process.env.GATEWAY_URL || "http://gateway:9000";
const GATEWAY_SECRET = process.env.GATEWAY_SECRET || "cinemaseat-shared-secret";
const BOOKINGS_INTERNAL = process.env.BOOKINGS_INTERNAL_URL || "http://bookings-service:4006";

// call bookings-service with the internal token + propagate request_id
async function notifyBookings(bookingId, status, paymentId, requestId) {
  try {
    const headers = requestId ? { requestId } : {};
    await callService(`${BOOKINGS_INTERNAL}/internal/bookings/${bookingId}/payment-result`, {
      method: "POST",
      body: { status, payment_id: paymentId },
      headers,
      timeoutMs: 4000,
    });
  } catch (e) {
    logger.warn({ err: e.message, bookingId, status }, "notify bookings-service failed");
  }
}

async function main() {
  const app = express();
  app.use(makeHttpLogger(logger));
  const { httpMetricsMiddleware, metricsHandler } = shared.makeMetrics("payments-service");
  app.use(httpMetricsMiddleware);

  app.get("/health", async (_req, res) => {
    try {
      await getPool().query("SELECT 1");
      res.json({ status: "ok", service: "payments-service" });
    } catch (e) {
      res.status(503).json({ status: "down", error: e.message });
    }
  });
  app.get("/metrics", metricsHandler);

  // IMPORTANT: webhook needs RAW body for HMAC, so register express.raw() BEFORE express.json()
  app.post(
    "/api/payments/webhook",
    express.raw({ type: "application/json", limit: "256kb" }),
    async (req, res, next) => {
      try {
        const raw = req.body; // Buffer
        const sig = req.get("x-signature");
        if (!verifyHmac(raw, sig, GATEWAY_SECRET)) {
          return res.status(401).json({ error: "bad_signature" });
        }
        let payload;
        try {
          payload = JSON.parse(raw.toString("utf8"));
        } catch {
          return res.status(400).json({ error: "bad_json" });
        }
        const eventId = payload.event_id || payload.id;
        const bookingRef = payload.booking_ref;
        const gwStatus = (payload.status || "").toUpperCase();
        if (!eventId || !bookingRef || !gwStatus) {
          return res.status(400).json({ error: "missing_fields" });
        }
        // dedup
        const r = await getPool().query(
          `INSERT INTO payments.processed_events(event_id) VALUES ($1)
             ON CONFLICT (event_id) DO NOTHING
           RETURNING event_id`,
          [eventId]
        );
        if (r.rowCount === 0) {
          logger.info({ eventId }, "webhook duplicate ignored");
          return res.status(200).json({ ok: true, duplicate: true });
        }
        // update payment row by booking_ref -> idempotency_key
        const newStatus = gwStatus === "SUCCEEDED" ? "SUCCEEDED"
                        : gwStatus === "FAILED"    ? "FAILED"
                        : gwStatus === "REFUNDED"  ? "REFUNDED"
                        : null;
        if (!newStatus) return res.status(400).json({ error: "unknown_status" });
        const upd = await getPool().query(
          `UPDATE payments.payments
              SET status = $2,
                  gateway_payment_id = COALESCE($3, gateway_payment_id),
                  raw_gateway_response = raw_gateway_response || $4::jsonb,
                  updated_at = now()
            WHERE idempotency_key = $1
            RETURNING id, booking_id, status`,
          [bookingRef, newStatus, payload.payment_id || null, JSON.stringify(payload)]
        );
        // notify bookings-service (idempotent on its end)
        const bookingId = upd.rows[0]?.booking_id || bookingRef;
        const paymentId = upd.rows[0]?.id || null;
        const requestId = req.get("x-request-id") || "";
        // do not block the webhook return on this; fire and forget
        notifyBookings(bookingId, newStatus, paymentId, requestId).catch(() => {});
        res.status(200).json({ ok: true });
      } catch (e) { next(e); }
    }
  );

  // now normal JSON parsing for the rest
  app.use(express.json({ limit: "64kb" }));

  // user-facing charge initiation
  const chargeBody = z.object({
    booking_id: z.string().uuid(),
    amount_cents: z.number().int().positive().max(1_000_000),
    currency: z.string().length(3).optional(),
  });

  app.post(
    "/api/payments/charge",
    authRequired,
    validate(chargeBody),
    async (req, res, next) => {
      try {
        const { booking_id, amount_cents, currency } = req.body;
        const cur = currency || "INR";
        // insert as PENDING; idempotent on booking_id (idempotency_key = booking_id)
        const inserted = await getPool().query(
          `INSERT INTO payments.payments(booking_id, amount_cents, currency, status, idempotency_key)
           VALUES ($1,$2,$3,'PENDING',$1)
           ON CONFLICT (idempotency_key) DO NOTHING
           RETURNING id`,
          [booking_id, amount_cents, cur]
        );
        let paymentId;
        if (inserted.rowCount === 0) {
          const existing = await getPool().query(
            `SELECT id, status FROM payments.payments WHERE idempotency_key = $1`,
            [booking_id]
          );
          paymentId = existing.rows[0].id;
          if (existing.rows[0].status === "SUCCEEDED") {
            return res.status(200).json({ payment_id: paymentId, status: "SUCCEEDED", idempotent: true });
          }
          if (existing.rows[0].status === "PENDING") {
            return res.status(202).json({ payment_id: paymentId, status: "PENDING", idempotent: true });
          }
        } else {
          paymentId = inserted.rows[0].id;
        }

        // call mock gateway - the callback_url MUST be reachable from the gateway (compose svc name)
        const callbackUrl = `http://payments-service:4005/api/payments/webhook`;
        const gwResp = await callService(`${GATEWAY}/charge`, {
          method: "POST",
          body: {
            amount: amount_cents,
            currency: cur,
            booking_ref: booking_id,
            callback_url: callbackUrl,
          },
          headers: { "Idempotency-Key": booking_id },
          timeoutMs: 5000,
        });
        // gateway returns 202 { payment_id, status: PENDING }
        await getPool().query(
          `UPDATE payments.payments
              SET gateway_payment_id = $2, raw_gateway_response = raw_gateway_response || $3::jsonb, updated_at = now()
            WHERE id = $1`,
          [paymentId, gwResp.payment_id, JSON.stringify(gwResp)]
        );
        res.status(202).json({ payment_id: paymentId, gateway_payment_id: gwResp.payment_id, status: "PENDING" });
      } catch (e) {
        if (e.status === 402) return res.status(402).json({ error: "payment_failed" });
        next(e);
      }
    }
  );

  app.get("/api/payments/:bookingId", authRequired, async (req, res, next) => {
    try {
      const r = await getPool().query(
        `SELECT id, booking_id, amount_cents, currency, status, gateway_payment_id, created_at, updated_at
           FROM payments.payments WHERE booking_id = $1 ORDER BY created_at DESC LIMIT 1`,
        [req.params.bookingId]
      );
      if (r.rows.length === 0) return res.status(404).json({ error: "not_found" });
      res.json(r.rows[0]);
    } catch (e) { next(e); }
  });

  app.get("/internal/payments/:bookingId", requireInternal, async (req, res, next) => {
    try {
      const r = await getPool().query(
        `SELECT id, booking_id, amount_cents, currency, status, gateway_payment_id, created_at, updated_at
           FROM payments.payments WHERE booking_id = $1 ORDER BY created_at DESC LIMIT 1`,
        [req.params.bookingId]
      );
      if (r.rows.length === 0) return res.status(404).json({ error: "not_found" });
      res.json(r.rows[0]);
    } catch (e) { next(e); }
  });

  app.use(notFound);
  app.use(errorHandler(logger));

  const port = Number(process.env.PORT || 4005);
  app.listen(port, () => logger.info({ port, gateway: GATEWAY }, "payments-service listening"));
}

main().catch((e) => {
  logger.error({ err: e.message }, "payments-service failed to start");
  process.exit(1);
});