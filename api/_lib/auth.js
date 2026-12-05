"use strict";
/* Crypto helpers: scrypt password hashing, session tokens, OTP codes.
 * Everything sensitive is stored HASHED only. */
const crypto = require("crypto");

function scryptAsync(password, salt) {
  return new Promise((resolve, reject) => {
    crypto.scrypt(String(password), salt, 64, (err, key) =>
      err ? reject(err) : resolve(key)
    );
  });
}

/* Returns "saltB64:hashB64" */
async function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const key = await scryptAsync(password, salt);
  return salt.toString("base64") + ":" + key.toString("base64");
}

async function verifyPassword(password, stored) {
  if (!stored || typeof stored !== "string") return false;
  const parts = stored.split(":");
  if (parts.length !== 2) return false;
  const salt = Buffer.from(parts[0], "base64");
  const expected = Buffer.from(parts[1], "base64");
  const key = await scryptAsync(password, salt);
  return key.length === expected.length && crypto.timingSafeEqual(key, expected);
}

function sha256Hex(s) {
  return crypto.createHash("sha256").update(String(s)).digest("hex");
}

/* Session token: raw value goes to the client, only its hash is stored. */
function newSessionToken() {
  return crypto.randomBytes(32).toString("hex");
}
function hashToken(token) {
  return sha256Hex(token);
}

/* OTP: 6-digit code; stored as sha256(code + ":" + email). */
function newOtpCode() {
  return String(crypto.randomInt(0, 1000000)).padStart(6, "0");
}
function hashOtp(code, email) {
  return sha256Hex(String(code) + ":" + String(email || "").toLowerCase());
}
function otpMatches(code, email, storedHash) {
  const h = hashOtp(code, email);
  const a = Buffer.from(h);
  const b = Buffer.from(String(storedHash || ""));
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

module.exports = {
  hashPassword,
  verifyPassword,
  newSessionToken,
  hashToken,
  newOtpCode,
  hashOtp,
  otpMatches,
};
