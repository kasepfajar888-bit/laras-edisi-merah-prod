"use strict";
/* Collection access on top of the KV db. Collections are single JSON
 * documents: products, orders, buyers, sessions, otp_codes,
 * settings_ship, settings_pay, seq. */
const db = require("./db");
const seed = require("./seed");

const KEYS = {
  products: "products",
  orders: "orders",
  buyers: "buyers",
  ratings: "ratings",
  sessions: "sessions",
  otpCodes: "otp_codes",
  ship: "settings_ship",
  pay: "settings_pay",
  admin: "settings_admin",
  seq: "seq",
  journals: "journals",
  flashSale: "flash_sale",
  otpRequests: "otp_requests",
};

async function loadAll(store) {
  const [products, orders, buyers, ratings, sessions, otpCodes, ship, pay, admin, seq, journals, flashSale, otpRequests] =
    await Promise.all([
      store.get(KEYS.products),
      store.get(KEYS.orders),
      store.get(KEYS.buyers),
      store.get(KEYS.ratings),
      store.get(KEYS.sessions),
      store.get(KEYS.otpCodes),
      store.get(KEYS.ship),
      store.get(KEYS.pay),
      store.get(KEYS.admin),
      store.get(KEYS.seq),
      store.get(KEYS.journals),
      store.get(KEYS.flashSale),
      store.get(KEYS.otpRequests),
    ]);
  return {
    products: products,
    orders: orders || [],
    buyers: buyers || [],
    ratings: ratings || [],
    sessions: sessions || [],
    otpCodes: otpCodes || [],
    shipCfg: ship,
    payCfg: pay,
    adminCfg: admin || null,
    seq: typeof seq === "number" ? seq : 1,
    journals: Array.isArray(journals) ? journals : [],
    flashSale: Array.isArray(flashSale) ? flashSale : [],
    otpRequests: Array.isArray(otpRequests) ? otpRequests : [],
    _productsWasNull: products === null,
    _shipWasNull: ship === null,
    _payWasNull: pay === null,
  };
}

/* Seed catalog + settings on first use (products empty / settings null). */
async function ensureSeeded(store) {
  const state = await loadAll(store);
  let dirty = false;
  if (!state.products || !state.products.length) {
    state.products = seed.seedProducts();
    await store.set(KEYS.products, state.products);
    dirty = true;
  }
  if (!state.shipCfg) {
    state.shipCfg = seed.defaultShipCfg();
    await store.set(KEYS.ship, state.shipCfg);
    dirty = true;
  }
  if (!state.payCfg) {
    state.payCfg = seed.defaultPayCfg();
    await store.set(KEYS.pay, state.payCfg);
    dirty = true;
  }
  /* One-time migration (owner order 2026-12-28): PIN recovery email
   * moves from the old personal Gmail default to the store mailbox. */
  if (state.adminCfg && !state.adminCfg.recoveryEmailMigrated) {
    if (state.adminCfg.email === "kasepfajar888@gmail.com")
      state.adminCfg.email = "halo@rawstatestore.my.id";
    state.adminCfg.recoveryEmailMigrated = true;
    await store.set(KEYS.admin, state.adminCfg);
  }
  if (!state.adminCfg) {
    state.adminCfg = {
      email: String(process.env.ADMIN_EMAIL || "halo@rawstatestore.my.id").toLowerCase(),
      pinHash: null,
    };
    await store.set(KEYS.admin, state.adminCfg);
    dirty = true;
  }
  if (dirty) {
    const fresh = await loadAll(store);
    fresh.products = state.products;
    fresh.shipCfg = state.shipCfg;
    fresh.payCfg = state.payCfg;
    fresh.adminCfg = state.adminCfg;
    return fresh;
  }
  return state;
}

function normPhone(p) {
  var d = String(p || "").replace(/\D/g, "");
  if (d.indexOf("62") === 0) d = "0" + d.slice(2);
  return d;
}

/* Public buyer shape — never includes passHash or lock counters. */
function publicBuyer(b) {
  if (!b) return null;
  return {
    id: b.id,
    name: b.name,
    phone: b.phone,
    email: b.email,
    address: b.address || "",
    city: b.city || "",
    province: b.province || "",
    district: b.district || "",
    postal: b.postal || "",
    createdAt: b.createdAt || null,
  };
}

module.exports = { KEYS, loadAll, ensureSeeded, normPhone, publicBuyer };
