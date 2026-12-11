"use strict";
/*
 * Minimal KV store.
 * - With process.env.DATABASE_URL set: Postgres via `pg` Pool, table `kv`
 *   (auto-created on first use; see schema.sql).
 * - Without DATABASE_URL: in-memory Map fallback so handlers can be
 *   exercised locally / in tests with plain node.
 *
 * API:
 *   get(key)            -> parsed JSON value or null
 *   set(key, value)     -> upsert
 *   tx(fn)              -> fn receives { get, set } bound to one transaction
 *                          (Postgres: real BEGIN/COMMIT with row locks;
 *                           memory: runs against the shared Map)
 */
let pool = null;
let tableReady = null;
let sslInsecureFallback = false;
const mem = new Map();

function usePg() {
  return !!process.env.DATABASE_URL;
}

/* TLS ke Postgres: verifikasi sertifikat secara default (rejectUnauthorized:
 * true — sertifikat Neon/Vercel Postgres berantai ke CA publik, jadi ini
 * bekerja). Hanya bila verifikasi gagal (mis. CA kustom/self-signed),
 * koneksi diulang sekali dengan TLS terenkripsi tapi tanpa verifikasi
 * (perilaku lama) dan dicatat keras di log — jangan jadikan default.
 * PGSSL_INSECURE=1 memaksa perilaku lama tanpa percobaan verifikasi.
 * Catatan: database Neon memang bisa dijangkau dari internet (public
 * endpoint); aksesnya dijaga password SCRAM di DATABASE_URL (env server
 * saja, tidak pernah di repo). Untuk lapisan tambahan, aktifkan IP
 * allowlist di konsol Neon (langkah manual pemilik). */
function sslOptions() {
  if (/localhost|127\.0\.0\.1/.test(process.env.DATABASE_URL)) return false;
  if (process.env.PGSSL_INSECURE === "1" || sslInsecureFallback)
    return { rejectUnauthorized: false };
  return { rejectUnauthorized: true };
}

function getPool() {
  if (!pool) {
    // Lazy require so local/test runs without `pg` installed still work.
    const { Pool } = require("pg");
    pool = new Pool({
      connectionString: process.env.DATABASE_URL,
      max: 4,
      ssl: sslOptions(),
    });
  }
  return pool;
}

function isCertError(e) {
  return (
    e &&
    /CERT|SELF_SIGNED|UNABLE_TO_VERIFY|DEPTH_ZERO|ALTNAME|TLS/i.test(
      String(e.code || "") + " " + String(e.message || "")
    )
  );
}

const CREATE_SQL =
  "CREATE TABLE IF NOT EXISTS kv (key TEXT PRIMARY KEY, value JSONB NOT NULL, updated_at TIMESTAMPTZ NOT NULL DEFAULT now())";

async function ensureTable(client) {
  if (!tableReady) {
    tableReady = (async () => {
      try {
        await (client || getPool()).query(CREATE_SQL);
      } catch (e) {
        if (
          isCertError(e) &&
          !sslInsecureFallback &&
          process.env.PGSSL_INSECURE !== "1"
        ) {
          console.error(
            "[rawstate] DB TLS cert verification failed (" +
              (e.code || e.message) +
              "); retrying once with encrypted-but-unverified TLS. " +
              "Fix the DB cert chain, or set PGSSL_INSECURE=1 to keep the old behavior."
          );
          sslInsecureFallback = true;
          pool = null;
          await getPool().query(CREATE_SQL);
        } else {
          throw e;
        }
      }
    })().catch((e) => {
      tableReady = null;
      throw e;
    });
  }
  return tableReady;
}

async function get(key) {
  if (!usePg()) return mem.has(key) ? mem.get(key) : null;
  await ensureTable();
  const r = await getPool().query("SELECT value FROM kv WHERE key=$1", [key]);
  return r.rows.length ? r.rows[0].value : null;
}

async function set(key, value) {
  if (!usePg()) {
    mem.set(key, value);
    return;
  }
  await ensureTable();
  await getPool().query(
    "INSERT INTO kv(key,value,updated_at) VALUES($1,$2::jsonb,now()) " +
      "ON CONFLICT(key) DO UPDATE SET value=EXCLUDED.value, updated_at=now()",
    [key, JSON.stringify(value)]
  );
}

async function tx(fn) {
  if (!usePg()) {
    // Single-process in-memory store: run directly against the Map.
    return fn({
      get: async (k) => (mem.has(k) ? mem.get(k) : null),
      set: async (k, v) => {
        mem.set(k, v);
      },
    });
  }
  const client = await getPool().connect();
  try {
    await ensureTable(client);
    await client.query("BEGIN");
    const api = {
      get: async (k) => {
        const r = await client.query(
          "SELECT value FROM kv WHERE key=$1 FOR UPDATE",
          [k]
        );
        return r.rows.length ? r.rows[0].value : null;
      },
      set: async (k, v) => {
        await client.query(
          "INSERT INTO kv(key,value,updated_at) VALUES($1,$2::jsonb,now()) " +
            "ON CONFLICT(key) DO UPDATE SET value=EXCLUDED.value, updated_at=now()",
          [k, JSON.stringify(v)]
        );
      },
    };
    const out = await fn(api);
    await client.query("COMMIT");
    return out;
  } catch (e) {
    try {
      await client.query("ROLLBACK");
    } catch (_) {}
    throw e;
  } finally {
    client.release();
  }
}

/* Test helper: wipe the in-memory store. */
function _resetMemory() {
  mem.clear();
}

module.exports = { get, set, tx, _resetMemory, _usePg: usePg };
