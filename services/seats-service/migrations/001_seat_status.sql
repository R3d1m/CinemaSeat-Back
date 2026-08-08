CREATE TABLE IF NOT EXISTS seats.seat_status (
  seat_id     UUID NOT NULL,
  show_id     UUID NOT NULL,
  status      TEXT NOT NULL CHECK (status IN ('AVAILABLE','HELD','BOOKED')),
  held_by     TEXT,
  held_until  TIMESTAMPTZ,
  booking_id  UUID,
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (seat_id, show_id)
);

CREATE INDEX IF NOT EXISTS seat_status_show_idx ON seats.seat_status(show_id);
CREATE INDEX IF NOT EXISTS seat_status_held_until_idx ON seats.seat_status(held_until) WHERE status = 'HELD';