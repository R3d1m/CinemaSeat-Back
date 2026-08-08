// structured logger (pino) + request_id propagation helper
const pino = require("pino");

const level = process.env.LOG_LEVEL || "info";

function makeLogger(service) {
  return pino({
    level,
    base: { service, env: process.env.NODE_ENV || "dev" },
    timestamp: pino.stdTimeFunctions.isoTime,
  });
}

function makeHttpLogger(logger) {
  // pino-http shape: per-request log line including request_id
  return require("pino-http")({
    logger,
    customProps: (req) => ({ request_id: req.headers["x-request-id"] || req.id }),
    customLogLevel: (req, res, err) => {
      if (err || res.statusCode >= 500) return "error";
      if (res.statusCode >= 400) return "warn";
      return "info";
    },
  });
}

module.exports = { makeLogger, makeHttpLogger };