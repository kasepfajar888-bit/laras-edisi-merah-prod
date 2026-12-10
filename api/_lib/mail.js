"use strict";
/* OTP email via Resend. API key comes from env only (RESEND_API_KEY).
 * Throws on any failure — callers must burn the OTP and answer with a
 * generic error so nothing about the code leaks. */
async function sendOtpEmail(to, code) {
  const key = process.env.RESEND_API_KEY;
  if (!key) throw new Error("RESEND_API_KEY not configured");
  const text =
    "Halo! Kode verifikasi kamu untuk RAWSTATE adalah: " +
    code +
    "\n\nMasukkan kode 6 digit ini untuk melanjutkan. Kode berlaku 10 menit.\n" +
    "Kalau kamu tidak merasa meminta kode ini, abaikan saja email ini.\n\n— RAWSTATE";
  const html =
    '<div style="font-family:Arial,sans-serif;max-width:480px;margin:0 auto;padding:24px">' +
    "<h2 style=\"margin:0 0 12px\">Kode Verifikasi RAWSTATE</h2>" +
    "<p>Halo! Kode verifikasi kamu adalah:</p>" +
    '<p style="font-size:32px;font-weight:700;letter-spacing:6px;margin:16px 0">' +
    code +
    "</p>" +
    "<p>Masukkan kode 6 digit ini untuk melanjutkan. Kode berlaku <strong>10 menit</strong>.</p>" +
    '<p style="color:#777;font-size:13px">Kalau kamu tidak merasa meminta kode ini, abaikan saja email ini.</p>' +
    "</div>";
  const res = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: {
      Authorization: "Bearer " + key,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      from: "RAWSTATE <halo@rawstatestore.my.id>",
      to: [to],
      subject: "Kode Verifikasi RAWSTATE",
      text: text,
      html: html,
    }),
  });
  if (!res.ok) {
    let detail = "";
    try {
      detail = await res.text();
    } catch (_) {}
    throw new Error("Resend send failed (" + res.status + ") " + detail.slice(0, 200));
  }
  return res.json().catch(() => ({}));
}

module.exports = { sendOtpEmail };
