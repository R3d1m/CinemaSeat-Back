// notification-service
// subscribes to Redis pub/sub channels and "delivers" notifications (logs).
// in production this would push to email/SMS/push queues.

const express = require("express");

const shared = require("@cinemaseat/shared");
const {
  makeLogger, makeHttpLogger, getSubscriber,
  notFound, errorHandler,
} = shared;

const logger = makeLogger("notification-service");

async function main() {
  const sub = await getSubscriber();
  // pattern subscribe -> catches seats:events:* and bookings:confirmed
  await sub.psubscribe("seats:events:*", "bookings:confirmed", "bookings:failed");

  sub.on("pmessage", (_pattern, channel, message) => {
    let payload;
    try { payload = JSON.parse(message); } catch { payload = { raw: message }; }
    // simulate dispatch by writing a structured log line
    logger.info({ channel, payload, dispatched: true }, "notification dispatched");
  });

  const app = express();
  app.use(makeHttpLogger(logger));
  app.get("/health", (_req, res) => res.json({ status: "ok", service: "notification-service" }));
  app.use(notFound);
  app.use(errorHandler(logger));

  const port = Number(process.env.PORT || 4007);
  app.listen(port, () => logger.info({ port }, "notification-service listening"));
}

main().catch((e) => { logger.error({ err: e.message }, "notification-service failed to start"); process.exit(1); });