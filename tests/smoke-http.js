"use strict";
/* HTTP smoke test: serves index.html + routes /api/* to the handler on a
 * real node:http server (exercises the writeHead/end fallback in send()
 * and the streamed body parser). Resend calls are intercepted.
 * Run: node tests/smoke-http.js */
process.env.ADMIN_PIN = "smoke-pin";
process.env.RESEND_API_KEY = "re_smoke_fake";
delete process.env.DATABASE_URL;

const assert = require("assert");
const http = require("http");
const fs = require("fs");
const path = require("path");

const realFetch = global.fetch;
const sentEmails = [];
global.fetch = async (url, opts) => {
  if (String(url).includes("api.resend.com")) {
    sentEmails.push({ url, opts });
    return { ok: true, status: 200, json: async () => ({ id: "smoke" }), text: async () => "{}" };
  }
  return realFetch(url, opts);
};

const handler = require("../api/_lib/handler");
const indexHtml = fs.readFileSync(path.join(__dirname, "..", "index.html"), "utf8");

const server = http.createServer((req, res) => {
  if (req.url.startsWith("/api/") || req.url === "/api") {
    handler(req, res);
  } else {
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    res.end(indexHtml);
  }
});

(async () => {
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const base = "http://127.0.0.1:" + server.address().port;
  const j = async (method, p, body, headers) => {
    const res = await realFetch(base + p, {
      method,
      headers: Object.assign({ "Content-Type": "application/json" }, headers || {}),
      body: body ? JSON.stringify(body) : undefined,
    });
    return { code: res.status, body: await res.json().catch(() => null) };
  };
  try {
    const home = await realFetch(base + "/");
    const html = await home.text();
    assert.strictEqual(home.status, 200);
    assert(html.includes("laras_merahprod_token"), "prod frontend must reference prod storage keys");
    assert(!html.includes("laras_merah_products"), "prod frontend must not reference the static demo catalog keys");
    assert(!html.includes("laras_resmi_"), "prod frontend must not reference demo storage keys");
    assert(!html.includes("otpBoxHTML"), "demo OTP box must be gone");
    console.log("  PASS  GET / serves the production frontend");

    const boot = await j("GET", "/api/bootstrap");
    assert.strictEqual(boot.code, 200);
    assert.strictEqual(boot.body.products.length, 9);
    console.log("  PASS  GET /api/bootstrap over HTTP");

    const start = await j("POST", "/api/auth/register/start", {
      name: "Smoke",
      phone: "081234567890",
      email: "smoke@example.com",
      password: "smokepass",
    });
    assert.strictEqual(start.code, 200, JSON.stringify(start.body));
    assert.strictEqual(sentEmails.length, 1);
    const code = /\b(\d{6})\b/.exec(JSON.parse(sentEmails[0].opts.body).text)[1];
    const verify = await j("POST", "/api/auth/register/verify", {
      email: "smoke@example.com",
      code,
    });
    assert.strictEqual(verify.code, 200, JSON.stringify(verify.body));
    console.log("  PASS  register start->verify over HTTP (OTP via mocked Resend)");

    const order = await j(
      "POST",
      "/api/orders/create",
      {
        name: "Smoke",
        phone: "081234567890",
        email: "smoke@example.com",
        province: "Jawa Barat",
        city: "Kota Bandung",
        district: "Coblong",
        address: "Jl. Smoke No. 1",
        postal: "40135",
        paymentMethod: "dana",
        courier: "jnt",
        items: [{ productId: 1, size: "M", color: "Hitam", qty: 1 }],
      },
      { authorization: "Bearer " + verify.body.token }
    );
    assert.strictEqual(order.code, 200, JSON.stringify(order.body));
    assert.strictEqual(order.body.order.subtotal, 189000);
    assert.strictEqual(order.body.order.shippingCost, 9000);
    assert.strictEqual(order.body.order.total, 198000);
    console.log("  PASS  orders/create over HTTP with session token");

    console.log("\nHTTP smoke test passed.");
  } finally {
    server.close();
  }
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
