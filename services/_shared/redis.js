// shared redis client + pub/sub helpers
const Redis = require("ioredis");

let _client;
function getRedis() {
  if (_client) return _client;
  if (!process.env.REDIS_URL) return null;
  _client = new Redis(process.env.REDIS_URL, {
    lazyConnect: false,
    maxRetriesPerRequest: 2,
  });
  _client.on("error", (e) => {
    // eslint-disable-next-line no-console
    console.error("[redis]", e.message);
  });
  return _client;
}

// cache helpers
async function cacheGetJSON(key) {
  const r = getRedis();
  if (!r) return null;
  try {
    const v = await r.get(key);
    return v ? JSON.parse(v) : null;
  } catch {
    return null;
  }
}

async function cacheSetJSON(key, value, ttlSec) {
  const r = getRedis();
  if (!r) return;
  try {
    await r.set(key, JSON.stringify(value), "EX", ttlSec);
  } catch {
    /* ignore */
  }
}

async function cacheDel(key) {
  const r = getRedis();
  if (!r) return;
  try {
    await r.del(key);
  } catch {
    /* ignore */
  }
}

async function cacheDelPattern(pattern) {
  const r = getRedis();
  if (!r) return;
  try {
    const keys = await r.keys(pattern);
    if (keys.length) await r.del(keys);
  } catch {
    /* ignore */
  }
}

// pub/sub
function getPublisher() {
  return getRedis();
}

function getSubscriber() {
  // ioredis: subscriber connection must be a separate client
  if (!process.env.REDIS_URL) return null;
  return new Redis(process.env.REDIS_URL, { maxRetriesPerRequest: 2 });
}

module.exports = {
  getRedis,
  cacheGetJSON,
  cacheSetJSON,
  cacheDel,
  cacheDelPattern,
  getPublisher,
  getSubscriber,
};