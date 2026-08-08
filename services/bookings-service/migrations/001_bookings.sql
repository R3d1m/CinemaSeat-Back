CREATE TABLE IF NOT EXISTS bookings.bookings (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  booking_ref   TEXT NOT NULL UNIQUE,
  user_id       UUID NOT NULL,
  show_id       UUID NOT NULL,
  status        TEXT NOT NULL CHECK (status IN ('PENDING_HOLD','HELD','OTP_VERIFIED','PENDING_PAYMENT','CONFIRMED','FAILED','EXPIRED','CANCELLED')),
  amount_cents  INT  NOT NULL DEFAULT 0,
  seat_labels   TEXT,
  payment_id    UUID,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  confirmed_at  TIMESTAMPTZ
);

CREATE TABLE IF NOT EXISTS bookings.booking_seats (
  booking_id   UUID NOT NULL REFERENCES bookings.bookings(id) ON DELETE CASCADE,
  show_id      UUID NOT NULL,
  seat_id      UUID NOT NULL,
  PRIMARY KEY (booking_id, seat_id)
);

CREATE INDEX IF NOT EXISTS bookings_user_idx     ON bookings.bookings(user_id);
CREATE INDEX IF NOT EXISTS bookings_status_idx   ON bookings.bookings(status);
CREATE INDEX IF NOT EXISTS bookings_show_idx     ON bookings.bookings(show_id);