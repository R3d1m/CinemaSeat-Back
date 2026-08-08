// bookings-service: saga orchestrator
//   POST /api/bookings                  - create booking, call seats-service to hold
//   POST /api/bookings/:id/verify-otp   - mark OTP_VERIFIED
//   POST /api/bookings/:id/pay          - call payments-service /charge, mark PENDING_PAYMENT
//   GET  /api/bookings/:id              - read
//   POST /internal/bookings/:id/payment-result - webhook callback from payments-service

const express = require("express");
const { z } = require("zod");

const shared = require("@cinemaseat/shared");
const {
  makeLogger, makeHttpLogger, getPool, withTx,
  callService, breaker,
  validate, authRequired, requireInternal,
  getPublisher,
  notFound, errorHandler,
} = shared;

const logger = makeLogger("bookings-service");
const SEATS = process.env.SEATS_URL || "http://seats-service:4003";
const OTP   = process.env.OTP_URL   || "http://otp-service:4004";
const PAYMENTS = process.env.PAYMENTS_URL || "http://payments-service:4005";

// circuit-breaker-wrapped downstream calls
// opossum calls the action with the same args passed to .fire(...), so we forward them.
const callSeatsHold   = breaker("seats-hold",   (body) => callService(`${SEATS}/internal/seats/${body.show_id}/hold`,   { method: "POST", body }), { timeout: 4000, errorThresholdPercentage: 50, resetTimeout: 10000 });
const callSeatsRelease = breaker("seats-release", (body) => callService(`${SEATS}/internal/seats/${body.show_id}/release`, { method: "POST", body }), { timeout: 4000, errorThresholdPercentage: 50, resetTimeout: 10000 });
const callSeatsConfirm = breaker("seats-confirm", (body) => callService(`${SEATS}/internal/seats/${body.show_id}/confirm`, { method: "POST", body }), { timeout: 4000, errorThresholdPercentage: 50, resetTimeout: 10000 });
const callPaymentsCharge = breaker("payments-charge", (body) => callService(`${PAYMENTS}/internal/payments/charge`, { method: "POST", body }), { timeout: 6000, errorThresholdPercentage: 50, resetTimeout: 10000 });
const callOtpSend = breaker("otp-send", (body) => callService(`${OTP}/internal/otp/send`, { method: "POST", body }), { timeout: 4000, errorThresholdPercentage: 50, resetTimeout: 10000 });

const HOLD_TTL_SECONDS = 120;       // user-facing hold expiry
const PRICE_CENTS = 35000;          // flat ticket price for demo

function ref() {
  // short human-friendly reference: CIN-XXXXXX (base36)
  const n = Math.floor(Math.random() * 0xffffffff).toString(36).toUpperCase().padStart(7, "0");
  return `CIN-${n}`;
}

async function publishConfirmed(booking) {
  try {
    const pub = await getPublisher();
    await pub.publish("bookings:confirmed", JSON.stringify({
      booking_id: booking.id,
      booking_ref: booking.booking_ref,
      user_id: booking.user_id,
      show_id: booking.show_id,
      amount_cents: booking.amount_cents,
      confirmed_at: booking.confirmed_at,
    }));
  } catch (e) {
    logger.warn({ err: e.message }, "publish confirmed failed");
  }
}

async function main() {
  const app = express();
  app.use(makeHttpLogger(logger));
  const { httpMetricsMiddleware, metricsHandler } = shared.makeMetrics("bookings-service");
  app.use(httpMetricsMiddleware);

  app.get("/health", async (_req, res) => {
    try { await getPool().query("SELECT 1"); res.json({ status: "ok", service: "bookings-service" }); }
    catch (e) { res.status(503).json({ status: "down", error: e.message }); }
  });
  app.get("/metrics", metricsHandler);

  app.use(express.json({ limit: "64kb" }));

  // ---------- create booking ----------
  const createBody = z.object({
    show_id: z.string().uuid(),
    seat_ids: z.array(z.string().uuid()).min(1).max(10),
    phone: z.string().min(7).max(20),
  });

  app.post(
    "/api/bookings",
    authRequired,
    validate(createBody),
    async (req, res, next) => {
      const { show_id, seat_ids, phone } = req.body;
      const userId = req.user.sub;
      const bookingRef = ref();
      try {
        // 1. create booking row in PENDING_HOLD
        const booking = await withTx(async (client) => {
          const r = await client.query(
            `INSERT INTO bookings.bookings(booking_ref, user_id, show_id, status)
             VALUES ($1,$2,$3,'PENDING_HOLD')
             RETURNING id, booking_ref, user_id, show_id, status, created_at`,
            [bookingRef, userId, show_id]
          );
          const b = r.rows[0];
          // record seats
          for (const sid of seat_ids) {
            await client.query(
              `INSERT INTO bookings.booking_seats(booking_id, show_id, seat_id) VALUES ($1,$2,$3)`,
              [b.id, show_id, sid]
            );
          }
          return b;
        });

        // 2. ask seats-service to hold
        try {
          await callSeatsHold.fire({
            show_id,
            seat_ids,
            held_by: userId,
            booking_id: booking.id,
          });
        } catch (e) {
          logger.warn({ err: e.message, status: e.status, booking_id: booking.id }, "hold failed -> FAILED");
          await getPool().query(
            `UPDATE bookings.bookings SET status='FAILED', updated_at=now() WHERE id=$1`,
            [booking.id]
          );
          if (e.status === 409) return res.status(409).json({ error: "seats_unavailable", booking_id: booking.id });
          return res.status(503).json({ error: "seats_service_unavailable", booking_id: booking.id });
        }

        await getPool().query(
          `UPDATE bookings.bookings SET status='HELD', updated_at=now() WHERE id=$1`,
          [booking.id]
        );

        // 3. kick off OTP (best-effort)
        let otp_ref = null;
        try {
          const otp = await callOtpSend.fire({ phone, ref: booking.id });
          otp_ref = otp.ref || booking.id;
        } catch (e) {
          logger.warn({ err: e.message, booking_id: booking.id }, "otp send failed (non-blocking)");
        }

        res.status(201).json({
          booking_id: booking.id,
          booking_ref: booking.booking_ref,
          status: "HELD",
          ttl_seconds: HOLD_TTL_SECONDS,
          otp_ref,
          next: { verify_otp: `POST /api/bookings/${booking.id}/verify-otp`, pay: `POST /api/bookings/${booking.id}/pay` },
        });
      } catch (e) { next(e); }
    }
  );

  // ---------- verify OTP ----------
  const verifyBody = z.object({ code: z.string().min(3).max(10), otp_ref: z.string().uuid().optional() });

  app.post(
    "/api/bookings/:id/verify-otp",
    authRequired,
    validate(verifyBody),
    async (req, res, next) => {
      const id = req.params.id;
      try {
        const r = await getPool().query(`SELECT id, status, user_id FROM bookings.bookings WHERE id=$1`, [id]);
        if (r.rows.length === 0) return res.status(404).json({ error: "not_found" });
        const booking = r.rows[0];
        if (booking.user_id !== req.user.sub) return res.status(403).json({ error: "forbidden" });
        if (!["HELD","OTP_VERIFIED","PENDING_HOLD"].includes(booking.status)) {
          return res.status(409).json({ error: "bad_state", status: booking.status });
        }
        const otpRef = req.body.otp_ref || booking.id;
        const resp = await callService(`${OTP}/internal/otp/verify`, {
          method: "POST",
          body: { ref: otpRef, code: req.body.code },
          timeoutMs: 4000,
        }).catch((e) => {
          const msg = e.upstream?.error || "otp_failed";
          return { __error: msg, __status: e.status || 400 };
        });
        if (resp.__error) return res.status(resp.__status).json({ error: resp.__error });

        await getPool().query(
          `UPDATE bookings.bookings SET status='OTP_VERIFIED', updated_at=now() WHERE id=$1`,
          [id]
        );
        res.json({ booking_id: id, status: "OTP_VERIFIED" });
      } catch (e) { next(e); }
    }
  );

  // ---------- pay ----------
  app.post("/api/bookings/:id/pay", authRequired, async (req, res, next) => {
    const id = req.params.id;
    try {
      const r = await getPool().query(
        `SELECT id, status, user_id, show_id, amount_cents FROM bookings.bookings WHERE id=$1`,
        [id]
      );
      if (r.rows.length === 0) return res.status(404).json({ error: "not_found" });
      const booking = r.rows[0];
      if (booking.user_id !== req.user.sub) return res.status(403).json({ error: "forbidden" });
      if (!["HELD","OTP_VERIFIED"].includes(booking.status)) {
        return res.status(409).json({ error: "bad_state", status: booking.status });
      }

      const amount = booking.amount_cents || (PRICE_CENTS * (req.body?.seats_count || 1));
      await getPool().query(
        `UPDATE bookings.bookings SET status='PENDING_PAYMENT', amount_cents=$2, updated_at=now() WHERE id=$1`,
        [id, amount]
      );

      let payResp;
      try {
        payResp = await callPaymentsCharge.fire({
          booking_id: id,
          amount_cents: amount,
        });
      } catch (e) {
        logger.warn({ err: e.message, booking_id: id }, "charge call failed");
        await getPool().query(
          `UPDATE bookings.bookings SET status='FAILED', updated_at=now() WHERE id=$1`,
          [id]
        );
        return res.status(502).json({ error: "payments_unavailable" });
      }

      // charge returned 202 PENDING; final outcome arrives via /internal/payment-result
      res.status(202).json({ booking_id: id, status: "PENDING_PAYMENT", payment_id: payResp.payment_id });
    } catch (e) { next(e); }
  });

  // ---------- read ----------
  app.get("/api/bookings/:id", authRequired, async (req, res, next) => {
    try {
      const r = await getPool().query(
        `SELECT b.id, b.booking_ref, b.user_id, b.show_id, b.status, b.amount_cents, b.payment_id, b.created_at, b.updated_at, b.confirmed_at,
                array_agg(json_build_object('seat_id', bs.seat_id, 'show_id', bs.show_id)) AS seats
           FROM bookings.bookings b
           LEFT JOIN bookings.booking_seats bs ON bs.booking_id = b.id
          WHERE b.id = $1
          GROUP BY b.id`,
        [req.params.id]
      );
      if (r.rows.length === 0) return res.status(404).json({ error: "not_found" });
      const row = r.rows[0];
      if (row.user_id !== req.user.sub) return res.status(403).json({ error: "forbidden" });
      res.json(row);
    } catch (e) { next(e); }
  });

  // ---------- internal: payment-result (called by payments-service webhook) ----------
  app.post(
    "/internal/bookings/:id/payment-result",
    requireInternal,
    validate(z.object({ status: z.string(), payment_id: z.string().uuid().nullable().optional() })),
    async (req, res, next) => {
      const id = req.params.id;
      const { status, payment_id } = req.body;
      try {
        const r = await getPool().query(
          `SELECT id, status FROM bookings.bookings WHERE id=$1`,
          [id]
        );
        if (r.rows.length === 0) return res.status(404).json({ error: "not_found" });
        const cur = r.rows[0].status;
        // idempotent transitions
        if (cur === "CONFIRMED") return res.json({ booking_id: id, status: "CONFIRMED", idempotent: true });

        if (status === "SUCCEEDED") {
          await getPool().query(
            `UPDATE bookings.bookings SET status='CONFIRMED', payment_id=COALESCE($2,payment_id), confirmed_at=now(), updated_at=now() WHERE id=$1`,
            [id, payment_id || null]
          );
          // ask seats-service to confirm (idempotent on its end)
          const seats = await getPool().query(`SELECT show_id, seat_id FROM bookings.booking_seats WHERE booking_id=$1`, [id]);
          const byShow = new Map();
          for (const s of seats.rows) {
            if (!byShow.has(s.show_id)) byShow.set(s.show_id, []);
            byShow.get(s.show_id).push(s.seat_id);
          }
          for (const [showId, seatIds] of byShow) {
            try {
              await callSeatsConfirm.fire({ show_id: showId, seat_ids: seatIds, booking_id: id });
            } catch (e) {
              logger.warn({ err: e.message, booking_id: id, show_id: showId }, "seats confirm failed");
            }
          }
          const updated = await getPool().query(
            `SELECT id, booking_ref, user_id, show_id, amount_cents, confirmed_at FROM bookings.bookings WHERE id=$1`,
            [id]
          );
          await publishConfirmed(updated.rows[0]);
          return res.json({ booking_id: id, status: "CONFIRMED" });
        }

        if (status === "FAILED") {
          await getPool().query(
            `UPDATE bookings.bookings SET status='FAILED', updated_at=now() WHERE id=$1`,
            [id]
          );
          // release the hold so user can retry
          const seats = await getPool().query(`SELECT show_id, seat_id FROM bookings.booking_seats WHERE booking_id=$1`, [id]);
          const byShow = new Map();
          for (const s of seats.rows) {
            if (!byShow.has(s.show_id)) byShow.set(s.show_id, []);
            byShow.get(s.show_id).push(s.seat_id);
          }
          for (const [showId, seatIds] of byShow) {
            try {
              await callSeatsRelease.fire({ show_id: showId, seat_ids: seatIds, booking_id: id });
            } catch (e) {
              logger.warn({ err: e.message, booking_id: id, show_id: showId }, "seats release failed");
            }
          }
          return res.json({ booking_id: id, status: "FAILED" });
        }

        res.json({ booking_id: id, status: cur, ignored: true });
      } catch (e) { next(e); }
    }
  );

  // ---------- release ----------
  app.post("/api/bookings/:id/release", authRequired, async (req, res, next) => {
    const id = req.params.id;
    try {
      const r = await getPool().query(`SELECT id, status, user_id FROM bookings.bookings WHERE id=$1`, [id]);
      if (r.rows.length === 0) return res.status(404).json({ error: "not_found" });
      const b = r.rows[0];
      if (b.user_id !== req.user.sub) return res.status(403).json({ error: "forbidden" });
      if (["CONFIRMED","CANCELLED"].includes(b.status)) return res.status(409).json({ error: "bad_state", status: b.status });
      const seats = await getPool().query(`SELECT show_id, seat_id FROM bookings.booking_seats WHERE booking_id=$1`, [id]);
      const byShow = new Map();
      for (const s of seats.rows) {
        if (!byShow.has(s.show_id)) byShow.set(s.show_id, []);
        byShow.get(s.show_id).push(s.seat_id);
      }
      for (const [showId, seatIds] of byShow) {
        try { await callSeatsRelease.fire({ show_id: showId, seat_ids: seatIds, booking_id: id }); }
        catch (e) { logger.warn({ err: e.message, booking_id: id, show_id: showId }, "release failed"); }
      }
      await getPool().query(
        `UPDATE bookings.bookings SET status='CANCELLED', updated_at=now() WHERE id=$1`,
        [id]
      );
      res.json({ booking_id: id, status: "CANCELLED" });
    } catch (e) { next(e); }
  });

  app.use(notFound);
  app.use(errorHandler(logger));

  const port = Number(process.env.PORT || 4006);
  app.listen(port, () => logger.info({ port, seats: SEATS, payments: PAYMENTS, otp: OTP }, "bookings-service listening"));
}

main().catch((e) => { logger.error({ err: e.message }, "bookings-service failed to start"); process.exit(1); });