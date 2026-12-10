"use strict";
/* Web Push for new-order admin notifications — zero dependencies.
 *
 * Implements VAPID (RFC 8292, ES256 JWT) and payload encryption
 * (RFC 8291, aes128gcm content encoding) with Node's built-in crypto,
 * so it runs identically on Vercel serverless and the portable server.
 * No third-party push service: subscriptions go straight from the
 * admin's browser to this server, sends go straight to the browser
 * vendor's push endpoint (FCM / Mozilla / Apple). 100% free.
 *
 * Storage (KV):
 *   settings_push   -> { publicKey, privateJwk }   (generated once)
 *   push_subs       -> [ { endpoint, keys: { p256dh, auth } }, ... ]  (admin)
 *   push_subs_buyer -> [ { endpoint, keys, email, phone, buyerId,
 *                          orders: [orderNumber, ...], createdAt, updatedAt } ]
 *                      (buyer devices, bound to their orders — separate
 *                      from admin subs so the two never disturb each other)
 *
 * Failure contract: every exported async function swallows its own
 * errors — a broken push must NEVER break checkout or admin flows.
 */
const crypto = require("crypto");
const https = require("https");
const db = require("./db");

const SUBS_KEY = "push_subs";
const BUYER_SUBS_KEY = "push_subs_buyer";
const CFG_KEY = "settings_push";
const BUYER_SUBS_MAX = 500; // global cap, oldest pruned first
const BUYER_ORDERS_MAX = 30; // order numbers remembered per device
const PUSH_TIMEOUT_MS = 3500;

/* ---------------- base64url ---------------- */

function b64url(buf) {
  return Buffer.from(buf)
    .toString("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

function b64urlDecode(str) {
  let s = String(str || "").replace(/-/g, "+").replace(/_/g, "/");
  while (s.length % 4) s += "=";
  return Buffer.from(s, "base64");
}

/* ---------------- VAPID keys ---------------- */

/* Returns { publicKey (b64url, 65-byte uncompressed point), privateKey
 * (KeyObject) }. Generates and persists a fresh P-256 pair on first use. */
async function getVapid() {
  const cfg = await db.get(CFG_KEY);
  if (cfg && cfg.publicKey && cfg.privateJwk) {
    return {
      publicKey: cfg.publicKey,
      privateKey: crypto.createPrivateKey({ key: cfg.privateJwk, format: "jwk" }),
    };
  }
  const pair = crypto.generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const jwk = pair.privateKey.export({ format: "jwk" });
  const pub = pair.publicKey.export({ format: "jwk" });
  const raw = Buffer.concat([
    Buffer.from([0x04]),
    b64urlDecode(pub.x),
    b64urlDecode(pub.y),
  ]);
  const publicKey = b64url(raw);
  await db.set(CFG_KEY, { publicKey: publicKey, privateJwk: jwk });
  return { publicKey: publicKey, privateKey: pair.privateKey };
}

function vapidJwt(audience, vapid) {
  const header = b64url(JSON.stringify({ typ: "JWT", alg: "ES256" }));
  const payload = b64url(
    JSON.stringify({
      aud: audience,
      exp: Math.floor(Date.now() / 1000) + 12 * 60 * 60,
      sub: "mailto:" + (process.env.ADMIN_EMAIL || "kasepfajar888@gmail.com"),
    })
  );
  const sig = crypto.sign("sha256", Buffer.from(header + "." + payload), {
    key: vapid.privateKey,
    dsaEncoding: "ieee-p1363",
  });
  return header + "." + payload + "." + b64url(sig);
}

/* ---------------- RFC 8291 aes128gcm encryption ---------------- */

function hmac(key, data) {
  return crypto.createHmac("sha256", key).update(data).digest();
}

/* Encrypt `plaintext` (Buffer) for one subscription.
 * Returns the full message body (header || ciphertext). */
function encryptPayload(p256dhB64, authB64, plaintext) {
  const uaPublic = b64urlDecode(p256dhB64); // 65-byte uncompressed point
  const authSecret = b64urlDecode(authB64); // 16 bytes

  const asEcdh = crypto.createECDH("prime256v1");
  asEcdh.generateKeys();
  const asPublic = asEcdh.getPublicKey(null, "uncompressed"); // 65 bytes
  const ecdhSecret = asEcdh.computeSecret(uaPublic);

  // IKM: HKDF with the auth secret as salt (RFC 8291 §3.3)
  const prkKey = hmac(authSecret, ecdhSecret);
  const keyInfo = Buffer.concat([
    Buffer.from("WebPush: info\0", "utf8"),
    uaPublic,
    asPublic,
  ]);
  const ikm = hmac(prkKey, Buffer.concat([keyInfo, Buffer.from([0x01])]));

  const salt = crypto.randomBytes(16);
  const prk = hmac(salt, ikm);
  const cek = hmac(
    prk,
    Buffer.concat([Buffer.from("Content-Encoding: aes128gcm\0", "utf8"), Buffer.from([0x01])])
  ).slice(0, 16);
  const nonce = hmac(
    prk,
    Buffer.concat([Buffer.from("Content-Encoding: nonce\0", "utf8"), Buffer.from([0x01])])
  ).slice(0, 12);

  // Single record: payload + 0x02 (final-record delimiter, no padding)
  const record = Buffer.concat([plaintext, Buffer.from([0x02])]);
  const cipher = crypto.createCipheriv("aes-128-gcm", cek, nonce);
  const ct = Buffer.concat([cipher.update(record), cipher.final(), cipher.getAuthTag()]);

  const rs = Buffer.alloc(4);
  rs.writeUInt32BE(4096, 0);
  const header = Buffer.concat([salt, rs, Buffer.from([asPublic.length]), asPublic]);
  return Buffer.concat([header, ct]);
}

/* ---------------- sending ---------------- */

function postToPushEndpoint(endpoint, body, jwt, publicKey) {
  return new Promise((resolve) => {
    let url;
    try {
      url = new URL(endpoint);
    } catch (_) {
      return resolve({ status: 0 });
    }
    const req = https.request(
      {
        method: "POST",
        hostname: url.hostname,
        port: url.port || 443,
        path: url.pathname + url.search,
        headers: {
          "Content-Type": "application/octet-stream",
          "Content-Encoding": "aes128gcm",
          "Content-Length": body.length,
          TTL: "86400",
          Urgency: "high",
          Authorization: "vapid t=" + jwt + ", k=" + publicKey,
        },
        timeout: PUSH_TIMEOUT_MS,
      },
      (resp) => {
        resp.on("data", () => {});
        resp.on("end", () => resolve({ status: resp.statusCode || 0 }));
      }
    );
    req.on("timeout", () => {
      req.destroy();
      resolve({ status: 0 });
    });
    req.on("error", () => resolve({ status: 0 }));
    req.end(body);
  });
}

async function loadSubs() {
  const subs = await db.get(SUBS_KEY);
  return Array.isArray(subs) ? subs : [];
}

async function saveSub(subscription) {
  const subs = await loadSubs();
  const ep = String(subscription && subscription.endpoint || "");
  if (!ep || !subscription.keys || !subscription.keys.p256dh || !subscription.keys.auth)
    throw new Error("Subscription tidak lengkap.");
  const clean = {
    endpoint: ep,
    keys: { p256dh: String(subscription.keys.p256dh), auth: String(subscription.keys.auth) },
  };
  const next = subs.filter((x) => x.endpoint !== ep);
  next.push(clean);
  await db.set(SUBS_KEY, next);
  return next.length;
}

async function removeSub(endpoint) {
  const subs = await loadSubs();
  const next = subs.filter((x) => x.endpoint !== String(endpoint || ""));
  if (next.length !== subs.length) await db.set(SUBS_KEY, next);
  return next.length;
}

/* Send one payload object to a list of subscriptions.
 * Returns { sent, dead: [endpoint, ...] } — caller prunes the dead
 * (404/410) from whichever KV list they came from. Never throws. */
async function sendToSubs(subs, payloadObj) {
  const vapid = await getVapid();
  const plaintext = Buffer.from(JSON.stringify(payloadObj), "utf8");
  let sent = 0;
  const dead = [];
  await Promise.all(
    subs.map(async (sub) => {
      try {
        const audience = new URL(sub.endpoint).origin;
        const jwt = vapidJwt(audience, vapid);
        const body = encryptPayload(sub.keys.p256dh, sub.keys.auth, plaintext);
        const r = await postToPushEndpoint(sub.endpoint, body, jwt, vapid.publicKey);
        if (r.status >= 200 && r.status < 300) sent++;
        else if (r.status === 404 || r.status === 410) dead.push(sub.endpoint);
      } catch (_) {
        /* one bad device must not affect the others */
      }
    })
  );
  return { sent: sent, dead: dead };
}

/* Send one payload object to every registered admin device.
 * Dead subscriptions (404/410) are pruned. Never throws. */
async function sendToAll(payloadObj) {
  try {
    const subs = await loadSubs();
    if (!subs.length) return { sent: 0, pruned: 0 };
    const r = await sendToSubs(subs, payloadObj);
    for (const ep of r.dead) await removeSub(ep);
    return { sent: r.sent, pruned: r.dead.length };
  } catch (e) {
    console.error("[push] sendToAll failed:", e && e.message);
    return { sent: 0, pruned: 0 };
  }
}

/* ---------------- order notification ---------------- */

function rp(n) {
  return "Rp" + Math.round(Number(n) || 0).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ".");
}

function orderPayload(order) {
  const items = Array.isArray(order.items) ? order.items : [];
  let summary = "Pesanan baru masuk";
  if (items.length === 1) {
    summary = items[0].qty + "× " + items[0].name;
  } else if (items.length > 1) {
    const totalQty = items.reduce((a, x) => a + (Number(x.qty) || 0), 0);
    summary = items[0].name + " +" + (items.length - 1) + " item lain (" + totalQty + " pcs)";
  }
  return {
    title: "Order Baru — " + (order.number || "RAWSTATE"),
    body: summary + " • " + rp(order.total),
    url: "/",
    tag: "order-" + (order.number || order.id || ""),
  };
}

async function notifyNewOrder(order) {
  try {
    return await sendToAll(orderPayload(order));
  } catch (e) {
    console.error("[push] notifyNewOrder failed:", e && e.message);
    return { sent: 0, pruned: 0 };
  }
}

/* ---------------- buyer subscriptions ----------------
 * One entry per device (endpoint). The handler validates that the
 * order really belongs to the email/phone before calling saveBuyerSub;
 * this module only stores and sends. */

function normEmail(e) {
  return String(e || "").trim().toLowerCase();
}
function normPhone(p) {
  let d = String(p || "").replace(/\D/g, "");
  if (d.indexOf("62") === 0) d = "0" + d.slice(2);
  return d;
}

async function loadBuyerSubs() {
  const subs = await db.get(BUYER_SUBS_KEY);
  return Array.isArray(subs) ? subs : [];
}

/* Bind a device to an order. Re-subscribing the same endpoint merges:
 * the order number is added, identity fields refreshed. */
async function saveBuyerSub(subscription, ident) {
  const ep = String((subscription && subscription.endpoint) || "");
  if (!ep || !subscription.keys || !subscription.keys.p256dh || !subscription.keys.auth)
    throw new Error("Subscription tidak lengkap.");
  if (!/^https:\/\//.test(ep)) throw new Error("Endpoint push tidak valid.");
  const subs = await loadBuyerSubs();
  const now = Date.now();
  let entry = subs.find((x) => x.endpoint === ep);
  if (!entry) {
    entry = { endpoint: ep, orders: [], createdAt: now };
    subs.push(entry);
  }
  entry.keys = {
    p256dh: String(subscription.keys.p256dh),
    auth: String(subscription.keys.auth),
  };
  if (ident.email) entry.email = normEmail(ident.email);
  if (ident.phone) entry.phone = normPhone(ident.phone);
  if (ident.buyerId) entry.buyerId = ident.buyerId;
  if (ident.orderNumber && entry.orders.indexOf(ident.orderNumber) < 0)
    entry.orders.push(ident.orderNumber);
  entry.orders = entry.orders.slice(-BUYER_ORDERS_MAX);
  entry.updatedAt = now;
  const next = subs.slice(-BUYER_SUBS_MAX);
  await db.set(BUYER_SUBS_KEY, next);
  return next.length;
}

async function removeBuyerSub(endpoint) {
  const subs = await loadBuyerSubs();
  const next = subs.filter((x) => x.endpoint !== String(endpoint || ""));
  if (next.length !== subs.length) await db.set(BUYER_SUBS_KEY, next);
  return next.length;
}

/* Devices that should hear about this order: bound to the order number,
 * or same buyer account, or same checkout email. */
function buyerSubsForOrder(subs, order) {
  const email = normEmail(order.email);
  return subs.filter(
    (x) =>
      (Array.isArray(x.orders) && x.orders.indexOf(order.number) >= 0) ||
      (order.buyerId && x.buyerId === order.buyerId) ||
      (email && x.email === email)
  );
}

async function notifyBuyer(order, payloadObj) {
  try {
    const subs = buyerSubsForOrder(await loadBuyerSubs(), order);
    if (!subs.length) return { sent: 0, pruned: 0 };
    const r = await sendToSubs(subs, payloadObj);
    for (const ep of r.dead) await removeBuyerSub(ep);
    return { sent: r.sent, pruned: r.dead.length };
  } catch (e) {
    console.error("[push] notifyBuyer failed:", e && e.message);
    return { sent: 0, pruned: 0 };
  }
}

function buyerRecordedPayload(order) {
  const cod = order.paymentMethod === "cod";
  return {
    title: "Pesanan Tercatat — " + (order.number || "RAWSTATE"),
    body:
      "Total " + rp(order.total) +
      (cod
        ? ". Bayar tunai ke kurir saat paket diterima."
        : ". Selesaikan pembayaran lalu upload bukti bayarnya ya."),
    url: "/",
    tag: "buyer-" + (order.number || order.id || ""),
  };
}

function buyerPaidPayload(order) {
  return {
    title: "Pembayaran Terverifikasi — " + (order.number || "RAWSTATE"),
    body: "Pembayaranmu sudah kami terima. Pesanan sedang disiapkan.",
    url: "/",
    tag: "buyer-" + (order.number || order.id || ""),
  };
}

function buyerShippedPayload(order) {
  return {
    title: "Pesanan Dikirim — " + (order.number || "RAWSTATE"),
    body:
      "Paketmu sudah jalan via " + (order.courierLabel || order.courier || "kurir") +
      (order.resi ? ". No. resi: " + order.resi : "."),
    url: "/",
    tag: "buyer-" + (order.number || order.id || ""),
  };
}

async function notifyBuyerRecorded(order) {
  return notifyBuyer(order, buyerRecordedPayload(order));
}
async function notifyBuyerPaid(order) {
  return notifyBuyer(order, buyerPaidPayload(order));
}
async function notifyBuyerShipped(order) {
  return notifyBuyer(order, buyerShippedPayload(order));
}

module.exports = {
  getVapid,
  saveSub,
  removeSub,
  sendToAll,
  notifyNewOrder,
  saveBuyerSub,
  removeBuyerSub,
  loadBuyerSubs,
  notifyBuyerRecorded,
  notifyBuyerPaid,
  notifyBuyerShipped,
  _buyerSubsForOrder: buyerSubsForOrder,
  _buyerRecordedPayload: buyerRecordedPayload,
  _buyerPaidPayload: buyerPaidPayload,
  _buyerShippedPayload: buyerShippedPayload,
  // exported for tests
  _encryptPayload: encryptPayload,
  _vapidJwt: vapidJwt,
  _b64url: b64url,
  _b64urlDecode: b64urlDecode,
};
