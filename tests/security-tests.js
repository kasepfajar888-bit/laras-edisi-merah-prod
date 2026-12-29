"use strict";
/* Security regression tests (16-point audit fixes, 2026-12-28).
 * Run: node tests/security-tests.js  (in-memory DB, fetch mocked) */
process.env.ADMIN_PIN = process.env.ADMIN_PIN || "test-pin-xyz";
process.env.RESEND_API_KEY = process.env.RESEND_API_KEY || "test-resend-key";
delete process.env.DATABASE_URL;

const assert = require("assert");
const handler = require("../api/_lib/handler");
const security = require("../api/_lib/security");
global.fetch = async () => ({ ok: true, status: 200, json: async () => ({ id: "mock" }), text: async () => "{}" });

function mockRes() {
  const r = { code: null, body: null, headers: {} };
  r.setHeader = (k, v) => { r.headers[k.toLowerCase()] = v; };
  r.status = (c) => { r.code = c; return r; };
  r.json = (o) => { r.body = o; return r; };
  return r;
}
async function call(method, path, body, headers) {
  const res = mockRes();
  await handler({ method, url: path, headers: headers || {}, body }, res);
  return res;
}
const PNG = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8Xw8AAwMCAO+ip1sAAAAASUVORK5CYII=";
const JPG = "data:image/jpeg;base64,/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////2wBDAf//////////////////////////////////////////////////////////////////////////////////////wAARCAABAAEDASIAAhEBAxEB/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/xAAUAQEAAAAAAAAAAAAAAAAAAAAA/8QAFBEBAAAAAAAAAAAAAAAAAAAAAP/aAAwDAQACEQMRAD8AvwH/2Q==";

(async () => {
  // magic bytes unit
  assert.strictEqual(security.imageKind(PNG), "png");
  assert.strictEqual(security.imageKind(JPG), "jpeg");
  assert.strictEqual(security.imageKind("data:image/png;base64," + Buffer.from("not an image").toString("base64")), null);
  assert.strictEqual(security.imageKind(PNG.replace("image/png", "image/jpeg")), null, "mime mismatch rejected");
  assert.strictEqual(security.imageKind("data:image/svg+xml;base64,PHN2Zz48L3N2Zz4="), null, "svg rejected");
  console.log("PASS magic-bytes proof validation");

  // origin / CSRF
  assert.strictEqual(security.originOk({ headers: { origin: "https://evil.example", host: "rawstate-store.vercel.app" } }), false);
  assert.strictEqual(security.originOk({ headers: { origin: "https://rawstate-store.vercel.app", host: "rawstate-store.vercel.app" } }), true);
  assert.strictEqual(security.originOk({ headers: {} }), true);
  const csrf = await call("POST", "/api/orders/create", {}, { origin: "https://evil.example", host: "rawstate-store.vercel.app" });
  assert.strictEqual(csrf.code, 403);
  console.log("PASS CSRF origin check");

  // input length limits
  const long = await call("POST", "/api/orders/create", {
    name: "x".repeat(101), phone: "0812", province: "Jawa Barat", city: "Bandung",
    district: "Coblong", address: "Jl. X", paymentMethod: "transfer", courier: "jne",
    items: [{ productId: 1, size: "M", color: "Hitam", qty: 1 }],
  });
  assert.strictEqual(long.code, 400);
  assert(/terlalu panjang/.test(long.body.error));
  console.log("PASS input length limits");

  // per-route rate limit: orders/create 10 per 10 min per IP
  let limited = false;
  for (let i = 0; i < 14; i++) {
    const r = await call("POST", "/api/orders/create", {}, { "x-forwarded-for": "203.0.113.99" });
    if (r.code === 429) { limited = true; break; }
  }
  assert(limited, "orders/create rate limit triggers");
  console.log("PASS per-route IP rate limit");

  // security events recorded + visible to admin only
  const noPin = await call("GET", "/api/admin/state", undefined, {});
  assert.strictEqual(noPin.code, 401);
  const st = await call("GET", "/api/admin/state", undefined, { "x-admin-pin": process.env.ADMIN_PIN });
  assert.strictEqual(st.code, 200);
  assert(Array.isArray(st.body.securityEvents), "securityEvents in admin state");
  assert(st.body.securityEvents.some((e) => e.type === "csrf_origin_reject"), "csrf event logged");
  assert.strictEqual(st.body.adminEmail, "halo@rawstatestore.my.id", "recovery email migrated");
  console.log("PASS security event log + recovery email");

  // pentest 2026-12-29 regressions
  assert.strictEqual(
    security.clientIp({ headers: { "x-forwarded-for": "1.2.3.4, 203.0.113.7" } }),
    "203.0.113.7",
    "spoofed first XFF entry ignored, last (platform) entry used"
  );
  assert.strictEqual(
    security.clientIp({ headers: { "x-vercel-forwarded-for": "198.51.100.9", "x-forwarded-for": "1.2.3.4" } }),
    "198.51.100.9",
    "vercel trusted header wins"
  );
  console.log("PASS clientIp anti-spoof");

  const forgotUnknown = await call("POST", "/api/auth/forgot/start", { email: "nobody@example.com" });
  assert.strictEqual(forgotUnknown.code, 200);
  assert.strictEqual(forgotUnknown.body.ok, true);
  const adminForgotUnknown = await call("POST", "/api/admin/forgot/start", { email: "nobody@example.com" });
  assert.strictEqual(adminForgotUnknown.code, 200);
  assert.strictEqual(adminForgotUnknown.body.ok, true);
  console.log("PASS forgot anti-enumeration generic ok");

  const badPhone = await call("POST", "/api/orders/create", {
    name: "X", phone: "-", province: "Jawa Barat", city: "Bandung",
    district: "Coblong", address: "Jl. X", paymentMethod: "transfer", courier: "jne",
    items: [{ productId: 1, size: "M", color: "Hitam", qty: 1 }],
  }, { "x-forwarded-for": "203.0.113.100" });
  assert.strictEqual(badPhone.code, 400);
  assert(/Nomor HP tidak valid/.test(badPhone.body.error));
  const trackEmpty = await call("POST", "/api/orders/track", { number: "RAWSTATE-1", phone: "-" });
  assert.strictEqual(trackEmpty.body.found, false);
  console.log("PASS phone validation + empty-phone track rejected");

  console.log("\nAll security tests passed.");
})().catch((e) => { console.error(e); process.exit(1); });
