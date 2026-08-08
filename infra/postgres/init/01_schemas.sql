-- CinemaSeat - schema-per-service bootstrap
-- Runs once on first Postgres start (docker-entrypoint-initdb.d)

CREATE SCHEMA IF NOT EXISTS auth;
CREATE SCHEMA IF NOT EXISTS catalog;
CREATE SCHEMA IF NOT EXISTS seats;
CREATE SCHEMA IF NOT EXISTS bookings;
CREATE SCHEMA IF NOT EXISTS payments;
CREATE SCHEMA IF NOT EXISTS otp;

GRANT ALL ON SCHEMA auth, catalog, seats, bookings, payments, otp TO cinemaseat;