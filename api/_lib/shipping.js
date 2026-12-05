"use strict";
/* Shipping quote — server-side port of the frontend's quoteShipping():
 * zone from destination province, weight rounded up to kg, per-courier
 * per-kg rates, free shipping when subtotal >= threshold. */
const ZONES = require("./zones.json");
const ZONE_LABELS = {
  jawa: "Jawa",
  sumatra: "Sumatra",
  kalimantan: "Kalimantan",
  sulawesi: "Sulawesi",
  bali_nt: "Bali & Nusa Tenggara",
  papua_maluku: "Papua & Maluku",
};
const COURIERS = [
  ["jne", "JNE REG"],
  ["jnt", "J&T Express"],
  ["anteraja", "AnterAja"],
  ["sicepat", "SiCepat"],
];
const ZONE_BY_PROVINCE = {};
ZONES.forEach((p) => {
  ZONE_BY_PROVINCE[p.n] = p.z;
});

function zoneForProvince(province) {
  return ZONE_BY_PROVINCE[province] || null;
}

/* items: [{price, weightGrams, qty}] computed from the server catalog. */
function quoteShipping(province, items, shipCfg) {
  const zone = zoneForProvince(province);
  if (!zone) return null;
  const sub = items.reduce((a, x) => a + x.price * x.qty, 0);
  const w = items.reduce((a, x) => a + (x.weightGrams || 500) * x.qty, 0);
  const kg = Math.max(1, Math.ceil(w / 1000));
  const free = shipCfg.freeThreshold > 0 && sub >= shipCfg.freeThreshold;
  const options = COURIERS.map(function (c) {
    const perKg = (shipCfg.rates[c[0]] || {})[zone] || 0;
    return { courier: c[0], label: c[1], perKg: perKg, cost: free ? 0 : perKg * kg };
  });
  return {
    zone: zone,
    zoneLabel: ZONE_LABELS[zone],
    weightGrams: w,
    weightKg: kg,
    subtotal: sub,
    freeShipping: free,
    freeThreshold: shipCfg.freeThreshold,
    options: options,
  };
}

module.exports = { quoteShipping, zoneForProvince, COURIERS, ZONE_LABELS };
