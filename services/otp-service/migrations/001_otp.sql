CREATE TABLE IF NOT EXISTS otp.otp_verifications (
  ref          TEXT PRIMARY KEY,         -- booking_id or user-provided ref
  phone        TEXT NOT NULL,
  status       TEXT NOT NULL CHECK (status IN ('PENDING','VERIFIED','FAILED','LOCKED','EXPIRED')),
  attempts     INT  NOT NULL DEFAULT 0,
  gateway_ref  TEXT,                     -- mock-gateway OTP ref
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  verified_at  TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS otv_phone_idx ON otp.otp_verifications(phone);