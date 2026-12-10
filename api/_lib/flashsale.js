"use strict";
/* Flash sale / diskon RAWSTATE — aturan promo yang diatur admin.
 *
 * Satu aturan = satu promo terjadwal:
 *   { id, scope: "all"|"product", productId, percent, salePrice,
 *     startsAt, endsAt, stockLimit, sold, enabled }
 * - scope "all"     : berlaku semua produk.
 * - scope "product" : hanya productId itu.
 * - percent (1-95) ATAU salePrice (harga diskon langsung, Rp). Bila
 *   keduanya terisi, salePrice yang dipakai; persen tampil dihitung
 *   dari harga dasar produk.
 * - startsAt/endsAt: epoch ms. Promo aktif saat startsAt <= now < endsAt,
 *   di luar itu harga otomatis balik normal (tidak ada cron — harga
 *   efektif selalu dihitung ulang server-side saat bootstrap/checkout).
 * - stockLimit: batas unit promo (opsional, null = tanpa batas).
 *   `sold` dihitung server dari pesanan yang benar-benar tercatat dan
 *   dikembalikan bila pesanan dibatalkan sebelum dikirim. Client tidak
 *   bisa mengubah `sold` (normalize mempertahankan nilai server per id).
 *
 * Harga dasar produk (products[].price) TIDAK pernah diubah oleh promo;
 * harga coret yang tampil = harga dasar. Checkout selalu memakai harga
 * efektif dari modul ini — harga kiriman client diabaikan. */

const MAX_RULES = 50;
const MAX_DURATION_MS = 366 * 24 * 60 * 60 * 1000;

function isActiveWindow(rule, now) {
  return rule.enabled !== false && rule.startsAt <= now && now < rule.endsAt;
}

function remaining(rule) {
  if (rule.stockLimit === null || rule.stockLimit === undefined) return null;
  return Math.max(0, rule.stockLimit - (rule.sold || 0));
}

/* Harga promo satu aturan untuk satu produk, atau null bila aturan
 * tidak menghasilkan diskon untuk produk itu. */
function rulePrice(rule, product) {
  const base = Number(product && product.price) || 0;
  if (!(base > 0)) return null;
  let price = null;
  if (rule.salePrice !== null && rule.salePrice !== undefined) {
    price = Math.round(Number(rule.salePrice));
  } else if (rule.percent !== null && rule.percent !== undefined) {
    price = Math.round((base * (100 - Number(rule.percent))) / 100);
  }
  if (!Number.isFinite(price) || price < 1 || price >= base) return null;
  return price;
}

/* Promo efektif untuk produk pada waktu `now`: aturan aktif yang cocok
 * (semua produk / produk ini), stok promo belum habis, harga terendah
 * menang (seri: aturan per-produk menang atas aturan semua-produk).
 * Return null bila tidak ada promo aktif. */
function effectiveFor(product, rules, now) {
  now = now || Date.now();
  let best = null;
  for (const rule of rules || []) {
    if (!rule || !isActiveWindow(rule, now)) continue;
    if (rule.scope === "product" && Number(rule.productId) !== Number(product.id))
      continue;
    const rem = remaining(rule);
    if (rem !== null && rem <= 0) continue;
    const price = rulePrice(rule, product);
    if (price === null) continue;
    const cand = {
      rule: rule,
      price: price,
      basePrice: Number(product.price),
      percent: Math.max(
        1,
        Math.round((1 - price / Number(product.price)) * 100)
      ),
      remaining: rem,
      startsAt: rule.startsAt,
      endsAt: rule.endsAt,
    };
    if (
      !best ||
      cand.price < best.price ||
      (cand.price === best.price &&
        rule.scope === "product" &&
        best.rule.scope !== "product")
    )
      best = cand;
  }
  return best;
}

/* Validasi + normalisasi array aturan dari panel admin. `existing`
 * adalah aturan tersimpan (untuk mempertahankan `sold` per id),
 * `products` katalog server (validasi produk & harga langsung).
 * Throws { httpError } pada input tidak valid. */
function normalizeRules(input, existing, products) {
  if (!Array.isArray(input))
    throw { httpError: [400, "Data flash sale tidak valid."] };
  if (input.length > MAX_RULES)
    throw { httpError: [400, "Flash sale maksimal " + MAX_RULES + " aturan."] };
  const prevById = {};
  (existing || []).forEach((r) => {
    if (r && r.id) prevById[String(r.id)] = r;
  });
  const seen = new Set();
  return input.map((raw, idx) => {
    const r = raw && typeof raw === "object" ? raw : {};
    let id = String(r.id || "").trim().slice(0, 64);
    if (!id || seen.has(id)) id = "fs-" + Date.now() + "-" + idx;
    seen.add(id);
    const scope = r.scope === "product" ? "product" : "all";
    let productId = null;
    let targets = products || [];
    if (scope === "product") {
      productId = Number(r.productId);
      const p = (products || []).find((x) => x.id === productId);
      if (!p)
        throw { httpError: [400, "Produk flash sale tidak ditemukan."] };
      targets = [p];
    }
    const startsAt = Number(r.startsAt);
    const endsAt = Number(r.endsAt);
    if (!Number.isFinite(startsAt) || !Number.isFinite(endsAt) || endsAt <= startsAt)
      throw {
        httpError: [400, "Jam selesai flash sale harus setelah jam mulai."],
      };
    if (endsAt - startsAt > MAX_DURATION_MS)
      throw { httpError: [400, "Durasi flash sale maksimal 1 tahun."] };

    let percent = null;
    let salePrice = null;
    if (r.salePrice !== null && r.salePrice !== undefined && r.salePrice !== "") {
      salePrice = Math.round(Number(r.salePrice));
      if (!Number.isFinite(salePrice) || salePrice < 1)
        throw { httpError: [400, "Harga diskon tidak valid."] };
      const cheapest = Math.min.apply(
        null,
        targets.map((p) => Number(p.price) || Infinity)
      );
      if (salePrice >= cheapest)
        throw {
          httpError: [
            400,
            scope === "all"
              ? "Harga diskon langsung harus di bawah harga produk termurah (" +
                cheapest +
                "). Pakai persen kalau mau diskon semua produk."
              : "Harga diskon harus di bawah harga normal produk.",
          ],
        };
    }
    if (r.percent !== null && r.percent !== undefined && r.percent !== "") {
      percent = Number(r.percent);
      if (!Number.isFinite(percent) || percent < 1 || percent > 95)
        throw { httpError: [400, "Persen diskon harus 1–95%."] };
      percent = Math.round(percent * 100) / 100;
    }
    if (percent === null && salePrice === null)
      throw {
        httpError: [400, "Isi persen diskon atau harga diskon langsung."],
      };

    let stockLimit = null;
    if (r.stockLimit !== null && r.stockLimit !== undefined && r.stockLimit !== "") {
      stockLimit = Math.floor(Number(r.stockLimit));
      if (!Number.isFinite(stockLimit) || stockLimit < 1)
        throw { httpError: [400, "Batas stok promo minimal 1 (atau kosongkan)."] };
    }
    const prev = prevById[id];
    return {
      id: id,
      scope: scope,
      productId: productId,
      percent: percent,
      salePrice: salePrice,
      startsAt: Math.round(startsAt),
      endsAt: Math.round(endsAt),
      stockLimit: stockLimit,
      // sold milik server — kiriman client diabaikan.
      sold: prev ? Math.max(0, Math.floor(Number(prev.sold) || 0)) : 0,
      enabled: r.enabled !== false,
    };
  });
}

/* Kembalikan kuota promo pesanan yang dibatalkan (item ber-flashRuleId).
 * Return true bila ada perubahan yang perlu disimpan. */
function restoreSold(rules, order) {
  let changed = false;
  for (const it of (order && order.items) || []) {
    if (!it.flashRuleId) continue;
    const rule = (rules || []).find((r) => r.id === it.flashRuleId);
    if (!rule) continue;
    const qty = Math.max(0, Math.floor(Number(it.qty) || 0));
    if (qty && rule.sold > 0) {
      rule.sold = Math.max(0, rule.sold - qty);
      changed = true;
    }
  }
  return changed;
}

module.exports = {
  MAX_RULES,
  isActiveWindow,
  remaining,
  rulePrice,
  effectiveFor,
  normalizeRules,
  restoreSold,
};
