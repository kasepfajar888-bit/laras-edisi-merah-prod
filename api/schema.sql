-- LARAS production schema — minimal KV store over Postgres.
-- Run once against your Postgres database (handlers also auto-create
-- this table on first use, so this file is a convenience/explicit step).
CREATE TABLE IF NOT EXISTS kv (
  key        TEXT PRIMARY KEY,
  value      JSONB NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Collections stored as single JSON documents under these keys:
--   products, orders, buyers, sessions, otp_codes,
--   settings_ship, settings_pay, seq
