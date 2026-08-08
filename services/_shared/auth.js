// JWT verify + internal-service-token middleware
const jwt = require("jsonwebtoken");
const crypto = require("crypto");

function jwtVerify(token) {
  const secret = process.env.JWT_SECRET;
  if (!secret) throw new Error("JWT_SECRET not set");
  return jwt.verify(token, secret, { algorithms: ["HS256"] });
}

function jwtSign(payload) {
  return jwt.sign(payload, process.env.JWT_SECRET, {
    algorithm: "HS256",
    expiresIn: process.env.JWT_TTL || "24h",
  });
}

// middleware: require Bearer token; attaches req.user = { sub, ... }
function authRequired(req, res, next) {
  const h = req.get("authorization") || "";
  const m = /^Bearer (.+)$/.exec(h);
  if (!m) return res.status(401).json({ error: "unauthorized" });
  try {
    const decoded = jwtVerify(m[1]);
    req.user = decoded;
    next();
  } catch {
    return res.status(401).json({ error: "invalid token" });
  }
}

// optional auth: populates req.user if present, never blocks
function authOptional(req, _res, next) {
  const h = req.get("authorization") || "";
  const m = /^Bearer (.+)$/.exec(h);
  if (m) {
    try {
      req.user = jwtVerify(m[1]);
    } catch {
      /* swallow */
    }
  }
  next();
}

// HMAC-SHA256 over raw body
function verifyHmac(rawBody, headerSig, secret) {
  const expected = crypto.createHmac("sha256", secret).update(rawBody).digest("hex");
  if (!headerSig || !expected) return false;
  const a = Buffer.from(expected, "utf8");
  const b = Buffer.from(headerSig, "utf8");
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

// internal-service-call auth: requires X-Internal-Token == env.INTERNAL_TOKEN
function requireInternal(req, res, next) {
  const got = req.get("x-internal-token");
  if (!process.env.INTERNAL_TOKEN) return res.status(500).json({ error: "internal token not configured" });
  if (got !== process.env.INTERNAL_TOKEN) return res.status(401).json({ error: "forbidden" });
  next();
}

module.exports = {
  jwtSign,
  jwtVerify,
  authRequired,
  authOptional,
  verifyHmac,
  requireInternal,
};