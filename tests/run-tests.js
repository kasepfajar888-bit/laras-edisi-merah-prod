"use strict";
/* Local handler tests — in-memory DB fallback (no DATABASE_URL),
 * Resend HTTP call intercepted via global fetch mock.
 * Run: node tests/run-tests.js   (or npm test) */
process.env.ADMIN_PIN = process.env.ADMIN_PIN || "test-pin-xyz";
process.env.RESEND_API_KEY = process.env.RESEND_API_KEY || "re_test_fake_key";
delete process.env.DATABASE_URL;

const assert = require("assert");
const handler = require("../api/_lib/handler");
const db = require("../api/_lib/db");

/* ---- fetch mock: capture Resend calls, never hit the network ---- */
const sentEmails = [];
global.fetch = async (url, opts) => {
  sentEmails.push({ url, opts });
  return {
    ok: true,
    status: 200,
    json: async () => ({ id: "mock-email-id" }),
    text: async () => "{}",
  };
};

function mockRes() {
  const r = { code: null, body: null, headers: {} };
  r.setHeader = (k, v) => { r.headers[k.toLowerCase()] = v; };
  r.status = (c) => {
    r.code = c;
    return r;
  };
  r.json = (o) => {
    r.body = o;
    return r;
  };
  return r;
}

async function call(method, path, body, headers) {
  const req = {
    method,
    url: path,
    headers: headers || {},
    body: body === undefined ? undefined : body,
  };
  const res = mockRes();
  await handler(req, res);
  return res;
}

/* Session token now travels ONLY in the HttpOnly rs_buyer cookie. */
function cookieToken(res) {
  const sc = res.headers["set-cookie"] || [];
  const line = sc.find((x) => x.indexOf("rs_buyer=") === 0);
  assert(line && /HttpOnly/.test(line), "rs_buyer cookie must be HttpOnly");
  assert(!("token" in (res.body || {})), "token must not be in response body");
  return decodeURIComponent(line.split(";")[0].slice("rs_buyer=".length));
}
function bearer(token) {
  return { authorization: "Bearer " + token };
}
function adminHeaders() {
  return { "x-admin-pin": process.env.ADMIN_PIN };
}
function lastOtpCode() {
  const mail = sentEmails[sentEmails.length - 1];
  assert(mail, "expected an email to have been sent");
  assert.strictEqual(mail.url, "https://api.resend.com/emails");
  assert.strictEqual(
    mail.opts.headers.Authorization,
    "Bearer " + process.env.RESEND_API_KEY
  );
  const payload = JSON.parse(mail.opts.body);
  assert.strictEqual(payload.from, "RAWSTATE <halo@rawstatestore.my.id>");
  assert.strictEqual(payload.subject, "Kode Verifikasi RAWSTATE");
  const m = /\b(\d{6})\b/.exec(payload.text);
  assert(m, "email text must contain a 6-digit code");
  return { code: m[1], payload };
}

let passed = 0;
async function t(name, fn) {
  try {
    await fn();
    passed++;
    console.log("  PASS  " + name);
  } catch (e) {
    console.error("  FAIL  " + name);
    console.error(e);
    process.exitCode = 1;
    throw e;
  }
}

(async () => {
  db._resetMemory();
  console.log("RAWSTATE merah-prod API tests (in-memory DB, mocked Resend)\n");

  let boot;
  await t("bootstrap seeds 9 RAWSTATE products + settings, leaks no buyer data", async () => {
    const res = await call("GET", "/api/bootstrap");
    assert.strictEqual(res.code, 200);
    boot = res.body;
    assert.strictEqual(boot.products.length, 9);
    assert.strictEqual(boot.products[0].name, "Kaos Sigil Cross");
    assert(boot.shipCfg && boot.shipCfg.rates.jne.jawa === 10000);
    assert(boot.payCfg && typeof boot.payCfg.dana === "string");
    assert.strictEqual(boot.buyers, undefined);
    assert.strictEqual(boot.sessions, undefined);
  });

  await t("Edisi seed: per-color photo data URLs + one out-of-stock variant", async () => {
    for (const p of boot.products) {
      assert(String(p.imageKey).startsWith("data:image/"), "main photo data URL: " + p.name);
      for (const c of p.colors) {
        const u = p.colorPhotos[c.name];
        assert(u && String(u).startsWith("data:image/"), "color photo " + p.name + "/" + c.name);
      }
      assert.strictEqual(p.variants.length, p.sizes.length * p.colors.length, "variant matrix " + p.name);
    }
    assert.strictEqual(boot.products.filter((p) => p.featured).length, 8, "8 featured products");
    const emerald = boot.products.find((p) => p.name === "Hoodie Cathedral Cross");
    assert(emerald, "Hoodie Cathedral Cross present");
    assert(
      emerald.variants.filter((v) => v.color === "Abu").every((v) => v.stock === 0),
      "Hoodie/Abu is the out-of-stock variant"
    );
    assert(
      emerald.variants.filter((v) => v.color === "Hitam").every((v) => v.stock > 0),
      "Hoodie/Hitam in stock"
    );
  });

  /* ---------- registration + OTP ---------- */
  const email1 = "pembeli.satu@example.com";
  await t("register/start creates OTP row and emails a 6-digit code", async () => {
    const before = sentEmails.length;
    const res = await call("POST", "/api/auth/register/start", {
      name: "Pembeli Satu",
      phone: "0812-3456-7890",
      email: email1,
      password: "rahasia1",
    });
    assert.strictEqual(res.code, 200, JSON.stringify(res.body));
    assert.strictEqual(sentEmails.length, before + 1);
    const { payload } = lastOtpCode();
    assert.deepStrictEqual(payload.to, [email1]);
    const otps = await db.get("otp_codes");
    assert.strictEqual(otps.length, 1);
    assert.strictEqual(otps[0].type, "register");
    assert.strictEqual(otps[0].attempts, 0);
    assert(!JSON.stringify(otps).includes("rahasia1"), "OTP payload must not hold the raw password");
  });

  await t("register/verify with wrong code fails and counts the attempt", async () => {
    const { code } = lastOtpCode();
    const wrong = code === "000000" ? "111111" : "000000";
    const res = await call("POST", "/api/auth/register/verify", {
      email: email1,
      code: wrong,
    });
    assert.strictEqual(res.code, 400);
    assert(/Kode salah/.test(res.body.error), res.body.error);
    const otps = await db.get("otp_codes");
    assert.strictEqual(otps[0].attempts, 1);
    // No buyer created yet
    const buyers = await db.get("buyers");
    assert.strictEqual((buyers || []).length, 0);
  });

  let token1;
  await t("register/verify with right code creates buyer + hashed session", async () => {
    const { code } = lastOtpCode();
    const res = await call("POST", "/api/auth/register/verify", {
      email: email1,
      code,
    });
    assert.strictEqual(res.code, 200, JSON.stringify(res.body));
    token1 = cookieToken(res);
    assert(token1 && token1.length === 64);
    assert.strictEqual(res.body.buyer.email, email1);
    assert.strictEqual(res.body.buyer.passHash, undefined);
    const buyers = await db.get("buyers");
    assert.strictEqual(buyers.length, 1);
    assert(buyers[0].passHash.includes(":"), "password must be scrypt salt:hash");
    assert(!buyers[0].passHash.includes("rahasia1"));
    const sessions = await db.get("sessions");
    assert.strictEqual(sessions.length, 1);
    assert(!JSON.stringify(sessions).includes(token1), "raw token must never be stored");
    const otps = await db.get("otp_codes");
    assert.strictEqual(otps.length, 0, "OTP must be consumed");
  });

  await t("duplicate email registration gets generic ok (anti-enumeration)", async () => {
    const res = await call("POST", "/api/auth/register/start", {
      name: "Dupe",
      phone: "081200000000",
      email: email1,
      password: "rahasia1",
    });
    assert.strictEqual(res.code, 200);
    assert.strictEqual(res.body.ok, true);
  });

  /* ---------- login lockout ---------- */
  await t("login locks the account after 5 failures (15-min lock)", async () => {
    for (let i = 0; i < 5; i++) {
      const res = await call("POST", "/api/auth/login", {
        email: email1,
        password: "salah-terus",
      });
      assert.strictEqual(res.code, 401, "attempt " + (i + 1));
    }
    const locked = await call("POST", "/api/auth/login", {
      email: email1,
      password: "rahasia1", // correct password, but locked
    });
    assert.strictEqual(locked.code, 423, JSON.stringify(locked.body));
    const buyers = await db.get("buyers");
    assert(buyers[0].lockedUntil > Date.now(), "lockedUntil must be in the future");
    assert(buyers[0].lockedUntil <= Date.now() + 15 * 60 * 1000 + 5000);
  });

  /* ---------- second buyer for order flows ---------- */
  const email2 = "pembeli.dua@example.com";
  let token2, buyer2Id;
  await t("second buyer registers and logs in cleanly", async () => {
    await call("POST", "/api/auth/register/start", {
      name: "Pembeli Dua",
      phone: "0857-1111-2222",
      email: email2,
      password: "rahasia2",
    });
    const { code } = lastOtpCode();
    const v = await call("POST", "/api/auth/register/verify", { email: email2, code });
    assert.strictEqual(v.code, 200);
    buyer2Id = v.body.buyer.id;
    const l = await call("POST", "/api/auth/login", {
      email: email2,
      password: "rahasia2",
    });
    assert.strictEqual(l.code, 200);
    token2 = cookieToken(l);
    const me = await call("GET", "/api/auth/me", undefined, bearer(token2));
    assert.strictEqual(me.code, 200);
    assert.strictEqual(me.body.buyer.id, buyer2Id);
  });

  /* ---------- orders/create: totals, ongkir, stock ---------- */
  let order1;
  await t("orders/create recomputes totals + ongkir (Jawa Barat) and decrements variant stock", async () => {
    const before = boot.products[0].variants.find(
      (v) => v.size === "M" && v.color === "Hitam"
    ).stock;
    assert.strictEqual(before, 9, "seed: M/Hitam stock of product 1 (Edisi base 9)");
    const res = await call(
      "POST",
      "/api/orders/create",
      {
        name: "Pembeli Dua",
        phone: "0857-1111-2222",
        email: email2,
        province: "Jawa Barat",
        city: "Kota Bandung",
        district: "Coblong",
        address: "Jl. Dago No. 1",
        postal: "40135",
        paymentMethod: "transfer",
        courier: "jne",
        items: [{ productId: 1, size: "M", color: "Hitam", qty: 1, price: 1 /* bogus client price, must be ignored */ }],
      },
      bearer(token2)
    );
    assert.strictEqual(res.code, 200, JSON.stringify(res.body));
    order1 = res.body.order;
    assert.strictEqual(order1.subtotal, 189000, "server catalog price, not client price");
    assert.strictEqual(order1.shippingCost, 10000, "JNE Jawa 10.000/kg, 500g -> 1kg");
    assert.strictEqual(order1.total, 199000);
    assert.strictEqual(order1.freeShipping, false);
    assert.strictEqual(order1.buyerId, buyer2Id);
    assert.strictEqual(order1.paymentStatus, "belum_bayar");
    const after = res.body.products[0].variants.find(
      (v) => v.size === "M" && v.color === "Hitam"
    ).stock;
    assert.strictEqual(after, 8, "variant stock decremented");
  });

  await t("orders/create grants free shipping at/above the threshold", async () => {
    const res = await call("POST", "/api/orders/create", {
      name: "Tamu",
      phone: "089900001111",
      email: "",
      province: "Jawa Barat",
      city: "Kota Bandung",
      district: "Coblong",
      address: "Jl. Tamu No. 2",
      postal: "40135",
      paymentMethod: "transfer",
      courier: "jnt",
      items: [{ productId: 1, size: "S", color: "Hitam", qty: 2 }],
    });
    assert.strictEqual(res.code, 200, JSON.stringify(res.body));
    assert.strictEqual(res.body.order.subtotal, 378000);
    assert.strictEqual(res.body.order.freeShipping, true);
    assert.strictEqual(res.body.order.shippingCost, 0);
    assert.strictEqual(res.body.order.total, 378000);
    assert.strictEqual(res.body.order.paymentStatus, "belum_bayar");
    assert.strictEqual(res.body.order.buyerId, null, "guest order");
    var guestOrder = res.body.order;
    // guest order must NOT be claimed by unverified account phone (pentest 2026-12-29)
    const reg = await call("POST", "/api/auth/register/start", {
      name: "Tamu Jadi Akun",
      phone: "0899-0000-1111",
      email: "tamu@example.com",
      password: "rahasia3",
    });
    assert.strictEqual(reg.code, 200);
    const { code } = lastOtpCode();
    const v = await call("POST", "/api/auth/register/verify", {
      email: "tamu@example.com",
      code,
    });
    assert.strictEqual(v.code, 200);
    const mine = await call("GET", "/api/orders/mine", undefined, bearer(cookieToken(v)));
    assert.strictEqual(mine.code, 200);
    assert(
      !mine.body.orders.some((o) => o.id === guestOrder.id),
      "guest order must not be claimed/revealed by phone match"
    );
  });

  await t("orders/create rejects qty above variant stock", async () => {
    const res = await call("POST", "/api/orders/create", {
      name: "X",
      phone: "081200001111",
      email: "",
      province: "Jawa Barat",
      city: "Kota Bandung",
      district: "Coblong",
      address: "Jl. X",
      postal: "",
      paymentMethod: "dana",
      courier: "jne",
      items: [{ productId: 1, size: "M", color: "Hitam", qty: 99 }],
    });
    assert.strictEqual(res.code, 400);
    assert(/Stok/.test(res.body.error));
  });

  await t("orders/create rejects the out-of-stock variant (Hoodie/Abu)", async () => {
    const res = await call("POST", "/api/orders/create", {
      name: "X",
      phone: "081200001111",
      email: "",
      province: "Jawa Barat",
      city: "Kota Bandung",
      district: "Coblong",
      address: "Jl. X",
      postal: "",
      paymentMethod: "dana",
      courier: "jne",
      items: [{ productId: 2, size: "M", color: "Abu", qty: 1 }],
    });
    assert.strictEqual(res.code, 400);
    assert(/Stok/.test(res.body.error), res.body.error);
  });

  await t("orders/mine returns the buyer's own orders only", async () => {
    const res = await call("GET", "/api/orders/mine", undefined, bearer(token2));
    assert.strictEqual(res.code, 200);
    assert.strictEqual(res.body.orders.length, 1);
    assert.strictEqual(res.body.orders[0].id, order1.id);
  });

  /* ---------- track: no leak on phone mismatch ---------- */
  await t("orders/track with wrong phone returns found:false and no data", async () => {
    const res = await call("POST", "/api/orders/track", {
      number: order1.number,
      phone: "080000000000",
    });
    assert.strictEqual(res.code, 200);
    assert.strictEqual(res.body.found, false);
    assert.strictEqual(res.body.order, undefined);
  });

  await t("orders/track with the checkout phone finds the order", async () => {
    const res = await call("POST", "/api/orders/track", {
      number: order1.number.toLowerCase(),
      phone: "+62 857-1111-2222",
    });
    assert.strictEqual(res.code, 200);
    assert.strictEqual(res.body.found, true);
    assert.strictEqual(res.body.order.id, order1.id);
  });

  await t("orders/create rejects COD (dihapus, pembayaran manual saja)", async () => {
    const res = await call("POST", "/api/orders/create", {
      name: "Uji COD", phone: "081200009999", email: "", province: "Jawa Barat",
      city: "Kota Bandung", district: "Coblong", address: "Jl. COD No. 1", postal: "40135",
      paymentMethod: "cod", courier: "jne",
      items: [{ productId: 1, size: "M", color: "Hitam", qty: 1 }],
    });
    assert.strictEqual(res.code, 400, JSON.stringify(res.body));
  });

  /* ---------- payment deadline: auto-cancel sweep ---------- */
  await t("payment deadline: unpaid auto-cancels + stock restored once; legacy-COD/verifikasi/lunas/young exempt; deadline configurable", async () => {
    const bootDl = await call("GET", "/api/bootstrap");
    assert.strictEqual(bootDl.body.payCfg.deadlineHours, 24, "seed default deadline = 24 jam");

    const addr = {
      province: "Jawa Barat",
      city: "Kota Bandung",
      district: "Coblong",
      address: "Jl. Deadline No. 1",
      postal: "40135",
      email: "",
    };
    const proofImg =
      "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8Xw8AAwMCAO+ip1sAAAAASUVORK5CYII=";
    async function mkOrder(method, productId, size, color, phone) {
      const r = await call(
        "POST",
        "/api/orders/create",
        Object.assign({}, addr, {
          name: "Uji Deadline",
          phone: phone,
          paymentMethod: method,
          courier: "jne",
          items: [{ productId: productId, size: size, color: color, qty: 1 }],
        })
      );
      assert.strictEqual(r.code, 200, JSON.stringify(r.body));
      return r.body.order;
    }
    async function stockOf(productId, size, color) {
      const prods = await db.get("products");
      const p = prods.find((x) => x.id === productId);
      return p.variants.find((v) => v.size === size && v.color === color).stock;
    }
    async function getOrder(id) {
      const orders = await db.get("orders");
      return orders.find((o) => o.id === id);
    }
    async function ageOrders(ids, msAgo) {
      const orders = await db.get("orders");
      orders.forEach((o) => {
        if (ids.indexOf(o.id) >= 0) o.createdAt = Date.now() - msAgo;
      });
      await db.set("orders", orders);
    }

    const baseA = await stockOf(2, "S", "Hitam");
    const baseB = await stockOf(3, "S", "Abu Washed");
    const baseC = await stockOf(4, "S", "Charcoal");
    const baseD = await stockOf(5, "S", "Hitam");
    const baseE = await stockOf(2, "M", "Hitam");

    const oA = await mkOrder("transfer", 2, "S", "Hitam", "081200007001"); // akan kedaluwarsa
    const oB = await mkOrder("transfer", 3, "S", "Abu Washed", "081200007002");
    // Simulasikan order COD lama (sebelum COD dihapus): tetap bebas sweep.
    { const os = await db.get("orders"); const ob = os.find((x) => x.id === oB.id);
      ob.paymentMethod = "cod"; ob.paymentStatus = "bayar_di_tempat"; await db.set("orders", os); }
    const oC = await mkOrder("dana", 4, "S", "Charcoal", "081200007003"); // -> menunggu_verifikasi
    const oD = await mkOrder("transfer", 5, "S", "Hitam", "081200007004"); // -> dibayar (lunas)
    const oE = await mkOrder("transfer", 2, "M", "Hitam", "081200007005"); // tetap muda dulu

    assert.strictEqual(await stockOf(2, "S", "Hitam"), baseA - 1, "create mengurangi stok");

    const pc = await call("POST", "/api/orders/proof", {
      orderId: oC.id,
      phone: "081200007003",
      proof: proofImg,
    });
    assert.strictEqual(pc.code, 200, JSON.stringify(pc.body));
    assert.strictEqual(pc.body.order.paymentStatus, "menunggu_verifikasi");
    assert(pc.body.order.proofCheck, "proofCheck harus terisi");
    assert(["rendah","sedang","tinggi"].indexOf(pc.body.order.proofCheck.level) >= 0);
    assert(pc.body.order.proofCheck.hash, "hash bukti harus ada");
    const pd = await call("POST", "/api/orders/proof", {
      orderId: oD.id,
      phone: "081200007004",
      proof: proofImg,
    });
    assert.strictEqual(pd.code, 200, JSON.stringify(pd.body));
    assert.strictEqual(pd.body.order.proofCheck.level, "tinggi", "bukti sama persis antar-pesanan = risiko tinggi");
    assert(pd.body.order.proofCheck.duplicateOf, "duplicateOf harus menunjuk pesanan asal");
    const vd = await call(
      "POST",
      "/api/admin/verify-payment",
      { orderId: oD.id, ok: true },
      adminHeaders()
    );
    assert.strictEqual(vd.code, 200, JSON.stringify(vd.body));
    assert.strictEqual(vd.body.order.paymentStatus, "dibayar");

    // A–D dibuat 25 jam yang lalu (lewat deadline 24 jam); E tetap baru.
    await ageOrders([oA.id, oB.id, oC.id, oD.id], 25 * 3600 * 1000);

    // (a) sweep jalan saat pesanan dibaca (track) -> A batal + stok pulih
    const tr = await call("POST", "/api/orders/track", {
      number: oA.number,
      phone: "081200007001",
    });
    assert.strictEqual(tr.code, 200);
    assert.strictEqual(tr.body.found, true);
    assert.strictEqual(tr.body.order.status, "batal", "belum bayar non-COD lewat deadline harus batal");
    assert.strictEqual(tr.body.order.cancelReason, "melewati batas waktu pembayaran");
    assert(tr.body.order.cancelledAt > 0, "cancelledAt harus terisi");
    assert.strictEqual(await stockOf(2, "S", "Hitam"), baseA, "stok pulih setelah auto-cancel");

    // Idempotent: baca lagi — stok tidak boleh pulih dua kali
    const tr2 = await call("POST", "/api/orders/track", {
      number: oA.number,
      phone: "081200007001",
    });
    assert.strictEqual(tr2.body.order.status, "batal");
    assert.strictEqual(await stockOf(2, "S", "Hitam"), baseA, "stok tidak boleh pulih dua kali");

    // (b) COD dengan umur sama: tidak batal, stok tetap ter-reservasi
    const bNow = await getOrder(oB.id);
    assert.strictEqual(bNow.status, "baru", "COD tidak boleh auto-cancel");
    assert.strictEqual(bNow.paymentStatus, "bayar_di_tempat");
    assert.strictEqual(await stockOf(3, "S", "Abu Washed"), baseB - 1);

    // (c) menunggu_verifikasi menunggu admin: tidak batal
    const cNow = await getOrder(oC.id);
    assert.strictEqual(cNow.status, "baru", "menunggu_verifikasi tidak boleh auto-cancel");
    assert.strictEqual(cNow.paymentStatus, "menunggu_verifikasi");
    assert.strictEqual(await stockOf(4, "S", "Charcoal"), baseC - 1);

    // (d) sudah dibayar (lunas): tidak batal
    const dNow = await getOrder(oD.id);
    assert.strictEqual(dNow.status, "baru", "pesanan lunas tidak boleh auto-cancel");
    assert.strictEqual(dNow.paymentStatus, "dibayar");
    assert.strictEqual(await stockOf(5, "S", "Hitam"), baseD - 1);

    // (e) belum bayar tapi belum lewat deadline: utuh
    const eNow = await getOrder(oE.id);
    assert.strictEqual(eNow.status, "baru", "pesanan muda tidak boleh disentuh sweep");
    assert.strictEqual(eNow.paymentStatus, "belum_bayar");

    // (f) deadline bisa diatur: kecilkan ke 1 jam -> E (umur 2 jam) ikut batal
    const st = await call("GET", "/api/admin/state", undefined, adminHeaders());
    assert.strictEqual(st.code, 200);
    const save = await call(
      "POST",
      "/api/admin/save-settings",
      { payCfg: Object.assign({}, st.body.payCfg, { deadlineHours: 1 }) },
      adminHeaders()
    );
    assert.strictEqual(save.code, 200, JSON.stringify(save.body));
    assert.strictEqual(save.body.payCfg.deadlineHours, 1, "deadlineHours tersimpan");
    await ageOrders([oE.id], 2 * 3600 * 1000);
    const trE = await call("POST", "/api/orders/track", {
      number: oE.number,
      phone: "081200007005",
    });
    assert.strictEqual(trE.body.order.status, "batal", "umur 2 jam > deadline 1 jam harus batal");
    assert.strictEqual(await stockOf(2, "M", "Hitam"), baseE, "stok E pulih");

    // Nilai di luar rentang di-clamp server ke 1–168; kembalikan default 24
    const clamp = await call(
      "POST",
      "/api/admin/save-settings",
      { payCfg: Object.assign({}, st.body.payCfg, { deadlineHours: 9999 }) },
      adminHeaders()
    );
    assert.strictEqual(clamp.body.payCfg.deadlineHours, 168, "deadlineHours di-clamp ke maks 168");
    const back = await call(
      "POST",
      "/api/admin/save-settings",
      { payCfg: Object.assign({}, st.body.payCfg, { deadlineHours: 24 }) },
      adminHeaders()
    );
    assert.strictEqual(back.body.payCfg.deadlineHours, 24);
  });

  /* ---------- admin: PIN gate + resi enforcement ---------- */
  await t("admin endpoints reject a wrong PIN", async () => {
    const res = await call("GET", "/api/admin/state", undefined, {
      "x-admin-pin": "bukan-pin",
    });
    assert.strictEqual(res.code, 401);
  });

  await t("admin order-status to Dikirim without resi is rejected; with resi succeeds", async () => {
    const noResi = await call(
      "POST",
      "/api/admin/order-status",
      { orderId: order1.id, status: "dikirim" },
      adminHeaders()
    );
    assert.strictEqual(noResi.code, 400, JSON.stringify(noResi.body));
    assert(/resi/i.test(noResi.body.error));

    const withResi = await call(
      "POST",
      "/api/admin/order-status",
      { orderId: order1.id, status: "dikirim", resi: "JNE123456789" },
      adminHeaders()
    );
    assert.strictEqual(withResi.code, 200, JSON.stringify(withResi.body));
    assert.strictEqual(withResi.body.order.status, "dikirim");
    assert.strictEqual(withResi.body.order.resi, "JNE123456789");

    const state = await call("GET", "/api/admin/state", undefined, adminHeaders());
    assert.strictEqual(state.code, 200);
    assert.strictEqual(state.body.buyers, undefined);
  });

  /* ---------- proof + rating ---------- */
  await t("orders/proof uploads and flips status to menunggu_verifikasi", async () => {
    const proof =
      "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8Xw8AAwMCAO+ip1sAAAAASUVORK5CYII=";
    const res = await call(
      "POST",
      "/api/orders/proof",
      { orderId: order1.id, proof },
      bearer(token2)
    );
    assert.strictEqual(res.code, 200, JSON.stringify(res.body));
    assert.strictEqual(res.body.order.paymentStatus, "menunggu_verifikasi");
    const bad = await call("POST", "/api/orders/proof", {
      orderId: order1.id,
      phone: "080000000000",
      proof,
    });
    assert.strictEqual(bad.code, 403, "stranger phone must not upload proof");
  });

  await t("orders/rate works once per product after Selesai", async () => {
    const done = await call(
      "POST",
      "/api/admin/order-status",
      { orderId: order1.id, status: "selesai" },
      adminHeaders()
    );
    assert.strictEqual(done.code, 200);
    const proofLate = await call(
      "POST",
      "/api/orders/proof",
      { orderId: order1.id, proof: "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8Xw8AAwMCAO+ip1sAAAAASUVORK5CYII=" },
      bearer(token2)
    );
    assert.strictEqual(proofLate.code, 400, "proof must not overwrite selesai order");
    const r1 = await call(
      "POST",
      "/api/orders/rate",
      { orderId: order1.id, productId: 1, stars: 5, comment: "Bagus!" },
      bearer(token2)
    );
    assert.strictEqual(r1.code, 200, JSON.stringify(r1.body));
    assert.strictEqual(r1.body.ratings.length, 1);
    const r2 = await call(
      "POST",
      "/api/orders/rate",
      { orderId: order1.id, productId: 1, stars: 1, comment: "dobel" },
      bearer(token2)
    );
    assert.strictEqual(r2.code, 400, "second rating for same product/order must fail");
  });

  /* ---------- forgot password: sessions invalidated ---------- */
  await t("forgot/verify resets the password and kills prior sessions", async () => {
    const start = await call("POST", "/api/auth/forgot/start", { email: email2 });
    assert.strictEqual(start.code, 200, JSON.stringify(start.body));
    const { code } = lastOtpCode();
    const v = await call("POST", "/api/auth/forgot/verify", {
      email: email2,
      code,
      newPassword: "rahasia-baru",
    });
    assert.strictEqual(v.code, 200, JSON.stringify(v.body));
    const meOld = await call("GET", "/api/auth/me", undefined, bearer(token2));
    assert.strictEqual(meOld.code, 401, "old session must be dead after reset");
    const login = await call("POST", "/api/auth/login", {
      email: email2,
      password: "rahasia-baru",
    });
    assert.strictEqual(login.code, 200);
  });


  /* ---------- admin journals: save, slug, bootstrap, delete ---------- */
  await t("admin journals: save-journals validates, slugifies, bootstrap exposes", async () => {
    const bad = await call("POST", "/api/admin/save-journals",
      { journals: [{ title: "", body: "isi" }] }, adminHeaders());
    assert.strictEqual(bad.code, 400, "empty title rejected");
    const badImg = await call("POST", "/api/admin/save-journals",
      { journals: [{ title: "Tes", body: "isi", image: "javascript:alert(1)" }] }, adminHeaders());
    assert.strictEqual(badImg.code, 400, "non-image rejected");

    const save = await call("POST", "/api/admin/save-journals", { journals: [
      { title: "Jurnal Tes Pertama!", summary: "Ringkasan tes", body: "Paragraf satu.\n\nParagraf dua.",
        image: "data:image/png;base64,iVBORw0KGgo=" },
      { title: "Styling Kaos Grafis", summary: "", body: "Slug bentrok statis." },
    ] }, adminHeaders());
    assert.strictEqual(save.code, 200, JSON.stringify(save.body));
    assert.strictEqual(save.body.journals.length, 2);
    assert.strictEqual(save.body.journals[0].slug, "jurnal-tes-pertama");
    assert.strictEqual(save.body.journals[1].slug, "styling-kaos-grafis-2", "static slug not shadowed");
    assert(save.body.journals[0].createdAt > 0);

    const bootJ = await call("GET", "/api/bootstrap");
    assert.strictEqual(bootJ.body.journals.length, 2, "bootstrap exposes journals");
    const stJ = await call("GET", "/api/admin/state", undefined, adminHeaders());
    assert.strictEqual(stJ.body.journals.length, 2, "admin state exposes journals");

    const wipe = await call("POST", "/api/admin/save-journals", { journals: [] }, adminHeaders());
    assert.strictEqual(wipe.code, 200);
    const boot2 = await call("GET", "/api/bootstrap");
    assert.strictEqual(boot2.body.journals.length, 0, "journals deleted");
  });

  /* ---------- admin security: change PIN + recovery email ---------- */
  /* ---------- flash sale / diskon ---------- */
  await t("flash sale: persen per-produk, kuota promo split, jadwal, harga langsung, cancel balikin kuota", async () => {
    const bootF = await call("GET", "/api/bootstrap");
    assert.strictEqual(bootF.code, 200);
    assert.deepStrictEqual(bootF.body.flashSale, [], "bootstrap exposes flashSale (empty default)");
    const prod = bootF.body.products.find((p) =>
      p.variants.some((v) => v.stock >= 3)
    );
    assert(prod, "product with stock>=3 for flash test");
    const variant = prod.variants.find((v) => v.stock >= 3);
    const base = prod.price;
    const half = Math.round(base * 0.5);
    const now = Date.now();
    const mkOrder = (qty) =>
      call("POST", "/api/orders/create", {
        name: "Tes Flash",
        phone: "081200009999",
        email: "",
        province: "Jawa Barat",
        city: "Kota Bandung",
        district: "Coblong",
        address: "Jl. Flash No. 1",
        postal: "40135",
        paymentMethod: "transfer",
        courier: "jne",
        items: [{ productId: prod.id, size: variant.size, color: variant.color, qty, price: 1 }],
      });

    // Wrong PIN cannot save rules.
    const badPin = await call("POST", "/api/admin/save-flash-sale",
      { flashSale: [] }, { "x-admin-pin": "bukan-pin" });
    assert.strictEqual(badPin.code, 401);
    // Validation: ends<=starts, percent out of range, direct price >= base.
    for (const rules of [
      [{ id: "x1", scope: "all", percent: 10, startsAt: now, endsAt: now }],
      [{ id: "x2", scope: "all", percent: 99, startsAt: now, endsAt: now + 3600000 }],
      [{ id: "x3", scope: "product", productId: prod.id, salePrice: base, startsAt: now, endsAt: now + 3600000 }],
      [{ id: "x4", scope: "product", productId: 99999, percent: 10, startsAt: now, endsAt: now + 3600000 }],
    ]) {
      const r = await call("POST", "/api/admin/save-flash-sale", { flashSale: rules }, adminHeaders());
      assert.strictEqual(r.code, 400, JSON.stringify(r.body));
    }

    // Active 50% rule for one product, promo quota 1 unit.
    const save1 = await call("POST", "/api/admin/save-flash-sale", {
      flashSale: [{
        id: "fs-test-1", scope: "product", productId: prod.id, percent: 50,
        salePrice: null, startsAt: now - 60000, endsAt: now + 3600000,
        stockLimit: 1, sold: 999 /* client lie: server must ignore */, enabled: true,
      }],
    }, adminHeaders());
    assert.strictEqual(save1.code, 200, JSON.stringify(save1.body));
    assert.strictEqual(save1.body.flashSale[0].sold, 0, "sold is server-owned");

    // Base price in catalog untouched; bootstrap carries the rule.
    const boot2 = await call("GET", "/api/bootstrap");
    assert.strictEqual(boot2.body.products.find((p) => p.id === prod.id).price, base);
    assert.strictEqual(boot2.body.flashSale.length, 1);

    // Qty 2 with quota 1: split 1 promo + 1 normal, client price ignored.
    const o1 = await mkOrder(2);
    assert.strictEqual(o1.code, 200, JSON.stringify(o1.body));
    assert.strictEqual(o1.body.order.subtotal, half + base);
    const promoItem = o1.body.order.items.find((i) => i.flashSale);
    const normalItem = o1.body.order.items.find((i) => !i.flashSale);
    assert(promoItem && promoItem.qty === 1 && promoItem.price === half);
    assert.strictEqual(promoItem.originalPrice, base);
    assert.strictEqual(promoItem.discountPercent, 50);
    assert(normalItem && normalItem.qty === 1 && normalItem.price === base);
    assert.strictEqual(o1.body.flashSale[0].sold, 1);

    // Quota exhausted: next order pays normal price.
    const o2 = await mkOrder(1);
    assert.strictEqual(o2.code, 200, JSON.stringify(o2.body));
    assert.strictEqual(o2.body.order.subtotal, base);
    assert(!o2.body.order.items.some((i) => i.flashSale));

    // Cancelling the promo order returns the quota.
    const cancel = await call("POST", "/api/admin/order-status",
      { orderId: o1.body.order.id, status: "batal" }, adminHeaders());
    assert.strictEqual(cancel.code, 200, JSON.stringify(cancel.body));
    const stAfter = await call("GET", "/api/admin/state", undefined, adminHeaders());
    assert.strictEqual(stAfter.body.flashSale[0].sold, 0, "cancel restores promo quota");

    // Scheduled (future) rule: not yet effective.
    const saveFuture = await call("POST", "/api/admin/save-flash-sale", {
      flashSale: [{
        id: "fs-test-2", scope: "all", productId: null, percent: 50,
        startsAt: now + 3600000, endsAt: now + 7200000, stockLimit: null, enabled: true,
      }],
    }, adminHeaders());
    assert.strictEqual(saveFuture.code, 200, JSON.stringify(saveFuture.body));
    const o3 = await mkOrder(1);
    assert.strictEqual(o3.body.order.subtotal, base, "future flash sale must not discount yet");

    // Expired rule: price back to normal automatically.
    const saveExpired = await call("POST", "/api/admin/save-flash-sale", {
      flashSale: [{
        id: "fs-test-3", scope: "all", productId: null, percent: 50,
        startsAt: now - 7200000, endsAt: now - 3600000, stockLimit: null, enabled: true,
      }],
    }, adminHeaders());
    assert.strictEqual(saveExpired.code, 200);
    const o4 = await mkOrder(1);
    assert.strictEqual(o4.body.order.subtotal, base, "expired flash sale must not discount");

    // Direct sale price for one product.
    const direct = base - 10000;
    const saveDirect = await call("POST", "/api/admin/save-flash-sale", {
      flashSale: [{
        id: "fs-test-4", scope: "product", productId: prod.id, percent: null,
        salePrice: direct, startsAt: now - 60000, endsAt: now + 3600000,
        stockLimit: null, enabled: true,
      }],
    }, adminHeaders());
    assert.strictEqual(saveDirect.code, 200, JSON.stringify(saveDirect.body));
    const o5 = await mkOrder(1);
    assert.strictEqual(o5.body.order.subtotal, direct, "direct sale price applied server-side");

    // Cleanup so later tests see a normal catalog.
    const clear = await call("POST", "/api/admin/save-flash-sale", { flashSale: [] }, adminHeaders());
    assert.strictEqual(clear.code, 200);
    assert.deepStrictEqual(clear.body.flashSale, []);
  });

  await t("admin change-pin: env PIN works until a custom PIN is set", async () => {
    const st = await call("GET", "/api/admin/state", undefined, adminHeaders());
    assert.strictEqual(st.code, 200, JSON.stringify(st.body));
    assert.strictEqual(st.body.adminEmail, "halo@rawstatestore.my.id");
    assert.strictEqual(st.body.pinCustom, false);

    const short = await call("POST", "/api/admin/change-pin",
      { currentPin: process.env.ADMIN_PIN, newPin: "123" }, adminHeaders());
    assert.strictEqual(short.code, 400);

    const wrongCur = await call("POST", "/api/admin/change-pin",
      { currentPin: "bukan-pin", newPin: "pin-baru-123" }, adminHeaders());
    assert.strictEqual(wrongCur.code, 400);
    assert(/PIN saat ini salah/.test(wrongCur.body.error), wrongCur.body.error);

    const ok = await call("POST", "/api/admin/change-pin",
      { currentPin: process.env.ADMIN_PIN, newPin: "pin-baru-123", email: "pemilik@laras.id" },
      adminHeaders());
    assert.strictEqual(ok.code, 200, JSON.stringify(ok.body));
    assert.strictEqual(ok.body.adminEmail, "pemilik@laras.id");
    assert.strictEqual(ok.body.pinCustom, true);

    const oldPin = await call("GET", "/api/admin/state", undefined, adminHeaders());
    assert.strictEqual(oldPin.code, 401, "env PIN must stop working after change");
    const newPin = await call("GET", "/api/admin/state", undefined, { "x-admin-pin": "pin-baru-123" });
    assert.strictEqual(newPin.code, 200, "custom PIN must work");
  });

  /* ---------- admin forgot PIN: OTP to owner email ---------- */
  await t("admin forgot: OTP resets the admin PIN", async () => {
    const wrongMail = await call("POST", "/api/admin/forgot/start", { email: "orang@lain.id" });
    assert.strictEqual(wrongMail.code, 200, "generic ok, owner email never confirmed");

    const start = await call("POST", "/api/admin/forgot/start", { email: "pemilik@laras.id" });
    assert.strictEqual(start.code, 200, JSON.stringify(start.body));
    const { code } = lastOtpCode();

    const bad = await call("POST", "/api/admin/forgot/verify",
      { email: "pemilik@laras.id", code: "000000", newPin: "pin-final-456" });
    assert.strictEqual(bad.code, 400);
    assert(/Kode salah/.test(bad.body.error), bad.body.error);

    const v = await call("POST", "/api/admin/forgot/verify",
      { email: "pemilik@laras.id", code, newPin: "pin-final-456" });
    assert.strictEqual(v.code, 200, JSON.stringify(v.body));

    const prev = await call("GET", "/api/admin/state", undefined, { "x-admin-pin": "pin-baru-123" });
    assert.strictEqual(prev.code, 401, "previous PIN must be dead after reset");
    const now = await call("GET", "/api/admin/state", undefined, { "x-admin-pin": "pin-final-456" });
    assert.strictEqual(now.code, 200, "reset PIN must work");
  });

  /* ---------- buyer web push: subscribe bound to own order only ---------- */
  await t("push/buyer-subscribe validates order ownership; buyer KV separate from admin", async () => {
    const crypto = require("crypto");
    const ecdh = crypto.createECDH("prime256v1");
    ecdh.generateKeys();
    const b64u = (b) =>
      Buffer.from(b).toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
    const sub = {
      endpoint: "https://127.0.0.1:9/buyer-push-test",
      keys: {
        p256dh: b64u(ecdh.getPublicKey(null, "uncompressed")),
        auth: b64u(crypto.randomBytes(16)),
      },
    };
    // order1 belongs to email2 — a stranger email must be rejected.
    const wrong = await call("POST", "/api/push/buyer-subscribe", {
      subscription: sub,
      orderNumber: order1.number,
      email: "orang.lain@example.com",
      phone: "080000000000",
    });
    assert.strictEqual(wrong.code, 403, JSON.stringify(wrong.body));
    const missing = await call("POST", "/api/push/buyer-subscribe", {
      subscription: sub,
      orderNumber: "RAWSTATE-99999",
      email: email2,
    });
    assert.strictEqual(missing.code, 404);
    // Correct checkout email passes (case-insensitive).
    const ok = await call("POST", "/api/push/buyer-subscribe", {
      subscription: sub,
      orderNumber: order1.number,
      email: email2.toUpperCase(),
      phone: order1.phone,
    });
    assert.strictEqual(ok.code, 200, JSON.stringify(ok.body));
    let buyerSubs = await db.get("push_subs_buyer");
    assert.strictEqual(buyerSubs.length, 1);
    assert.deepStrictEqual(buyerSubs[0].orders, [order1.number]);
    assert.strictEqual(buyerSubs[0].email, email2);
    // Admin subscription list untouched by buyer flow.
    const adminSubs = await db.get("push_subs");
    assert(!adminSubs || adminSubs.length === 0, "admin push_subs must stay empty");
    // Guest order without email: checkout phone is the proof.
    const guest = await call("POST", "/api/orders/create", {
      name: "Tamu Push",
      phone: "081299988877",
      email: "",
      province: "Jawa Barat",
      city: "Kota Bandung",
      district: "Coblong",
      address: "Jl. Tamu Push No. 3",
      postal: "40135",
      paymentMethod: "transfer",
      courier: "jnt",
      items: [{ productId: 2, size: "S", color: "Hitam", qty: 1 }],
    });
    assert.strictEqual(guest.code, 200, JSON.stringify(guest.body));
    const badPhone = await call("POST", "/api/push/buyer-subscribe", {
      subscription: sub,
      orderNumber: guest.body.order.number,
      email: "",
      phone: "080000000000",
    });
    assert.strictEqual(badPhone.code, 403);
    const byPhone = await call("POST", "/api/push/buyer-subscribe", {
      subscription: sub,
      orderNumber: guest.body.order.number,
      email: "",
      phone: "+62 812-9998-8877",
    });
    assert.strictEqual(byPhone.code, 200, JSON.stringify(byPhone.body));
    buyerSubs = await db.get("push_subs_buyer");
    assert.strictEqual(buyerSubs.length, 1, "same device merges, no duplicate entry");
    assert.strictEqual(buyerSubs[0].orders.length, 2);
    // Unsubscribe removes only the buyer entry.
    const un = await call("POST", "/api/push/buyer-unsubscribe", {
      endpoint: sub.endpoint,
    });
    assert.strictEqual(un.code, 200, JSON.stringify(un.body));
    buyerSubs = await db.get("push_subs_buyer");
    assert.strictEqual(buyerSubs.length, 0);
  });

  /* ---------- security fixes: OTP rate limit + product image allowlist ---------- */
  await t("OTP rate limit: 2nd request within 60s is 429, other email unaffected", async () => {
    const em = "ratelimit@example.com";
    const first = await call("POST", "/api/auth/register/start", {
      name: "Rate Limit", phone: "081200000001", email: em, password: "rahasia9",
    });
    assert.strictEqual(first.code, 200, JSON.stringify(first.body));
    const second = await call("POST", "/api/auth/register/start", {
      name: "Rate Limit", phone: "081200000001", email: em, password: "rahasia9",
    });
    assert.strictEqual(second.code, 429, JSON.stringify(second.body));
    assert(/Tunggu|Terlalu sering/.test(second.body.error), second.body.error);
    const other = await call("POST", "/api/auth/register/start", {
      name: "Lain", phone: "081200000002", email: "ratelimit-lain@example.com", password: "rahasia9",
    });
    assert.strictEqual(other.code, 200, JSON.stringify(other.body));
    // 5 requests in an hour -> 6th is 429 even after cooldowns pass.
    const reqs = await db.get("otp_requests");
    const mine = reqs.filter((r) => r.type === "register" && r.email === em);
    assert.strictEqual(mine.length, 1);
    const old = Date.now() - 61 * 1000;
    // Backdate the 1st request too so the 60s cooldown has passed.
    reqs.forEach((r) => { if (r.type === "register" && r.email === em) r.at = old; });
    for (let i = 0; i < 4; i++)
      reqs.push({ type: "register", email: em, at: old - i * 1000, expiresAt: Date.now() + 3600000 });
    await db.set("otp_requests", reqs);
    const sixth = await call("POST", "/api/auth/register/start", {
      name: "Rate Limit", phone: "081200000001", email: em, password: "rahasia9",
    });
    assert.strictEqual(sixth.code, 429, JSON.stringify(sixth.body));
    assert(/1 jam/.test(sixth.body.error), sixth.body.error);
  });

  await t("save-products rejects unsafe image URLs (javascript:/data:text)", async () => {
    // NOTE: earlier tests changed the admin PIN; current PIN is pin-final-456.
    const pinH = { "x-admin-pin": "pin-final-456" };
    const evil = JSON.parse(JSON.stringify(boot.products));
    evil[0].img = "javascript:alert(1)";
    const bad = await call("POST", "/api/admin/save-products", { products: evil }, pinH);
    assert.strictEqual(bad.code, 400, JSON.stringify(bad.body));
    evil[0].img = "data:text/html,<script>alert(1)</script>";
    const bad2 = await call("POST", "/api/admin/save-products", { products: evil }, pinH);
    assert.strictEqual(bad2.code, 400, JSON.stringify(bad2.body));
    const ok = JSON.parse(JSON.stringify(boot.products));
    ok[0].img = "https://example.com/foto.jpg";
    const good = await call("POST", "/api/admin/save-products", { products: ok }, pinH);
    assert.strictEqual(good.code, 200, JSON.stringify(good.body));
    // restore seed products for later tests
    const back = await call("POST", "/api/admin/save-products", { products: boot.products }, pinH);
    assert.strictEqual(back.code, 200, JSON.stringify(back.body));
  });

  /* ---------- single-function dispatch via __p (vercel.json rewrites) ---------- */
  await t("rewrite dispatch: /api/index.js?__p=<path> routes correctly", async () => {
    const res = await call("GET", "/api/index.js?__p=/api/bootstrap");
    assert.strictEqual(res.code, 200, JSON.stringify(res.body));
    assert(Array.isArray(res.body.products) && res.body.products.length === 9);
  });

  console.log("\nAll " + passed + " test groups passed.");
})().catch(() => {
  console.error("\nTest run aborted.");
  process.exit(1);
});
