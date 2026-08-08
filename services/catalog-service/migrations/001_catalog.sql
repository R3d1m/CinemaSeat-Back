CREATE TABLE IF NOT EXISTS catalog.movies (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  title        TEXT NOT NULL,
  description  TEXT,
  duration_min INT NOT NULL,
  poster_url   TEXT,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS catalog.theatres (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name         TEXT NOT NULL,
  city         TEXT NOT NULL,
  address      TEXT,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS catalog.screens (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  theatre_id   UUID NOT NULL REFERENCES catalog.theatres(id) ON DELETE CASCADE,
  name         TEXT NOT NULL,
  rows_count   INT NOT NULL,
  cols_count   INT NOT NULL,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS catalog.shows (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  movie_id     UUID NOT NULL REFERENCES catalog.movies(id) ON DELETE CASCADE,
  screen_id    UUID NOT NULL REFERENCES catalog.screens(id) ON DELETE CASCADE,
  starts_at    TIMESTAMPTZ NOT NULL,
  price_cents  INT NOT NULL,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS catalog.seats (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  screen_id    UUID NOT NULL REFERENCES catalog.screens(id) ON DELETE CASCADE,
  row_label    TEXT NOT NULL,
  col_number   INT NOT NULL,
  seat_label   TEXT NOT NULL,
  UNIQUE (screen_id, row_label, col_number)
);

CREATE INDEX IF NOT EXISTS shows_movie_idx   ON catalog.shows(movie_id);
CREATE INDEX IF NOT EXISTS shows_screen_idx  ON catalog.shows(screen_id);
CREATE INDEX IF NOT EXISTS shows_starts_idx  ON catalog.shows(starts_at);
CREATE INDEX IF NOT EXISTS seats_screen_idx  ON catalog.seats(screen_id);