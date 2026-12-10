"use strict";
/* Pemeriksaan keaslian bukti bayar (heuristik gratis, tanpa layanan luar).
 * TIDAK ada detektor AI/editan yang 100% akurat — hasil di sini hanya
 * label risiko bantuan untuk admin: sinyal metadata (EXIF/software/C2PA),
 * dimensi & rasio layar, ukuran file per piksel, dan duplikasi bukti
 * (hash persis + perceptual aHash dari client) antar-pesanan.
 * Upload TIDAK pernah diblokir oleh hasil pemeriksaan ini. */
const crypto = require("crypto");

const EDITOR_TAGS = [
  "photoshop", "gimp", "canva", "picsart", "snapseed", "lightroom",
  "affinity", "pixlr", "photopea", "fotor", "inshot", "capcut",
];
const AI_TAGS = [
  "midjourney", "dall-e", "dalle", "stable diffusion", "stablediffusion",
  "comfyui", "automatic1111", "invokeai", "firefly", "imagen",
  "gpt-4o", "openai", "gemini", "nano banana", "flux", "leonardo.ai",
  "ideogram", "recraft", "c2pa", "content credentials", "trainedalgorithmicmedia",
];

function parseDataUrl(proof) {
  const m = /^data:image\/([a-z0-9.+-]+);base64,([A-Za-z0-9+/=\s]+)$/i.exec(proof || "");
  if (!m) return null;
  let buf;
  try { buf = Buffer.from(m[2], "base64"); } catch (_) { return null; }
  if (!buf.length) return null;
  return { mime: "image/" + m[1].toLowerCase(), buf };
}

function dimensions(buf) {
  // PNG IHDR
  if (buf.length > 24 && buf.readUInt32BE(0) === 0x89504e47) {
    return { format: "png", width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
  }
  // JPEG SOF0/SOF2
  if (buf.length > 4 && buf[0] === 0xff && buf[1] === 0xd8) {
    let i = 2;
    while (i + 9 < buf.length) {
      if (buf[i] !== 0xff) { i++; continue; }
      const marker = buf[i + 1];
      if (marker === 0xc0 || marker === 0xc1 || marker === 0xc2) {
        return { format: "jpeg", height: buf.readUInt16BE(i + 5), width: buf.readUInt16BE(i + 7) };
      }
      if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) { i += 2; continue; }
      const len = buf.readUInt16BE(i + 2);
      if (len < 2) break;
      i += 2 + len;
    }
    return { format: "jpeg", width: 0, height: 0 };
  }
  // WebP VP8X / VP8L / VP8
  if (buf.length > 30 && buf.toString("ascii", 0, 4) === "RIFF" && buf.toString("ascii", 8, 12) === "WEBP") {
    const kind = buf.toString("ascii", 12, 16);
    if (kind === "VP8X") {
      return { format: "webp", width: 1 + buf.readUIntLE(24, 3), height: 1 + buf.readUIntLE(27, 3) };
    }
    if (kind === "VP8L") {
      const b = buf.readUInt32LE(21);
      return { format: "webp", width: 1 + (b & 0x3fff), height: 1 + ((b >> 14) & 0x3fff) };
    }
    if (kind === "VP8 ") {
      return { format: "webp", width: buf.readUInt16LE(26) & 0x3fff, height: buf.readUInt16LE(28) & 0x3fff };
    }
    return { format: "webp", width: 0, height: 0 };
  }
  // GIF
  if (buf.length > 10 && buf.toString("ascii", 0, 3) === "GIF") {
    return { format: "gif", width: buf.readUInt16LE(6), height: buf.readUInt16LE(8) };
  }
  return { format: "unknown", width: 0, height: 0 };
}

function hammingHex(a, b) {
  if (!a || !b || a.length !== b.length) return 999;
  let d = 0;
  for (let i = 0; i < a.length; i++) {
    let x = parseInt(a[i], 16) ^ parseInt(b[i], 16);
    while (x) { d += x & 1; x >>= 1; }
  }
  return d;
}

/* proof: data URL. others: [{number, proof, proofCheck}] pesanan lain.
 * clientMeta: {aHash, name, size, type, width, height} dari browser (opsional). */
function analyzeProof(proof, others, clientMeta) {
  const parsed = parseDataUrl(proof);
  const reasons = [];
  let score = 0;
  if (!parsed) {
    return { level: "sedang", label: "Perlu cek manual: format bukti tidak terbaca pemeriksa",
      reasons: ["format gambar tidak dikenali"], score: 40, hash: null, aHash: null,
      format: "unknown", width: 0, height: 0, bytes: 0, checkedAt: Date.now() };
  }
  const buf = parsed.buf;
  const dim = dimensions(buf);
  const hash = crypto.createHash("sha256").update(buf).digest("hex");
  const aHash = clientMeta && /^[0-9a-f]{16}$/i.test(String(clientMeta.aHash || ""))
    ? String(clientMeta.aHash).toLowerCase() : null;

  // --- duplikasi antar-pesanan (sinyal terkuat) ---
  let duplicateOf = null, similarOf = null;
  for (const o of others || []) {
    if (!o) continue;
    const oh = o.proofCheck && o.proofCheck.hash;
    if (oh && oh === hash) { duplicateOf = o.number; break; }
    if (!oh && o.proof) {
      const op = parseDataUrl(o.proof);
      if (op && crypto.createHash("sha256").update(op.buf).digest("hex") === hash) {
        duplicateOf = o.number; break;
      }
    }
    if (!similarOf && aHash && o.proofCheck && o.proofCheck.aHash &&
        hammingHex(aHash, o.proofCheck.aHash) <= 5) similarOf = o.number;
  }
  if (duplicateOf) { score += 70; reasons.push("gambar bukti sama persis dengan pesanan " + duplicateOf); }
  else if (similarOf) { score += 45; reasons.push("gambar bukti sangat mirip dengan pesanan " + similarOf); }

  // --- metadata: software editor / generator AI / C2PA ---
  const head = buf.slice(0, Math.min(buf.length, 262144)).toString("latin1").toLowerCase();
  const tail = buf.length > 262144 ? buf.slice(buf.length - 65536).toString("latin1").toLowerCase() : "";
  const text = head + tail;
  const aiHit = AI_TAGS.find((t) => text.indexOf(t) >= 0);
  const edHit = EDITOR_TAGS.find((t) => text.indexOf(t) >= 0);
  const hasExif = text.indexOf("exif") >= 0;
  if (aiHit) { score += 55; reasons.push("metadata menyebut generator AI/kredensial konten (" + aiHit + ")"); }
  if (edHit) { score += 35; reasons.push("metadata menyebut aplikasi edit foto (" + edHit + ")"); }
  if (!hasExif && dim.format === "jpeg") {
    // Screenshot asli juga sering tanpa EXIF — sinyal lemah saja.
    score += 5; reasons.push("tidak ada metadata EXIF (umum di screenshot, sinyal lemah)");
  }

  // --- dimensi & rasio ---
  const w = dim.width, h = dim.height;
  if (w && h) {
    const ratio = Math.max(w, h) / Math.min(w, h);
    if (w === h && [512, 768, 1024, 1536, 2048].indexOf(w) >= 0) {
      score += 30; reasons.push("ukuran persegi khas hasil generate AI (" + w + "×" + h + ")");
    } else if (ratio < 1.35) {
      score += 15; reasons.push("rasio gambar tidak seperti screenshot HP (" + w + "×" + h + ")");
    }
    if (Math.min(w, h) < 360) {
      score += 20; reasons.push("resolusi kecil (" + w + "×" + h + "), detail sulit diverifikasi");
    }
    const bpp = buf.length / (w * h);
    if (dim.format === "jpeg" && bpp < 0.04) {
      score += 15; reasons.push("kompresi sangat berat untuk ukurannya (kemungkinan hasil edit/kompres ulang)");
    }
    if (dim.format === "png" && bpp > 3.5) {
      score += 10; reasons.push("PNG sangat besar per piksel (tidak lazim untuk screenshot)");
    }
  } else {
    score += 15; reasons.push("dimensi gambar tidak terbaca");
  }
  if (buf.length < 8000) { score += 15; reasons.push("file sangat kecil (" + Math.round(buf.length / 1024) + " KB)"); }

  score = Math.min(100, score);
  const level = score >= 55 ? "tinggi" : score >= 25 ? "sedang" : "rendah";
  const label = level === "tinggi"
    ? "Perlu cek manual: indikasi editan/AI kuat"
    : level === "sedang"
      ? "Perlu cek manual: ada indikasi editan/AI"
      : "Tidak ada indikasi editan/AI yang menonjol";
  return {
    level, label, reasons, score, hash, aHash,
    format: dim.format, width: w || 0, height: h || 0, bytes: buf.length,
    duplicateOf: duplicateOf || similarOf || null, checkedAt: Date.now(),
  };
}

module.exports = { analyzeProof, parseDataUrl, dimensions, hammingHex };
