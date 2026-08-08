// opossum-style circuit breaker helper
const CircuitBreaker = require("opossum");

function breaker(name, fn, opts = {}) {
  return new CircuitBreaker(fn, {
    timeout: opts.timeout ?? 3000,
    errorThresholdPercentage: opts.errorThresholdPercentage ?? 50,
    resetTimeout: opts.resetTimeout ?? 10_000,
    name,
    volumeThreshold: opts.volumeThreshold ?? 5,
  });
}

// HTTP helper that goes through the breaker; passes through response status/error as-is
async function httpJson(breakerInstance, url, init = {}, logger) {
  return breakerInstance.fire(url, init, logger);
}

module.exports = { breaker, httpJson };