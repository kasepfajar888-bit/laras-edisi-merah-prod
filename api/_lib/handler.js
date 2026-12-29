"use strict";
/* RAWSTATE production API — single router used by every endpoint file.
 * Plain Node handlers (Vercel serverless compatible, no framework).
 *
 * Secrets come from env only: RESEND_API_KEY, ADMIN_PIN, DATABASE_URL.
 * Passwords: scrypt hash+salt. Session tokens + OTP codes: stored hashed.
 */
const crypto = require("crypto");
const db = require("./db");
const store = require("./store");
const auth = require("./auth");
const mail = require("./mail");
const shipping = require("./shipping");
const push = require("./push");
const icons = require("./icons");
const proofcheck = require("./proofcheck");
const flashsale = require("./flashsale");
const security = require("./security");

const SESSION_TTL = 30 * 24 * 60 * 60 * 1000; // 30 days
const OTP_TTL = 10 * 60 * 1000; // 10 minutes
const OTP_MAX_ATTEMPTS = 5;
/* OTP request rate limit (per type+email, KV-backed so it holds across
 * serverless instances): 60 detik cooldown antar permintaan, maks 5
 * permintaan per jam. Mencegah spam kirim email OTP ke satu alamat. */
const OTP_REQ_COOLDOWN_MS = 60 * 1000;
const OTP_REQ_MAX_PER_HOUR = 5;
const OTP_REQ_WINDOW_MS = 60 * 60 * 1000;
const LOGIN_MAX_FAILS = 5;
const LOGIN_LOCK_MS = 15 * 60 * 1000; // 15 minutes
const MAX_PROOF_CHARS = 2100000; // ~1.5 MB image as data URL
/* COD dihapus (pembayaran manual saja). Order lama ber-metode cod tetap
 * terbaca apa adanya; metode cod baru ditolak di orders/create. */
const PAY_METHODS = ["transfer", "dana", "ovo", "gopay", "qris", "ewallet"];
const ORDER_STATUSES = ["baru", "diproses", "dikirim", "selesai", "batal"];

/* Phone must normalize to 9-15 digits. Rejects "-", "abc", etc. whose
 * normPhone is "" — an empty normalized phone must never match an order. */
function validPhone(p) {
  const d = store.normPhone(p);
  return d.length >= 9 && d.length <= 15;
}

/* ---------------- HTTP plumbing ---------------- */

function send(res, code, obj) {
  if (typeof res.status === "function" && typeof res.json === "function") {
    return res.status(code).json(obj);
  }
  res.writeHead(code, { "Content-Type": "application/json" });
  res.end(JSON.stringify(obj));
}

async function readBody(req) {
  if (req.body !== undefined && req.body !== null) {
    if (typeof req.body === "object") return req.body;
    if (typeof req.body === "string" && req.body.length) {
      try {
        return JSON.parse(req.body);
      } catch (_) {
        return {};
      }
    }
    return {};
  }
  return new Promise((resolve) => {
    let data = "";
    req.on("data", (c) => {
      data += c;
      if (data.length > 4 * 1024 * 1024) req.destroy();
    });
    req.on("end", () => {
      if (!data) return resolve({});
      try {
        resolve(JSON.parse(data));
      } catch (_) {
        resolve({});
      }
    });
    req.on("error", () => resolve({}));
  });
}

function bearerToken(req) {
  const h = (req.headers && (req.headers.authorization || req.headers.Authorization)) || "";
  const m = /^Bearer\s+(.+)$/i.exec(String(h));
  return m ? m[1].trim() : null;
}

const BUYER_COOKIE = "rs_buyer";
const BUYER_FLAG_COOKIE = "rs_buyer_flag";
function cookieVal(req, name) {
  const cookie = (req.headers && req.headers.cookie) || "";
  const m = new RegExp("(?:^|;\\s*)" + name + "=([^;]+)").exec(cookie);
  return m ? decodeURIComponent(m[1]) : "";
}
/* Buyer session lives ONLY in an HttpOnly cookie (never localStorage /
 * response body), so an XSS flaw cannot read the token. The JS-readable
 * flag cookie just tells the client a session may exist. */
function setBuyerSessionCookies(res, token, maxAgeSec) {
  if (!res || typeof res.setHeader !== "function") return;
  const base = "; Path=/; SameSite=Lax; Secure";
  res.setHeader("Set-Cookie", [
    BUYER_COOKIE + "=" + encodeURIComponent(token) + "; Max-Age=" + maxAgeSec + base + "; HttpOnly",
    BUYER_FLAG_COOKIE + "=" + (maxAgeSec > 0 ? "1" : "") + "; Max-Age=" + maxAgeSec + base,
  ]);
}

function fail(res, code, message) {
  return send(res, code, { ok: false, error: message });
}

/* ---------------- session helpers ---------------- */

function findSession(state, req) {
  const token = bearerToken(req) || cookieVal(req, BUYER_COOKIE);
  if (!token) return null;
  const hash = auth.hashToken(token);
  const now = Date.now();
  const s = state.sessions.find((x) => x.tokenHash === hash && x.expiresAt > now);
  if (!s) return null;
  const buyer = state.buyers.find((b) => b.id === s.buyerId) || null;
  return buyer ? { session: s, buyer: buyer, token: token } : null;
}

function createSession(state, buyerId) {
  const token = auth.newSessionToken();
  const now = Date.now();
  state.sessions = state.sessions.filter((s) => s.expiresAt > now);
  state.sessions.push({
    tokenHash: auth.hashToken(token),
    buyerId: buyerId,
    createdAt: now,
    expiresAt: now + SESSION_TTL,
  });
  return token;
}

/* ---------------- OTP helpers ---------------- */

async function issueOtp(state, storeApi, type, email, payload) {
  const now = Date.now();
  // Rate limit: cooldown + max/jam per (type, email), tercatat di KV.
  const reqs = (state.otpRequests || []).filter((r) => r.expiresAt > now);
  const mine = reqs.filter((r) => r.type === type && r.email === email);
  const lastAt = mine.length ? Math.max.apply(null, mine.map((r) => r.at)) : 0;
  if (now - lastAt < OTP_REQ_COOLDOWN_MS)
    throw {
      httpError: [
        429,
        "Tunggu " +
          Math.ceil((OTP_REQ_COOLDOWN_MS - (now - lastAt)) / 1000) +
          " detik lagi sebelum minta kode baru.",
      ],
    };
  if (mine.length >= OTP_REQ_MAX_PER_HOUR)
    throw { httpError: [429, "Terlalu sering minta kode — coba lagi 1 jam lagi."] };
  reqs.push({ type: type, email: email, at: now, expiresAt: now + OTP_REQ_WINDOW_MS });
  state.otpRequests = reqs.slice(-500);
  await storeApi.set(store.KEYS.otpRequests, state.otpRequests);
  const code = auth.newOtpCode();
  // Send first; only persist the code if the email actually went out.
  await mail.sendOtpEmail(email, code);
  state.otpCodes = state.otpCodes.filter(
    (o) => o.expiresAt > now && !(o.type === type && o.email === email)
  );
  state.otpCodes.push({
    id: now + "-" + crypto.randomInt(0, 1000000),
    type: type,
    email: email,
    codeHash: auth.hashOtp(code, email),
    payload: payload || {},
    attempts: 0,
    createdAt: now,
    expiresAt: now + OTP_TTL,
  });
  await storeApi.set(store.KEYS.otpCodes, state.otpCodes);
}

/* Returns { otp } or { error } — increments attempts on a wrong code. */
function checkOtp(state, type, email, code) {
  const now = Date.now();
  const otp = state.otpCodes.find((o) => o.type === type && o.email === email);
  if (!otp) return { error: "Kode tidak ditemukan — minta kode baru ya." };
  if (otp.expiresAt <= now) return { error: "Kode sudah kedaluwarsa — minta kode baru ya.", burn: otp };
  if (otp.attempts >= OTP_MAX_ATTEMPTS)
    return { error: "Terlalu banyak salah — minta kode baru ya.", burn: otp };
  if (!auth.otpMatches(code, email, otp.codeHash)) {
    otp.attempts++;
    return {
      error: "Kode salah. Sisa percobaan: " + Math.max(0, OTP_MAX_ATTEMPTS - otp.attempts) + ".",
      saveAttempts: true,
    };
  }
  return { otp: otp };
}

/* ---------------- admin guard ---------------- */

function givenPin(req) {
  return (req.headers && (req.headers["x-admin-pin"] || req.headers["X-Admin-Pin"])) || "";
}

/* The effective admin PIN: a custom PIN set by the owner (stored hashed in
 * settings_admin) wins; otherwise the ADMIN_PIN env var is the fallback. */
async function adminPinOk(state, given) {
  given = String(given || "");
  if (state.adminCfg && state.adminCfg.pinHash)
    return auth.verifyPassword(given, state.adminCfg.pinHash);
  const pin = process.env.ADMIN_PIN;
  if (!pin) return false;
  const a = Buffer.from(given);
  const b = Buffer.from(String(pin));
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

/* ---------------- endpoint implementations ---------------- */

async function epBootstrap(req, res) {
  const state = await store.ensureSeeded(db);
  return send(res, 200, {
    ok: true,
    products: state.products,
    flashSale: state.flashSale || [],
    serverNow: Date.now(),
    journals: state.journals || [],
    ratings: state.ratings,
    shipCfg: state.shipCfg,
    payCfg: state.payCfg,
  });
}

async function epRegisterStart(req, res, body) {
  const name = String(body.name || "").trim();
  const phone = String(body.phone || "").trim();
  const email = String(body.email || "").trim().toLowerCase();
  const password = String(body.password || "");
  if (!name || !phone || !email || password.length < 6)
    return fail(res, 400, "Isi nama, HP, email, dan password minimal 6 karakter ya.");
  const regLenErr = security.lengthError([
    ["Nama", name, 100], ["Nomor HP", phone, 20], ["Email", email, 120], ["Password", password, 128],
  ]);
  if (regLenErr) return fail(res, 400, regLenErr);
  if (!validPhone(phone))
    return fail(res, 400, "Nomor HP tidak valid — isi nomor HP aktif ya (minimal 9 digit).");
  const passHash = await auth.hashPassword(password);
  try {
    await db.tx(async (s) => {
      const state = await store.ensureSeeded(s);
      // Anti-enumeration: an already-registered email gets the same ok
      // response as a fresh one, just without an OTP being sent.
      if (state.buyers.find((b) => b.email === email)) return;
      await issueOtp(state, s, "register", email, {
        name: name,
        phone: phone,
        passHash: passHash,
      });
    });
  } catch (e) {
    if (e && e.httpError) return fail(res, e.httpError[0], e.httpError[1]);
    // Resend failure: code was never persisted (burned) — generic error.
    return fail(res, 502, "Gagal mengirim kode, coba lagi");
  }
  return send(res, 200, { ok: true });
}

async function epRegisterVerify(req, res, body) {
  const email = String(body.email || "").trim().toLowerCase();
  const code = String(body.code || "").trim();
  let out = null;
  try {
    await db.tx(async (s) => {
      const state = await store.ensureSeeded(s);
      const chk = checkOtp(state, "register", email, code);
      if (chk.error) {
        if (chk.saveAttempts) await s.set(store.KEYS.otpCodes, state.otpCodes);
        if (chk.burn) {
          state.otpCodes = state.otpCodes.filter((o) => o !== chk.burn);
          await s.set(store.KEYS.otpCodes, state.otpCodes);
        }
        throw { httpError: [400, chk.error] };
      }
      const pl = chk.otp.payload || {};
      if (state.buyers.find((b) => b.email === email))
        throw { httpError: [400, "Email ini sudah terdaftar — silakan masuk."] };
      const buyer = {
        id: Date.now() * 1000 + crypto.randomInt(0, 1000),
        name: pl.name || "",
        phone: pl.phone || "",
        email: email,
        passHash: pl.passHash,
        address: "",
        city: "",
        province: "",
        district: "",
        postal: "",
        failedLogins: 0,
        lockedUntil: 0,
        createdAt: Date.now(),
      };
      state.buyers.push(buyer);
      state.otpCodes = state.otpCodes.filter((o) => o !== chk.otp);
      const token = createSession(state, buyer.id);
      await s.set(store.KEYS.buyers, state.buyers);
      await s.set(store.KEYS.otpCodes, state.otpCodes);
      await s.set(store.KEYS.sessions, state.sessions);
      out = { token: token, buyer: store.publicBuyer(buyer) };
    });
  } catch (e) {
    if (e && e.httpError) return fail(res, e.httpError[0], e.httpError[1]);
    throw e;
  }
  setBuyerSessionCookies(res, out.token, Math.floor(SESSION_TTL / 1000));
  return send(res, 200, { ok: true, buyer: out.buyer });
}

async function epLogin(req, res, body) {
  const email = String(body.email || "").trim().toLowerCase();
  const password = String(body.password || "");
  let out = null;
  try {
    await db.tx(async (s) => {
      const state = await store.ensureSeeded(s);
      const buyer = state.buyers.find((b) => b.email === email);
      if (!buyer) throw { httpError: [401, "Email atau password salah."] };
      const now = Date.now();
      if (buyer.lockedUntil && buyer.lockedUntil > now)
        throw {
          httpError: [
            423,
            "Akun terkunci sementara karena terlalu banyak percobaan masuk. Coba lagi dalam beberapa menit.",
          ],
        };
      const okPw = await auth.verifyPassword(password, buyer.passHash);
      if (!okPw) {
        security.logEvent("buyer_login_fail", req, email, false).catch(() => {});
        buyer.failedLogins = (buyer.failedLogins || 0) + 1;
        if (buyer.failedLogins >= LOGIN_MAX_FAILS) {
          security.logEvent("buyer_login_lockout", req, email, true).catch(() => {});
          buyer.lockedUntil = now + LOGIN_LOCK_MS;
          buyer.failedLogins = 0;
        }
        await s.set(store.KEYS.buyers, state.buyers);
        throw { httpError: [401, "Email atau password salah."] };
      }
      buyer.failedLogins = 0;
      buyer.lockedUntil = 0;
      const token = createSession(state, buyer.id);
      await s.set(store.KEYS.buyers, state.buyers);
      await s.set(store.KEYS.sessions, state.sessions);
      out = { token: token, buyer: store.publicBuyer(buyer) };
    });
  } catch (e) {
    if (e && e.httpError) return fail(res, e.httpError[0], e.httpError[1]);
    throw e;
  }
  setBuyerSessionCookies(res, out.token, Math.floor(SESSION_TTL / 1000));
  return send(res, 200, { ok: true, buyer: out.buyer });
}

async function epLogout(req, res) {
  const token = bearerToken(req) || cookieVal(req, BUYER_COOKIE);
  if (token) {
    const hash = auth.hashToken(token);
    await db.tx(async (s) => {
      const sessions = (await s.get(store.KEYS.sessions)) || [];
      await s.set(
        store.KEYS.sessions,
        sessions.filter((x) => x.tokenHash !== hash)
      );
    });
  }
  setBuyerSessionCookies(res, "", 0);
  return send(res, 200, { ok: true });
}

async function withSession(req, res, fn) {
  let out = null;
  await db.tx(async (s) => {
    const state = await store.ensureSeeded(s);
    const ctx = findSession(state, req);
    if (!ctx) throw { httpError: [401, "Sesi tidak ditemukan — silakan masuk lagi."] };
    out = await fn(state, s, ctx);
  });
  return out;
}

async function epMe(req, res) {
  try {
    const out = await withSession(req, res, async (state, s, ctx) => {
      return { buyer: store.publicBuyer(ctx.buyer) };
    });
    return send(res, 200, { ok: true, buyer: out.buyer });
  } catch (e) {
    if (e && e.httpError) return fail(res, e.httpError[0], e.httpError[1]);
    throw e;
  }
}

async function epProfileUpdate(req, res, body) {
  try {
    const out = await withSession(req, res, async (state, s, ctx) => {
      const b = ctx.buyer;
      const name = String(body.name || "").trim();
      const phone = String(body.phone || "").trim();
      const profLenErr = security.lengthError([
        ["Nama", name, 100], ["Nomor HP", phone, 20],
        ["Provinsi", body.province, 60], ["Kota", body.city, 60],
        ["Kecamatan", body.district, 60], ["Alamat", body.address, 300], ["Kode pos", body.postal, 10],
      ]);
      if (profLenErr) throw { httpError: [400, profLenErr] };
      if (phone && !validPhone(phone))
        throw { httpError: [400, "Nomor HP tidak valid — isi nomor HP aktif ya (minimal 9 digit)."] };
      if (name) b.name = name;
      if (phone) b.phone = phone;
      ["province", "city", "district", "address", "postal"].forEach((k) => {
        if (body[k] !== undefined) b[k] = String(body[k] || "").trim();
      });
      await s.set(store.KEYS.buyers, state.buyers);
      return { buyer: store.publicBuyer(b) };
    });
    return send(res, 200, { ok: true, buyer: out.buyer });
  } catch (e) {
    if (e && e.httpError) return fail(res, e.httpError[0], e.httpError[1]);
    throw e;
  }
}

async function epPasswordChange(req, res, body) {
  try {
    await withSession(req, res, async (state, s, ctx) => {
      const oldPw = String(body.oldPassword || "");
      const newPw = String(body.newPassword || "");
      const okPw = await auth.verifyPassword(oldPw, ctx.buyer.passHash);
      if (!okPw) throw { httpError: [400, "Password lama salah."] };
      if (newPw.length < 6) throw { httpError: [400, "Password baru minimal 6 karakter."] };
      ctx.buyer.passHash = await auth.hashPassword(newPw);
      await s.set(store.KEYS.buyers, state.buyers);
      return {};
    });
    return send(res, 200, { ok: true });
  } catch (e) {
    if (e && e.httpError) return fail(res, e.httpError[0], e.httpError[1]);
    throw e;
  }
}

async function epForgotStart(req, res, body) {
  const email = String(body.email || "").trim().toLowerCase();
  try {
    await db.tx(async (s) => {
      const state = await store.ensureSeeded(s);
      const buyer = state.buyers.find((b) => b.email === email);
      // Anti-enumeration: unknown email gets the same ok, no OTP sent.
      if (!buyer) return;
      await issueOtp(state, s, "forgot", email, { buyerId: buyer.id });
    });
  } catch (e) {
    if (e && e.httpError) return fail(res, e.httpError[0], e.httpError[1]);
    return fail(res, 502, "Gagal mengirim kode, coba lagi");
  }
  return send(res, 200, { ok: true });
}

async function epForgotVerify(req, res, body) {
  const email = String(body.email || "").trim().toLowerCase();
  const code = String(body.code || "").trim();
  const newPw = String(body.newPassword || "");
  if (newPw.length < 6) return fail(res, 400, "Password minimal 6 karakter.");
  const newHash = await auth.hashPassword(newPw);
  try {
    await db.tx(async (s) => {
      const state = await store.ensureSeeded(s);
      const chk = checkOtp(state, "forgot", email, code);
      if (chk.error) {
        if (chk.saveAttempts) await s.set(store.KEYS.otpCodes, state.otpCodes);
        if (chk.burn) {
          state.otpCodes = state.otpCodes.filter((o) => o !== chk.burn);
          await s.set(store.KEYS.otpCodes, state.otpCodes);
        }
        throw { httpError: [400, chk.error] };
      }
      const buyer = state.buyers.find((b) => b.id === (chk.otp.payload || {}).buyerId);
      if (!buyer) throw { httpError: [400, "Kode tidak ditemukan — minta kode baru ya."] };
      buyer.passHash = newHash;
      buyer.failedLogins = 0;
      buyer.lockedUntil = 0;
      // Reset invalidates ALL prior sessions of this buyer.
      state.sessions = state.sessions.filter((x) => x.buyerId !== buyer.id);
      state.otpCodes = state.otpCodes.filter((o) => o !== chk.otp);
      await s.set(store.KEYS.buyers, state.buyers);
      await s.set(store.KEYS.sessions, state.sessions);
      await s.set(store.KEYS.otpCodes, state.otpCodes);
    });
  } catch (e) {
    if (e && e.httpError) return fail(res, e.httpError[0], e.httpError[1]);
    throw e;
  }
  return send(res, 200, { ok: true });
}

/* ---------------- payment deadline / auto-cancel ---------------- */

const DEFAULT_PAY_DEADLINE_HOURS = 24;
const PAY_DEADLINE_MAX_HOURS = 168;
const AUTO_CANCEL_REASON = "melewati batas waktu pembayaran";

/* Effective deadline from payCfg (jam + menit + detik); total tidak valid
 * (kurang dari 1 detik atau lebih dari 168 jam) falls back to 24 jam. */
function payDeadlineParts(pc) {
  pc = pc || {};
  function part(v, max) {
    const n = Number(v);
    return Number.isFinite(n) ? Math.min(max, Math.max(0, Math.round(n))) : 0;
  }
  return {
    h: part(pc.deadlineHours, PAY_DEADLINE_MAX_HOURS),
    m: part(pc.deadlineMinutes, 59),
    s: part(pc.deadlineSeconds, 59),
  };
}
function payDeadlineMs(state) {
  const p = payDeadlineParts(state.payCfg);
  const totalSec = p.h * 3600 + p.m * 60 + p.s;
  const ok = totalSec >= 1 && totalSec <= PAY_DEADLINE_MAX_HOURS * 3600;
  return (ok ? totalSec : DEFAULT_PAY_DEADLINE_HOURS * 3600) * 1000;
}

/* Auto-cancel pesanan yang melewati batas waktu pembayaran. Syarat semua:
 * bukan COD, pembayaran masih "belum_bayar" (yang sudah upload bukti =
 * "menunggu_verifikasi" menunggu admin — TIDAK pernah dibatalkan; yang
 * "dibayar" jelas tidak), status masih "baru", dan sekarang sudah lewat
 * createdAt + deadline. Stok varian yang ter-reservasi dikembalikan persis
 * seperti pengurangan saat orders/create. Idempotent: setelah status jadi
 * "batal" pesanan tidak pernah disentuh lagi, jadi stok tidak kembali dua
 * kali. Return true bila ada perubahan. */
function sweepExpiredOrders(state, now) {
  now = now || Date.now();
  const deadlineMs = payDeadlineMs(state);
  let changed = false;
  for (const o of state.orders) {
    if (o.status !== "baru") continue;
    if (o.paymentStatus !== "belum_bayar") continue;
    if (o.paymentMethod === "cod") continue;
    if (!o.createdAt || now <= o.createdAt + deadlineMs) continue;
    o.status = "batal";
    o.cancelledAt = now;
    o.cancelReason = AUTO_CANCEL_REASON;
    for (const it of o.items || []) {
      const p = state.products.find((x) => x.id === Number(it.productId));
      if (!p) continue;
      const v = p.variants.find((x) => x.size === it.size && x.color === it.color);
      if (v) v.stock += Math.max(0, Math.floor(Number(it.qty) || 0));
    }
    if (flashsale.restoreSold(state.flashSale, o)) state._flashDirty = true;
    changed = true;
  }
  return changed;
}

/* Jalankan sweep di dalam transaksi dan persist bila ada perubahan. */
async function sweepAndSave(state, s, now) {
  if (!sweepExpiredOrders(state, now)) return false;
  await s.set(store.KEYS.orders, state.orders);
  await s.set(store.KEYS.products, state.products);
  if (state._flashDirty) {
    state._flashDirty = false;
    await s.set(store.KEYS.flashSale, state.flashSale);
  }
  return true;
}

/* ---------------- orders ---------------- */

async function epOrdersCreate(req, res, body) {
  let out = null;
  try {
    await db.tx(async (s) => {
      const state = await store.ensureSeeded(s);
      await sweepAndSave(state, s);
      const ctx = findSession(state, req); // optional
      const name = String(body.name || "").trim();
      const phone = String(body.phone || "").trim();
      const email = String(body.email || "").trim();
      const province = String(body.province || "").trim();
      const city = String(body.city || "").trim();
      const district = String(body.district || "").trim();
      const address = String(body.address || "").trim();
      const postal = String(body.postal || "").trim();
      const method = String(body.paymentMethod || "");
      const courier = String(body.courier || "");
      const itemsIn = Array.isArray(body.items) ? body.items : [];
      if (!name || !phone)
        throw { httpError: [400, "Nama penerima dan nomor HP wajib diisi."] };
      const ordLenErr = security.lengthError([
        ["Nama", name, 100], ["Nomor HP", phone, 20], ["Email", email, 120],
        ["Provinsi", province, 60], ["Kota", city, 60], ["Kecamatan", district, 60],
        ["Alamat", address, 300], ["Kode pos", postal, 10],
      ]);
      if (ordLenErr) throw { httpError: [400, ordLenErr] };
      if (!validPhone(phone))
        throw { httpError: [400, "Nomor HP tidak valid — isi nomor HP aktif ya (minimal 9 digit)."] };
      if (itemsIn.length > 50)
        throw { httpError: [400, "Terlalu banyak item dalam satu pesanan."] };
      if (!province || !city || !district || !address)
        throw {
          httpError: [
            400,
            "Alamat belum lengkap — pilih provinsi, kota/kabupaten, kecamatan, dan isi detail jalan ya.",
          ],
        };
      if (PAY_METHODS.indexOf(method) < 0)
        throw { httpError: [400, "Metode pembayaran tidak dikenal."] };
      if (!itemsIn.length) throw { httpError: [400, "Keranjang masih kosong."] };

      // Recompute everything from the server catalog — client prices ignored.
      // Flash sale: harga efektif server-side; unit di luar kuota promo
      // (stockLimit) kena harga normal — item dipecah dua baris bila perlu.
      const nowMs = Date.now();
      const promoLeft = {}; // ruleId -> sisa kuota selama checkout ini
      let flashDirty = false;
      const priced = [];
      for (const it of itemsIn) {
        const p = state.products.find((x) => x.id === Number(it.productId));
        if (!p) throw { httpError: [400, "Produk tidak ditemukan."] };
        const qty = Math.min(100, Math.max(1, Math.floor(Number(it.qty) || 0)));
        const v = p.variants.find((x) => x.size === it.size && x.color === it.color);
        if (!v)
          throw { httpError: [400, "Varian " + p.name + " (" + it.color + " / " + it.size + ") tidak tersedia."] };
        if (v.stock < qty)
          throw {
            httpError: [
              400,
              "Stok " + p.name + " (" + it.color + " / " + it.size + ") tinggal " + v.stock + " — kurangi jumlahnya di keranjang ya.",
            ],
          };
        const eff = flashsale.effectiveFor(p, state.flashSale, nowMs);
        let promoQty = 0;
        if (eff) {
          if (!(eff.rule.id in promoLeft)) promoLeft[eff.rule.id] = eff.remaining;
          const left = promoLeft[eff.rule.id];
          promoQty = left === null ? qty : Math.min(qty, left);
          if (left !== null) promoLeft[eff.rule.id] = left - promoQty;
        }
        const segments = [];
        if (promoQty > 0)
          segments.push({ qty: promoQty, price: eff.price, eff: eff });
        if (qty - promoQty > 0)
          segments.push({ qty: qty - promoQty, price: p.price, eff: null });
        for (const seg of segments) {
          const item = {
            productId: p.id,
            name: p.name,
            size: it.size,
            color: it.color,
            qty: seg.qty,
            price: seg.price,
          };
          if (seg.eff) {
            item.flashSale = true;
            item.flashRuleId = seg.eff.rule.id;
            item.originalPrice = p.price;
            item.discountPercent = seg.eff.percent;
            seg.eff.rule.sold = (seg.eff.rule.sold || 0) + seg.qty;
            flashDirty = true;
          }
          priced.push({
            product: p,
            variant: v,
            item: item,
            weightGrams: p.weightGrams || 500,
            price: seg.price,
            qty: seg.qty,
          });
        }
      }
      const quote = shipping.quoteShipping(
        province,
        priced.map((x) => ({ price: x.price, weightGrams: x.weightGrams, qty: x.qty })),
        state.shipCfg
      );
      if (!quote) throw { httpError: [400, "Provinsi tujuan tidak dikenal."] };
      const opt = quote.options.find((o) => o.courier === courier);
      if (!opt) throw { httpError: [400, "Pilih jasa kirim dulu ya."] };

      // Decrement stock (incl. per-variant matrix).
      priced.forEach((x) => {
        x.variant.stock -= x.qty;
      });

      const id = state.seq;
      state.seq = id + 1;
      const order = {
        id: id,
        number: "RAWSTATE-" + id,
        name: name,
        phone: phone,
        email: email,
        province: province,
        city: city,
        district: district,
        address: address,
        postal: postal,
        items: priced.map((x) => x.item),
        subtotal: quote.subtotal,
        courier: opt.courier,
        courierLabel: opt.label,
        shippingCost: opt.cost,
        freeShipping: quote.freeShipping,
        total: quote.subtotal + opt.cost,
        paymentMethod: method,
        paymentStatus: "belum_bayar",
        status: "baru",
        resi: "",
        proof: null,
        buyerId: ctx ? ctx.buyer.id : null,
        createdAt: Date.now(),
      };
      state.orders.unshift(order);
      if (flashDirty) await s.set(store.KEYS.flashSale, state.flashSale);
      await s.set(store.KEYS.products, state.products);
      await s.set(store.KEYS.orders, state.orders);
      await s.set(store.KEYS.seq, state.seq);
      out = { order: order, products: state.products, flashSale: state.flashSale };
    });
  } catch (e) {
    if (e && e.httpError) return fail(res, e.httpError[0], e.httpError[1]);
    throw e;
  }
  // Admin device notification (Web Push) — never blocks or breaks checkout.
  await push.notifyNewOrder(out.order);
  // Repeat buyer whose device is already subscribed (same email/account)
  // hears "pesanan tercatat" right away; first-time buyers get it when
  // they tap "Aktifkan notif pesanan" after checkout (buyer-subscribe).
  await push.notifyBuyerRecorded(out.order);
  return send(res, 200, { ok: true, order: out.order, products: out.products, flashSale: out.flashSale, serverNow: Date.now() });
}

async function epOrdersMine(req, res) {
  try {
    const out = await withSession(req, res, async (state, s, ctx) => {
      await sweepAndSave(state, s);
      const b = ctx.buyer;
      // Orders belong to an account only when created while logged in
      // (buyerId set at checkout). Account phone is NOT verified, so it
      // must never claim or reveal guest orders — anyone who knows a
      // victim's number could register with it and read their orders.
      // Guest buyers track via order number + checkout phone instead.
      const mine = state.orders.filter((o) => o.buyerId === b.id);
      return { orders: mine, buyer: store.publicBuyer(b) };
    });
    return send(res, 200, { ok: true, orders: out.orders, buyer: out.buyer });
  } catch (e) {
    if (e && e.httpError) return fail(res, e.httpError[0], e.httpError[1]);
    throw e;
  }
}

async function epOrdersTrack(req, res, body) {
  const no = String(body.number || "").trim().toUpperCase();
  const ph = store.normPhone(body.phone || "");
  // Empty/short normalized phone must never match (legacy orders may
  // carry a non-numeric phone that normalizes to "").
  if (!validPhone(ph)) return send(res, 200, { ok: true, found: false });
  let found = null;
  await db.tx(async (s) => {
    const state = await store.ensureSeeded(s);
    await sweepAndSave(state, s);
    found =
      state.orders.find(
        (x) => String(x.number).toUpperCase() === no && store.normPhone(x.phone) === ph
      ) || null;
  });
  if (!found) return send(res, 200, { ok: true, found: false });
  return send(res, 200, { ok: true, found: true, order: found });
}

/* Authorization for proof/rate: session owner (buyerId from checkout)
 * OR guest presenting the checkout phone. Account phone alone never
 * grants access — it is unverified. */
function orderAccess(state, req, body, order) {
  const ctx = findSession(state, req);
  if (ctx && order.buyerId === ctx.buyer.id) return true;
  const given = store.normPhone(body.phone || "");
  const orderPh = store.normPhone(order.phone);
  if (validPhone(given) && validPhone(orderPh) && given === orderPh) return true;
  return false;
}

async function epOrdersProof(req, res, body) {
  const proof = String(body.proof || "");
  if (!security.imageKind(proof)) {
    security.logEvent("proof_invalid_image", req, "orderId=" + (body.orderId || ""), false).catch(() => {});
    return fail(res, 400, "Format bukti harus berupa foto asli (JPG, PNG, atau WebP).");
  }
  if (proof.length > MAX_PROOF_CHARS)
    return fail(res, 400, "Foto terlalu besar — maksimal sekitar 1,5 MB ya.");
  let out = null;
  try {
    await db.tx(async (s) => {
      const state = await store.ensureSeeded(s);
      const order = state.orders.find((o) => o.id === Number(body.orderId));
      if (!order) throw { httpError: [404, "Pesanan tidak ditemukan."] };
      if (!orderAccess(state, req, body, order))
        throw { httpError: [403, "Pesanan ini bukan milikmu."] };
      // Proof only while payment is still open — never overwrite a
      // verified/finished/cancelled order or reset its payment status.
      if (
        order.status === "batal" ||
        order.status === "selesai" ||
        (order.paymentStatus !== "belum_bayar" &&
          order.paymentStatus !== "menunggu_verifikasi")
      )
        throw {
          httpError: [400, "Bukti pembayaran tidak bisa diubah untuk pesanan ini."],
        };
      order.proof = proof;
      // Label risiko keaslian bukti (heuristik, tidak memblokir upload).
      try {
        order.proofCheck = proofcheck.analyzeProof(
          proof,
          state.orders.filter((x) => x.id !== order.id),
          body.proofMeta || null
        );
      } catch (_) { order.proofCheck = null; }
      if (order.proofCheck && (order.proofCheck.level === "tinggi" || order.proofCheck.score >= 55))
        security.logEvent("proof_high_risk", req, order.number + " score=" + (order.proofCheck.score ?? "?"), true).catch(() => {});
      order.paymentStatus = "menunggu_verifikasi";
      await s.set(store.KEYS.orders, state.orders);
      out = { order: order };
    });
  } catch (e) {
    if (e && e.httpError) return fail(res, e.httpError[0], e.httpError[1]);
    throw e;
  }
  return send(res, 200, { ok: true, order: out.order });
}

async function epOrdersRate(req, res, body) {
  const stars = Math.floor(Number(body.stars) || 0);
  if (stars < 1 || stars > 5) return fail(res, 400, "Pilih bintangnya dulu ya.");
  let out = null;
  try {
    await db.tx(async (s) => {
      const state = await store.ensureSeeded(s);
      const order = state.orders.find((o) => o.id === Number(body.orderId));
      if (!order) throw { httpError: [404, "Pesanan tidak ditemukan."] };
      if (!orderAccess(state, req, body, order))
        throw { httpError: [403, "Pesanan ini bukan milikmu."] };
      if (order.status !== "selesai")
        throw { httpError: [400, "Rating cuma bisa dikirim setelah pesanan selesai."] };
      const pid = Number(body.productId);
      if (!order.items.find((it) => it.productId === pid))
        throw { httpError: [400, "Produk ini tidak ada di pesanan tersebut."] };
      if (state.ratings.find((r) => r.orderId === order.id && r.productId === pid))
        throw { httpError: [400, "Produk ini sudah kamu rating di pesanan ini."] };
      state.ratings.push({
        id: Date.now() * 1000 + crypto.randomInt(0, 1000),
        orderId: order.id,
        productId: pid,
        stars: stars,
        comment: String(body.comment || "").trim().slice(0, 500),
        buyerName: order.name,
        createdAt: Date.now(),
      });
      await s.set(store.KEYS.ratings, state.ratings);
      out = { ratings: state.ratings };
    });
  } catch (e) {
    if (e && e.httpError) return fail(res, e.httpError[0], e.httpError[1]);
    throw e;
  }
  return send(res, 200, { ok: true, ratings: out.ratings });
}

/* ---------------- admin ---------------- */

/* Brute-force guard for the admin PIN gate: after ADMIN_PIN_MAX_FAILS wrong
 * PINs in a row, the gate locks for ADMIN_PIN_LOCK_MS (persisted in
 * adminCfg, so it holds across restarts and instances). A correct PIN
 * resets the counter. */
const ADMIN_PIN_MAX_FAILS = 5;
const ADMIN_PIN_LOCK_MS = 15 * 60 * 1000;

/* Throws { httpError } on config/auth failure; otherwise runs fn in a tx. */
/* ---------------- admin persistent sessions ----------------
 * "Remember this device": after a successful PIN login the client may
 * exchange the PIN for a 30-day session token (raw token to the client,
 * only its SHA-256 hash is stored, same pattern as buyer sessions).
 * Later admin calls present it as the x-admin-session header instead of
 * the PIN. Logout revokes the token server-side; changing or resetting
 * the PIN revokes ALL admin sessions. */
const ADMIN_SESSION_TTL = 30 * 24 * 60 * 60 * 1000; // 30 days
const ADMIN_MAX_SESSIONS = 5;

const ADMIN_COOKIE = "rs_admin";
const ADMIN_FLAG_COOKIE = "rs_admin_flag";

function givenAdminSession(req) {
  const h =
    (req.headers &&
      (req.headers["x-admin-session"] || req.headers["X-Admin-Session"])) ||
    "";
  if (h) return h;
  // Remember-me cookie (set by /api/admin/session): lets the admin page
  // survive refreshes without depending on JS storage at all.
  const cookie = (req.headers && req.headers.cookie) || "";
  const m = new RegExp("(?:^|;\\s*)" + ADMIN_COOKIE + "=([^;]+)").exec(cookie);
  return m ? decodeURIComponent(m[1]) : "";
}

/* Set (or clear, maxAgeSec=0) the remember-me cookie pair: the HttpOnly
 * token cookie plus a JS-readable flag so the client knows a session may
 * exist and is worth validating on boot. */
function setAdminSessionCookies(res, token, maxAgeSec) {
  if (!res || typeof res.setHeader !== "function") return;
  const base = "; Path=/; SameSite=Lax; Secure";
  res.setHeader("Set-Cookie", [
    ADMIN_COOKIE +
      "=" +
      encodeURIComponent(token) +
      "; Max-Age=" +
      maxAgeSec +
      base +
      "; HttpOnly",
    ADMIN_FLAG_COOKIE +
      "=" +
      (maxAgeSec > 0 ? "1" : "") +
      "; Max-Age=" +
      maxAgeSec +
      base,
  ]);
}

function adminSessionValid(cfg, req) {
  const token = givenAdminSession(req);
  if (!token || !cfg || !Array.isArray(cfg.sessions)) return false;
  const hash = auth.hashToken(token);
  const now = Date.now();
  return cfg.sessions.some((s) => s.tokenHash === hash && s.expiresAt > now);
}

function pruneAdminSessions(cfg, nowMs) {
  cfg.sessions = (Array.isArray(cfg.sessions) ? cfg.sessions : []).filter(
    (s) => s.expiresAt > nowMs
  );
}

async function adminTx(req, fn) {
  const preState = await store.ensureSeeded(db);
  const cfg = preState.adminCfg || (preState.adminCfg = {});
  const nowMs = Date.now();
  // A valid remembered-device session authorizes on its own (even while
  // the PIN door is locked out — the lockout stops PIN guessing, and the
  // session holder is already authenticated). An invalid/expired session
  // token is rejected WITHOUT touching the PIN fail counter — unless the
  // request also carries a PIN, in which case the PIN flow decides (so a
  // stale stored token can never block a correct PIN login).
  if (givenAdminSession(req) && adminSessionValid(cfg, req)) {
    return db.tx(async (s) => {
      const state = await store.ensureSeeded(s);
      if (!process.env.ADMIN_PIN && !(state.adminCfg && state.adminCfg.pinHash))
        throw { httpError: [500, "PIN admin belum dikonfigurasi di server."] };
      return fn(state, s);
    });
  }
  if (givenAdminSession(req) && !givenPin(req))
    throw {
      httpError: [401, "Sesi admin di perangkat ini sudah berakhir. Masuk lagi pakai PIN ya."],
    };
  if (cfg.pinLockedUntil && cfg.pinLockedUntil > nowMs)
    throw {
      httpError: [
        429,
        "Terlalu banyak percobaan PIN salah. Pintu admin terkunci, coba lagi dalam " +
          Math.max(1, Math.ceil((cfg.pinLockedUntil - nowMs) / 60000)) +
          " menit.",
      ],
    };
  if (!(await adminPinOk(preState, givenPin(req)))) {
    cfg.pinFail = (cfg.pinFail || 0) + 1;
    security.logEvent("admin_pin_fail", req, "fails=" + cfg.pinFail, cfg.pinFail >= 3).catch(() => {});
    if (cfg.pinFail >= ADMIN_PIN_MAX_FAILS) {
      security.logEvent("admin_pin_lockout", req, "locked 15m", true).catch(() => {});
      cfg.pinLockedUntil = nowMs + ADMIN_PIN_LOCK_MS;
      cfg.pinFail = 0;
    }
    await db.set(store.KEYS.admin, cfg);
    throw { httpError: [401, "PIN salah. Coba lagi."] };
  }
  if (cfg.pinFail || cfg.pinLockedUntil) {
    cfg.pinFail = 0;
    cfg.pinLockedUntil = 0;
    await db.set(store.KEYS.admin, cfg);
  }
  return db.tx(async (s) => {
    const state = await store.ensureSeeded(s);
    if (!process.env.ADMIN_PIN && !(state.adminCfg && state.adminCfg.pinHash))
      throw { httpError: [500, "PIN admin belum dikonfigurasi di server."] };
    return fn(state, s);
  });
}

function adminCatch(res, e) {
  if (e && e.httpError) return fail(res, e.httpError[0], e.httpError[1]);
  throw e;
}

async function epAdminState(req, res) {
  try {
    const out = await adminTx(req, async (state, s) => {
      await sweepAndSave(state, s);
      return {
        products: state.products,
        flashSale: state.flashSale || [],
        serverNow: Date.now(),
        journals: state.journals || [],
        orders: state.orders,
        shipCfg: state.shipCfg,
        payCfg: state.payCfg,
        adminEmail: state.adminCfg ? state.adminCfg.email : "",
        securityEvents: await security.recentEvents(50),
        pinCustom: !!(state.adminCfg && state.adminCfg.pinHash),
      };
    });
    return send(res, 200, Object.assign({ ok: true }, out));
  } catch (e) {
    return adminCatch(res, e);
  }
}

/* Image URLs stored for a product must be safe to render in <img src>:
 * data:image/*, relative/same-origin paths, or https: URLs only. */
function isSafeImageUrl(u) {
  const s = String(u == null ? "" : u).trim();
  if (!s) return true; // empty = no image, allowed
  if (/^data:image\/(png|jpe?g|gif|webp|svg\+xml);/i.test(s)) return true;
  if (/^https:\/\//i.test(s)) return true;
  if (/^[a-z][a-z0-9+.-]*:/i.test(s)) return false;
  if (s.indexOf("//") === 0) return false;
  return true;
}

async function epAdminSaveProducts(req, res, body) {
  try {
    const out = await adminTx(req, async (state, s) => {
      if (!Array.isArray(body.products))
        throw { httpError: [400, "Data produk tidak valid."] };
      for (const p of body.products) {
        const urls = [p.img]
          .concat(p.colorPhotos ? Object.values(p.colorPhotos) : [])
          .concat(Array.isArray(p.gallery) ? p.gallery : []);
        if (urls.some((u) => !isSafeImageUrl(u)))
          throw { httpError: [400, "URL foto produk tidak valid."] };
      }
      await s.set(store.KEYS.products, body.products);
      return { products: body.products };
    });
    return send(res, 200, { ok: true, products: out.products });
  } catch (e) {
    return adminCatch(res, e);
  }
}


/* Flash sale: admin menyimpan array aturan utuh (pola save-journals).
 * `sold` dipertahankan server per id; settings/payCfg tidak disentuh. */
async function epAdminSaveFlashSale(req, res, body) {
  try {
    const out = await adminTx(req, async (state, s) => {
      const rules = flashsale.normalizeRules(
        body.flashSale,
        state.flashSale,
        state.products
      );
      state.flashSale = rules;
      await s.set(store.KEYS.flashSale, rules);
      return { flashSale: rules };
    });
    return send(res, 200, { ok: true, flashSale: out.flashSale, serverNow: Date.now() });
  } catch (e) {
    return adminCatch(res, e);
  }
}

/* ---------------- journals (admin-managed articles) ---------------- */

/* Slugs of the 4 static articles baked into index.html — dynamic journals
 * must never shadow them. */
const STATIC_JOURNAL_SLUGS = [
  "styling-kaos-grafis",
  "panduan-ukuran-oversized-vs-regular",
  "merawat-sablon-heavyweight",
  "kenapa-hitam-nggak-pernah-mati",
];
const MAX_JOURNALS = 100;
const MAX_JOURNAL_BODY_CHARS = 20000;

function journalSlugify(text) {
  return String(text || "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80)
    .replace(/-+$/g, "");
}

/* Validate + normalize the full journals array sent by the admin panel.
 * Throws httpError on invalid input. Text is stored raw; the frontend
 * escapes HTML at render time. */
function normalizeJournals(input) {
  if (!Array.isArray(input))
    throw { httpError: [400, "Data jurnal tidak valid."] };
  if (input.length > MAX_JOURNALS)
    throw { httpError: [400, "Jurnal maksimal " + MAX_JOURNALS + " artikel."] };
  const used = new Set(STATIC_JOURNAL_SLUGS);
  const now = Date.now();
  return input.map((raw, idx) => {
    const j = raw && typeof raw === "object" ? raw : {};
    const title = String(j.title || "").trim().slice(0, 160);
    if (!title)
      throw { httpError: [400, "Judul jurnal wajib diisi."] };
    const summary = String(j.summary || "").trim().slice(0, 300);
    let body = "";
    if (Array.isArray(j.body)) body = j.body.map((p) => String(p || "").trim()).filter(Boolean).join("\n\n");
    else body = String(j.body || "").trim();
    if (body.length > MAX_JOURNAL_BODY_CHARS)
      throw { httpError: [400, "Isi jurnal terlalu panjang (maks " + MAX_JOURNAL_BODY_CHARS + " karakter)."] };
    if (!body)
      throw { httpError: [400, "Isi jurnal wajib diisi."] };
    const image = String(j.image || "").trim();
    if (image) {
      const okData = /^data:image\/(png|jpe?g|webp|gif);base64,[A-Za-z0-9+/=]+$/.test(image);
      const okUrl = /^https?:\/\/[^\s"'<>]+$/.test(image);
      if (!okData && !okUrl)
        throw { httpError: [400, "Foto jurnal tidak valid."] };
      if (image.length > MAX_PROOF_CHARS)
        throw { httpError: [400, "Foto jurnal terlalu besar — pakai foto di bawah ±1,5 MB."] };
    }
    let slug = journalSlugify(j.slug) || journalSlugify(title) || "jurnal-" + (idx + 1);
    if (used.has(slug)) {
      let n = 2;
      while (used.has(slug + "-" + n)) n++;
      slug = slug + "-" + n;
    }
    used.add(slug);
    const created = Number(j.createdAt);
    return {
      id: String(j.id || slug),
      slug: slug,
      title: title,
      summary: summary,
      body: body,
      image: image,
      createdAt: Number.isFinite(created) && created > 0 ? created : now,
      updatedAt: now,
    };
  });
}

async function epAdminSaveJournals(req, res, body) {
  try {
    const out = await adminTx(req, async (state, s) => {
      const journals = normalizeJournals(body.journals);
      await s.set(store.KEYS.journals, journals);
      return { journals: journals };
    });
    return send(res, 200, { ok: true, journals: out.journals });
  } catch (e) {
    return adminCatch(res, e);
  }
}

async function epAdminSaveSettings(req, res, body) {
  try {
    const out = await adminTx(req, async (state, s) => {
      if (body.shipCfg && typeof body.shipCfg === "object") {
        state.shipCfg = body.shipCfg;
        await s.set(store.KEYS.ship, state.shipCfg);
      }
      if (body.payCfg && typeof body.payCfg === "object") {
        const pc = Object.assign({}, body.payCfg);
        function clampPart(v, max, dflt) {
          const n = Number(v);
          return Number.isFinite(n)
            ? Math.min(max, Math.max(0, Math.round(n)))
            : dflt;
        }
        pc.deadlineHours = clampPart(pc.deadlineHours, PAY_DEADLINE_MAX_HOURS, DEFAULT_PAY_DEADLINE_HOURS);
        pc.deadlineMinutes = clampPart(pc.deadlineMinutes, 59, 0);
        pc.deadlineSeconds = clampPart(pc.deadlineSeconds, 59, 0);
        state.payCfg = pc;
        await s.set(store.KEYS.pay, state.payCfg);
      }
      return { shipCfg: state.shipCfg, payCfg: state.payCfg };
    });
    return send(res, 200, Object.assign({ ok: true }, out));
  } catch (e) {
    return adminCatch(res, e);
  }
}

async function epAdminOrderStatus(req, res, body) {
  const status = String(body.status || "");
  if (ORDER_STATUSES.indexOf(status) < 0) return fail(res, 400, "Status tidak dikenal.");
  let prevStatus = null;
  try {
    const out = await adminTx(req, async (state, s) => {
      const order = state.orders.find((o) => o.id === Number(body.orderId));
      if (!order) throw { httpError: [404, "Pesanan tidak ditemukan."] };
      const resiIn = body.resi !== undefined ? String(body.resi || "").trim().slice(0, 60) : "";
      const effectiveResi = resiIn || order.resi || "";
      if (status === "dikirim" && !effectiveResi)
        throw {
          httpError: [400, "Isi nomor resi dulu sebelum ubah status ke Dikirim ya."],
        };
      if (resiIn) order.resi = resiIn;
      prevStatus = order.status;
      order.status = status;
      // Manual cancel BEFORE shipping returns the reserved variant stock,
      // exactly like the payment-deadline auto-cancel sweep. Guarded by the
      // previous status so re-saving "batal" never restores stock twice,
      // and orders already shipped/completed keep their stock consumed.
      if (
        status === "batal" &&
        prevStatus !== "batal" &&
        (prevStatus === "baru" || prevStatus === "diproses")
      ) {
        order.cancelledAt = Date.now();
        for (const it of order.items || []) {
          const p = state.products.find((x) => x.id === Number(it.productId));
          if (!p) continue;
          const v = p.variants.find((x) => x.size === it.size && x.color === it.color);
          if (v) v.stock += Math.max(0, Math.floor(Number(it.qty) || 0));
        }
        await s.set(store.KEYS.products, state.products);
        if (flashsale.restoreSold(state.flashSale, order))
          await s.set(store.KEYS.flashSale, state.flashSale);
      }
      await s.set(store.KEYS.orders, state.orders);
      return { order: order };
    });
    // Buyer push on first transition to Dikirim — never breaks admin flow.
    if (status === "dikirim" && prevStatus !== "dikirim")
      await push.notifyBuyerShipped(out.order);
    return send(res, 200, { ok: true, order: out.order });
  } catch (e) {
    return adminCatch(res, e);
  }
}

async function epAdminVerifyPayment(req, res, body) {
  let prevPayStatus = null;
  try {
    const out = await adminTx(req, async (state, s) => {
      const order = state.orders.find((o) => o.id === Number(body.orderId));
      if (!order) throw { httpError: [404, "Pesanan tidak ditemukan."] };
      prevPayStatus = order.paymentStatus;
      if (body.ok) {
        order.paymentStatus = "dibayar";
      } else {
        order.paymentStatus = "belum_bayar";
        order.proof = null;
        order.proofCheck = null;
      }
      await s.set(store.KEYS.orders, state.orders);
      return { order: order };
    });
    // Buyer push when payment first becomes verified (Lunas).
    if (body.ok && prevPayStatus !== "dibayar")
      await push.notifyBuyerPaid(out.order);
    return send(res, 200, { ok: true, order: out.order });
  } catch (e) {
    return adminCatch(res, e);
  }
}

/* Exchange a valid PIN (or an existing session) for a fresh 30-day
 * remembered-device session token. PIN attempts go through adminTx, so
 * the lockout protects this door too. */
async function epAdminSession(req, res) {
  try {
    const out = await adminTx(req, async (state, s) => {
      const cfg = state.adminCfg || (state.adminCfg = {});
      const nowMs = Date.now();
      pruneAdminSessions(cfg, nowMs);
      const token = auth.newSessionToken();
      cfg.sessions.push({
        tokenHash: auth.hashToken(token),
        createdAt: nowMs,
        expiresAt: nowMs + ADMIN_SESSION_TTL,
      });
      while (cfg.sessions.length > ADMIN_MAX_SESSIONS) cfg.sessions.shift();
      await s.set(store.KEYS.admin, cfg);
      return { token: token, expiresAt: nowMs + ADMIN_SESSION_TTL };
    });
    setAdminSessionCookies(res, out.token, Math.floor(ADMIN_SESSION_TTL / 1000));
    return send(res, 200, { ok: true, expiresAt: out.expiresAt });
  } catch (e) {
    return adminCatch(res, e);
  }
}

/* Revoke the presented session token (logout from this device). */
async function epAdminLogout(req, res) {
  try {
    await adminTx(req, async (state, s) => {
      const token = givenAdminSession(req);
      if (token && state.adminCfg && Array.isArray(state.adminCfg.sessions)) {
        const hash = auth.hashToken(token);
        state.adminCfg.sessions = state.adminCfg.sessions.filter(
          (x) => x.tokenHash !== hash
        );
        await s.set(store.KEYS.admin, state.adminCfg);
      }
      return {};
    });
    setAdminSessionCookies(res, "", 0);
    return send(res, 200, { ok: true });
  } catch (e) {
    return adminCatch(res, e);
  }
}

/* ---------------- router ---------------- */

/* Owner changes the admin PIN and/or the recovery email. Changing the PIN
 * requires re-typing the current PIN in the body (on top of the header). */
async function epAdminChangePin(req, res, body) {
  const newPin = String(body.newPin || "");
  const email = String(body.email || "").trim().toLowerCase();
  if (newPin && newPin.length < 6)
    return fail(res, 400, "PIN baru minimal 6 karakter.");
  if (email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email))
    return fail(res, 400, "Format email pemilik tidak valid.");
  if (!newPin && !email)
    return fail(res, 400, "Tidak ada perubahan yang disimpan.");
  try {
    const out = await adminTx(req, async (state, s) => {
      if (newPin) {
        if (!(await adminPinOk(state, String(body.currentPin || ""))))
          throw { httpError: [400, "PIN saat ini salah."] };
        state.adminCfg.pinHash = await auth.hashPassword(newPin);
        state.adminCfg.sessions = []; // PIN changed: sign out every device
      }
      if (email) state.adminCfg.email = email;
      await s.set(store.KEYS.admin, state.adminCfg);
      return {
        adminEmail: state.adminCfg.email,
        pinCustom: !!state.adminCfg.pinHash,
      };
    });
    return send(res, 200, Object.assign({ ok: true }, out));
  } catch (e) {
    return adminCatch(res, e);
  }
}

/* Forgot-PIN for the owner: OTP to the owner email on file, then set a new
 * PIN. The new PIN is stored hashed and replaces the env fallback. */
async function epAdminForgotStart(req, res, body) {
  const email = String(body.email || "").trim().toLowerCase();
  try {
    await db.tx(async (s) => {
      const state = await store.ensureSeeded(s);
      // Anti-enumeration: non-owner email gets the same ok, no OTP sent,
      // so guessing the owner email is never confirmed.
      if (!state.adminCfg || state.adminCfg.email !== email) return;
      await issueOtp(state, s, "admin_reset", email, {});
    });
  } catch (e) {
    if (e && e.httpError) return fail(res, e.httpError[0], e.httpError[1]);
    return fail(res, 502, "Gagal mengirim kode, coba lagi");
  }
  return send(res, 200, { ok: true });
}

async function epAdminForgotVerify(req, res, body) {
  const email = String(body.email || "").trim().toLowerCase();
  const code = String(body.code || "").trim();
  const newPin = String(body.newPin || "");
  if (newPin.length < 6) return fail(res, 400, "PIN baru minimal 6 karakter.");
  const newHash = await auth.hashPassword(newPin);
  try {
    await db.tx(async (s) => {
      const state = await store.ensureSeeded(s);
      if (!state.adminCfg || state.adminCfg.email !== email)
        throw { httpError: [400, "Kode tidak ditemukan — minta kode baru ya."] };
      const chk = checkOtp(state, "admin_reset", email, code);
      if (chk.error) {
        if (chk.saveAttempts) await s.set(store.KEYS.otpCodes, state.otpCodes);
        if (chk.burn) {
          state.otpCodes = state.otpCodes.filter((o) => o !== chk.burn);
          await s.set(store.KEYS.otpCodes, state.otpCodes);
        }
        throw { httpError: [400, chk.error] };
      }
      state.adminCfg.pinHash = newHash;
      state.adminCfg.sessions = []; // PIN reset: sign out every device
      state.otpCodes = state.otpCodes.filter((o) => o !== chk.otp);
      await s.set(store.KEYS.admin, state.adminCfg);
      await s.set(store.KEYS.otpCodes, state.otpCodes);
    });
  } catch (e) {
    if (e && e.httpError) return fail(res, e.httpError[0], e.httpError[1]);
    throw e;
  }
  return send(res, 200, { ok: true });
}

/* ---------------- web push (admin order notifications) ---------------- */

async function epPushVapidKey(req, res) {
  const vapid = await push.getVapid();
  return send(res, 200, { ok: true, publicKey: vapid.publicKey });
}

async function epPushSubscribe(req, res, body) {
  try {
    const out = await adminTx(req, async () => {
      const count = await push.saveSub(body && body.subscription);
      return { count: count };
    });
    return send(res, 200, { ok: true, devices: out.count });
  } catch (e) {
    return adminCatch(res, e);
  }
}

async function epPushUnsubscribe(req, res, body) {
  try {
    const out = await adminTx(req, async () => {
      const count = await push.removeSub(body && body.endpoint);
      return { count: count };
    });
    return send(res, 200, { ok: true, devices: out.count });
  } catch (e) {
    return adminCatch(res, e);
  }
}

/* ---------------- web push (buyer order notifications) ----------------
 * A buyer device subscribes right after checkout. Ownership proof: the
 * order number plus the checkout email (primary) — or, when the order
 * has no email (email is optional at checkout), the checkout phone.
 * A logged-in buyer who owns the order also passes. Without a match
 * nothing is stored, so nobody can subscribe to someone else's order. */
async function epPushBuyerSubscribe(req, res, body) {
  const number = String((body && body.orderNumber) || "").trim().toUpperCase();
  const email = String((body && body.email) || "").trim().toLowerCase();
  const phone = store.normPhone((body && body.phone) || "");
  if (!number) return fail(res, 400, "Nomor pesanan wajib diisi.");
  let order = null;
  try {
    await db.tx(async (s) => {
      const state = await store.ensureSeeded(s);
      order =
        state.orders.find((o) => String(o.number).toUpperCase() === number) || null;
      if (!order) throw { httpError: [404, "Pesanan tidak ditemukan."] };
      const ctx = findSession(state, req);
      const orderEmail = String(order.email || "").trim().toLowerCase();
      const owns =
        (ctx && order.buyerId && ctx.buyer.id === order.buyerId) ||
        (orderEmail && email && email === orderEmail) ||
        (!orderEmail && validPhone(phone) && phone === store.normPhone(order.phone));
      if (!owns)
        throw {
          httpError: [403, "Pesanan ini tidak cocok dengan email/HP checkout-nya."],
        };
      await push.saveBuyerSub(body && body.subscription, {
        email: orderEmail || email,
        phone: order.phone,
        buyerId: order.buyerId || null,
        orderNumber: order.number,
      });
    });
  } catch (e) {
    if (e && e.httpError) return fail(res, e.httpError[0], e.httpError[1]);
    if (e && /Subscription|Endpoint/.test(e.message || ""))
      return fail(res, 400, e.message);
    throw e;
  }
  // "Pesanan tercatat" confirmation to the just-subscribed device.
  await push.notifyBuyerRecorded(order);
  return send(res, 200, { ok: true, orderNumber: order.number });
}

/* The push endpoint URL itself is an unguessable capability issued to
 * that one device, so presenting it is proof enough to unsubscribe it.
 * Only the buyer list is touched — an admin subscription on the same
 * device (push_subs) is a separate entry and stays alive. */
async function epPushBuyerUnsubscribe(req, res, body) {
  const endpoint = String((body && body.endpoint) || "");
  if (!endpoint) return fail(res, 400, "Endpoint wajib diisi.");
  const count = await push.removeBuyerSub(endpoint);
  return send(res, 200, { ok: true, devices: count });
}

const ROUTES = {
  "GET /api/bootstrap": epBootstrap,
  "GET /api/push/vapid-public-key": epPushVapidKey,
  "POST /api/push/subscribe": epPushSubscribe,
  "POST /api/push/unsubscribe": epPushUnsubscribe,
  "POST /api/push/buyer-subscribe": epPushBuyerSubscribe,
  "POST /api/push/buyer-unsubscribe": epPushBuyerUnsubscribe,
  "POST /api/bootstrap": epBootstrap,
  "POST /api/auth/register/start": epRegisterStart,
  "POST /api/auth/register/verify": epRegisterVerify,
  "POST /api/auth/login": epLogin,
  "POST /api/auth/logout": epLogout,
  "GET /api/auth/me": epMe,
  "POST /api/auth/me": epMe,
  "POST /api/auth/profile/update": epProfileUpdate,
  "POST /api/auth/password/change": epPasswordChange,
  "POST /api/auth/forgot/start": epForgotStart,
  "POST /api/auth/forgot/verify": epForgotVerify,
  "POST /api/orders/create": epOrdersCreate,
  "GET /api/orders/mine": epOrdersMine,
  "POST /api/orders/mine": epOrdersMine,
  "POST /api/orders/track": epOrdersTrack,
  "POST /api/orders/proof": epOrdersProof,
  "POST /api/orders/rate": epOrdersRate,
  "GET /api/admin/state": epAdminState,
  "POST /api/admin/state": epAdminState,
  "POST /api/admin/save-products": epAdminSaveProducts,
  "POST /api/admin/save-flash-sale": epAdminSaveFlashSale,
  "POST /api/admin/save-journals": epAdminSaveJournals,
  "POST /api/admin/save-settings": epAdminSaveSettings,
  "POST /api/admin/order-status": epAdminOrderStatus,
  "POST /api/admin/verify-payment": epAdminVerifyPayment,
  "POST /api/admin/change-pin": epAdminChangePin,
  "POST /api/admin/session": epAdminSession,
  "POST /api/admin/logout": epAdminLogout,
  "POST /api/admin/forgot/start": epAdminForgotStart,
  "POST /api/admin/forgot/verify": epAdminForgotVerify,
};

/* Light global rate limit (in-memory, per instance): 240 req/menit per IP.
 * Longgar — checkout normal hanya belasan request. Dilewati bila IP tidak
 * bisa ditentukan (mis. pemanggilan langsung dari tes). */
const RL_WINDOW_MS = 60 * 1000;
const RL_MAX = 240;
const rlHits = new Map();
function rateLimited(req, bucket, max, windowMs) {
  const ip = security.clientIp(req);
  if (!ip) return false;
  const key = (bucket || "global") + "|" + ip;
  const win = windowMs || RL_WINDOW_MS;
  const now = Date.now();
  const list = (rlHits.get(key) || []).filter((t) => now - t < win);
  list.push(now);
  rlHits.set(key, list);
  if (rlHits.size > 10000) rlHits.clear();
  return list.length > (max || RL_MAX);
}
/* Per-route IP limits (in-memory per serverless instance; account/PIN
 * lockouts + OTP limits in KV remain the hard backstop). Generous for
 * real buyers, tight enough to stop checkout spam / credential stuffing. */
const ROUTE_LIMITS = {
  "POST /api/orders/create": [10, 10 * 60 * 1000],
  "POST /api/orders/proof": [20, 10 * 60 * 1000],
  "POST /api/orders/track": [30, 10 * 60 * 1000],
  "POST /api/auth/login": [20, 10 * 60 * 1000],
  "POST /api/auth/register/start": [10, 60 * 60 * 1000],
  "POST /api/admin/session": [20, 10 * 60 * 1000],
  "GET /api/bootstrap": [120, 60 * 1000],
  "POST /api/bootstrap": [120, 60 * 1000],
};

async function handler(req, res) {
  try {
    if (req.method !== "GET" && !security.originOk(req)) {
      security.logEvent("csrf_origin_reject", req, req.method + " " + (req.url || ""), false).catch(() => {});
      return fail(res, 403, "Permintaan ditolak (origin tidak cocok).");
    }
    if (rateLimited(req)) {
      security.logEvent("rate_limit_global", req, req.method + " " + (req.url || ""), false).catch(() => {});
      return fail(res, 429, "Terlalu banyak permintaan — coba lagi sebentar.");
    }
    const url = new URL(req.url || "/", "http://localhost");
    let path = url.pathname.replace(/\/+$/, "") || "/";
    const rewritten = url.searchParams.get("__p");
    if (rewritten) path = rewritten.replace(/\/+$/, "") || "/";
    if (path === "/api" || path === "/api/index" || path === "/api/index.js") {
      return send(res, 200, { ok: true, service: "laras-prod" });
    }
    if (
      path === "/icon-192.png" ||
      path === "/icon-512.png" ||
      path === "/badge-96.png"
    ) {
      const buf = Buffer.from(
        path === "/icon-192.png"
          ? icons.ICON_192
          : path === "/icon-512.png"
            ? icons.ICON_512
            : icons.BADGE_96,
        "base64"
      );
      res.writeHead(200, {
        "Content-Type": "image/png",
        "Content-Length": buf.length,
        "Cache-Control": "public, max-age=86400",
      });
      return res.end(buf);
    }
    const routeKey = req.method + " " + path;
    const route = ROUTES[routeKey];
    if (!route) return fail(res, 404, "Endpoint tidak ditemukan.");
    const rl = ROUTE_LIMITS[routeKey];
    const kvRoutes = ["POST /api/orders/create", "POST /api/auth/login", "POST /api/admin/session", "POST /api/auth/register/start"];
    if (rl && (kvRoutes.indexOf(routeKey) >= 0
      ? await security.kvRateLimited(routeKey, req, rl[0], rl[1])
      : rateLimited(req, routeKey, rl[0], rl[1]))) {
      security.logEvent("rate_limit_route", req, routeKey, routeKey.indexOf("orders/create") >= 0).catch(() => {});
      return fail(res, 429, "Terlalu banyak permintaan — coba lagi sebentar.");
    }
    const body =
      req.method === "GET" ? {} : await readBody(req);
    return await route(req, res, body);
  } catch (e) {
    if (e && e.httpError) return fail(res, e.httpError[0], e.httpError[1]);
    console.error("[laras-prod]", e);
    return fail(res, 500, "Terjadi kesalahan di server. Coba lagi ya.");
  }
}

module.exports = handler;
module.exports.ROUTES = ROUTES;
