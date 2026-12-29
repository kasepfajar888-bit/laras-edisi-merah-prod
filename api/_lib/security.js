"use strict";
/* Security helpers: client IP, CSRF Origin check, upload magic bytes,
 * field length limits, and security-event logging + admin push alerts.
 * Event log lives in KV (security_events, capped) + structured console
 * line so Vercel logs carry it too. Logging never breaks a request. */
const db = require("./db");
const push = require("./push");

const EVENTS_KEY = "security_events";
const MAX_EVENTS = 200;
const ALERT_THROTTLE_MS = 15 * 60 * 1000;
const lastAlertAt = new Map();

function clientIp(req) {
  const h = req.headers || {};
  // Trusted platform headers first: Vercel sets x-vercel-forwarded-for /
  // x-real-ip itself and overwrites client-supplied values. The plain
  // x-forwarded-for chain starts with whatever the client sent, so only
  // its LAST entry (appended by the platform edge) is trustworthy.
  const vercelFwd = h["x-vercel-forwarded-for"] || h["X-Vercel-Forwarded-For"] || "";
  if (vercelFwd) return String(vercelFwd).split(",")[0].trim();
  const realIp = h["x-real-ip"] || h["X-Real-Ip"] || "";
  if (realIp) return String(realIp).trim();
  const fwd = h["x-forwarded-for"] || h["X-Forwarded-For"] || "";
  const parts = String(fwd).split(",").map((p) => p.trim()).filter(Boolean);
  return parts.length ? parts[parts.length - 1] : (req.socket && req.socket.remoteAddress) || "";
}

/* CSRF guard for state-changing requests: browsers always send Origin on
 * POST; if present its host must match the Host header. Requests without
 * Origin (curl, tests, same-origin GETs) pass — cookies are SameSite=Lax
 * on top of this. Sec-Fetch-Site: cross-site is rejected outright. */
function originOk(req) {
  const h = req.headers || {};
  const sfs = String(h["sec-fetch-site"] || h["Sec-Fetch-Site"] || "").toLowerCase();
  if (sfs === "cross-site") return false;
  const origin = h.origin || h.Origin || "";
  if (!origin) return true;
  const host = h.host || h.Host || "";
  if (!host) return true;
  try {
    return new URL(origin).host === host;
  } catch (_) {
    return false;
  }
}

/* Validate a data:image/...;base64 proof by magic bytes, and require the
 * declared MIME to match the actual bytes. Returns "jpeg"|"png"|"webp"
 * or null. */
function imageKind(dataUrl) {
  const m = /^data:image\/(jpeg|jpg|png|webp);base64,([A-Za-z0-9+/=]+)$/.exec(
    String(dataUrl || "")
  );
  if (!m) return null;
  let head;
  try {
    head = Buffer.from(m[2].slice(0, 64), "base64");
  } catch (_) {
    return null;
  }
  let kind = null;
  if (head.length >= 3 && head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff)
    kind = "jpeg";
  else if (
    head.length >= 8 &&
    head[0] === 0x89 && head[1] === 0x50 && head[2] === 0x4e && head[3] === 0x47 &&
    head[4] === 0x0d && head[5] === 0x0a && head[6] === 0x1a && head[7] === 0x0a
  )
    kind = "png";
  else if (
    head.length >= 12 &&
    head.toString("ascii", 0, 4) === "RIFF" &&
    head.toString("ascii", 8, 12) === "WEBP"
  )
    kind = "webp";
  if (!kind) return null;
  const declared = m[1] === "jpg" ? "jpeg" : m[1];
  return declared === kind ? kind : null;
}

/* Return an error message if any [label, value, max] exceeds its limit. */
function lengthError(fields) {
  for (const [label, value, max] of fields) {
    if (String(value || "").length > max)
      return label + " terlalu panjang (maks " + max + " karakter).";
  }
  return null;
}

async function logEvent(type, req, detail, alert) {
  const ev = {
    type: type,
    at: Date.now(),
    ip: req ? clientIp(req) : "",
    detail: String(detail || "").slice(0, 200),
  };
  console.warn("[security]", JSON.stringify(ev));
  try {
    const list = (await db.get(EVENTS_KEY)) || [];
    list.unshift(ev);
    await db.set(EVENTS_KEY, list.slice(0, MAX_EVENTS));
  } catch (_) {}
  if (alert) {
    const last = lastAlertAt.get(type) || 0;
    if (Date.now() - last >= ALERT_THROTTLE_MS) {
      lastAlertAt.set(type, Date.now());
      try {
        await push.sendToAll({
          title: "Keamanan RAWSTATE",
          body: type + (ev.detail ? " — " + ev.detail : ""),
          url: "/#admin",
          tag: "security-" + type,
        });
      } catch (_) {}
    }
  }
  return ev;
}

async function recentEvents(limit) {
  try {
    const list = (await db.get(EVENTS_KEY)) || [];
    return list.slice(0, limit || 50);
  } catch (_) {
    return [];
  }
}

/* KV-backed per-IP rate limit for sensitive routes — holds across
 * serverless instances (in-memory limits do not). Fail-open on DB error
 * so checkout never breaks because of the limiter itself. */
async function kvRateLimited(bucket, req, max, windowMs) {
  const ip = clientIp(req);
  if (!ip) return false;
  const crypto = require("crypto");
  const key = "rl_" + bucket.replace(/[^a-z0-9]+/gi, "_") + "_" +
    crypto.createHash("sha256").update(ip).digest("hex").slice(0, 16);
  try {
    let limited = false;
    await db.tx(async (s) => {
      const now = Date.now();
      const list = ((await s.get(key)) || []).filter((t) => now - t < windowMs);
      list.push(now);
      limited = list.length > max;
      await s.set(key, list.slice(-100));
    });
    return limited;
  } catch (_) {
    return false;
  }
}

module.exports = { clientIp, originOk, imageKind, lengthError, logEvent, recentEvents, kvRateLimited, EVENTS_KEY };
