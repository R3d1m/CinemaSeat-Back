// prom-client metrics helper
const client = require("prom-client");

function makeMetrics(serviceName) {
  const registry = new client.Registry();
  client.collectDefaultMetrics({ register: registry, prefix: serviceName + "_" });

  const httpRequests = new client.Counter({
    name: `${serviceName}_http_requests_total`,
    help: "HTTP requests",
    labelNames: ["method", "route", "status"],
    registers: [registry],
  });

  const httpDuration = new client.Histogram({
    name: `${serviceName}_http_request_duration_seconds`,
    help: "HTTP request duration",
    labelNames: ["method", "route", "status"],
    buckets: [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5],
    registers: [registry],
  });

  function httpMetricsMiddleware(req, res, next) {
    const start = process.hrtime.bigint();
    res.on("finish", () => {
      const dur = Number(process.hrtime.bigint() - start) / 1e9;
      const route = req.route?.path || req.baseUrl + (req.path || "") || req.path;
      const labels = { method: req.method, route, status: String(res.statusCode) };
      httpRequests.inc(labels);
      httpDuration.observe(labels, dur);
    });
    next();
  }

  function metricsHandler(_req, res) {
    res.set("Content-Type", registry.contentType);
    registry.metrics().then((s) => res.send(s));
  }

  return { registry, httpMetricsMiddleware, metricsHandler };
}

module.exports = { makeMetrics };