// 404 + final error handler factory
function notFound(_req, res, _next) {
  res.status(404).json({ error: "not_found" });
}

function errorHandler(logger) {
  return (err, req, res, _next) => {
    const rid = req.headers["x-request-id"] || req.id;
    logger.error({ err: { msg: err.message, stack: err.stack }, request_id: rid }, "unhandled_error");
    if (res.headersSent) return;
    res.status(err.status || 500).json({ error: err.code || "internal_error", message: err.message });
  };
}

module.exports = { notFound, errorHandler };