# LARAS — Production Build

Same storefront and features as the LARAS demo, backed by a real server:
Vercel serverless functions (`api/`) + Postgres (single `kv` table) +
real OTP email via Resend. No secrets exist in the frontend — the admin
PIN and the Resend key live only in server environment variables, and
the OTP code is never shown in the UI (it is only emailed).

## Layout

- `index.html` — the shop (static frontend; talks to `/api/*`).
- `api/*.js` — one tiny file per endpoint; all delegate to
  `api/_lib/handler.js` (the router).
- `api/_lib/` — `db.js` (Postgres KV + in-memory fallback), `store.js`
  (collections + seeding), `auth.js` (scrypt / tokens / OTP hashing),
  `mail.js` (Resend), `shipping.js` (ongkir port), `seed.js` (the same
  8 seed products + default rates/settings as the demo), `zones.json`
  (province → shipping zone, extracted from the frontend dataset).
- `api/schema.sql` — the `kv` table definition.
- `tests/` — handler tests + HTTP smoke test (in-memory DB, mocked
  Resend; no network, no database needed).

## Deploy steps (Vercel)

1. Import this folder as a Vercel project (framework preset: **Other**;
   no build command; output: project root).
2. Provision a Postgres database (Vercel Postgres / Neon / Supabase…)
   and set its connection string as `DATABASE_URL`.
3. Set the environment variables (Project → Settings → Environment
   Variables):
   - `DATABASE_URL` — Postgres connection string.
   - `RESEND_API_KEY` — Resend API key (server-side only).
   - `ADMIN_PIN` — the admin panel PIN (server-side only; the frontend
     gate shows no hint).
4. (Optional, explicit) run `api/schema.sql` against the database.
   The handlers also auto-create the `kv` table on first use, so this
   step is belt-and-suspenders.
5. Deploy. First hit on `/api/bootstrap` seeds the catalog (8 products),
   shipping settings and payment settings into the database.

## Notes

- Sender address is `LARAS <onboarding@resend.dev>`; Resend's sandbox
  sender can only deliver to the Resend account owner's email until a
  custom domain is verified in Resend — verify the shop's domain there
  before taking real buyer registrations.
- Auth rules mirror the demo: scrypt password hashes, session tokens
  stored hashed (30-day expiry), 5 failed logins → 15-minute lock,
  OTP 6 digits / 10-minute expiry / max 5 attempts, forgot-password
  reset invalidates all prior sessions.
- Admin "Reset Data Toko" from the demo was intentionally **not**
  ported: there is no client-side reset in production (data lives in
  Postgres; manage it via SQL / the admin endpoints).

## Local tests

```bash
npm test                      # handler tests (18 groups)
node tests/smoke-http.js      # real HTTP smoke test
```

Both run without `DATABASE_URL` (in-memory fallback) and with the
Resend HTTP call mocked.
