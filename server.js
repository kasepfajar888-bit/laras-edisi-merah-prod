"use strict";
/* RAWSTATE — portable standalone server.
 * Runs the exact same API handler as the Vercel deployment
 * (api/_lib/handler.js) on a plain node:http server, so the shop can be
 * hosted on any VPS / Node host with zero platform lock-in.
 *
 *   node server.js            (PORT env, default 8080, HOST default 0.0.0.0)
 *
 * Environment (same names as the Vercel project):
 *   DATABASE_URL    Postgres connection string (Neon). Without it the app
 *                   falls back to in-memory storage (data resets on restart).
 *   RESEND_API_KEY  Resend API key for OTP email.
 *   ADMIN_PIN       Admin panel PIN.
 * A local .env file next to this script is loaded when present.
 */
const fs = require("fs");
const path = require("path");

// --- minimal .env loader (no dependencies) ---------------------------------
try {
  const envPath = path.join(__dirname, ".env");
  if (fs.existsSync(envPath)) {
    for (const line of fs.readFileSync(envPath, "utf8").split(/\r?\n/)) {
      const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
      if (m && process.env[m[1]] === undefined) {
        process.env[m[1]] = m[2].replace(/^["']|["']$/g, "");
      }
    }
  }
} catch (e) {
  console.error("[rawstate] .env load failed:", e.message);
}

const http = require("http");
const handler = require("./api/_lib/handler");
const indexHtml = fs.readFileSync(path.join(__dirname, "index.html"));

/* Static PWA assets (Vercel serves these from the project root itself;
 * the portable server must do it explicitly). */
const STATIC_FILES = {
  "/sw.js": ["sw.js", "text/javascript; charset=utf-8"],
  "/manifest.webmanifest": ["manifest.webmanifest", "application/manifest+json; charset=utf-8"],
  "/app-1.js": ["app-1.js", "text/javascript; charset=utf-8"],
  "/app-2.js": ["app-2.js", "text/javascript; charset=utf-8"],
  "/app-3.js": ["app-3.js", "text/javascript; charset=utf-8"],
  "/app-4.js": ["app-4.js", "text/javascript; charset=utf-8"],
};
/* Icons are served by the API handler (base64 in api/_lib/icons.js). */
const HANDLER_FILES = ["/icon-192.png", "/icon-512.png"];

const PORT = Number(process.env.PORT || 8080);
const HOST = process.env.HOST || "0.0.0.0";

const server = http.createServer((req, res) => {
  const url = req.url || "/";
  if (url.startsWith("/api/") || url === "/api") {
    handler(req, res);
    return;
  }
  if (HANDLER_FILES.indexOf(url.split("?")[0]) >= 0) {
    req.url = "/api/index.js?__p=" + encodeURIComponent(url.split("?")[0]);
    handler(req, res);
    return;
  }
  const SEC_HEADERS = {
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY",
    "Referrer-Policy": "strict-origin-when-cross-origin",
    "Content-Security-Policy":
      "default-src 'self'; script-src 'self' data:; " +
      "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; " +
      "font-src 'self' https://fonts.gstatic.com data:; " +
      "img-src 'self' data: https:; " +
      "connect-src 'self' https://nominatim.openstreetmap.org; " +
      "object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'",
  };
  if ((req.method === "GET" || req.method === "HEAD") && STATIC_FILES[url.split("?")[0]]) {
    const [file, type] = STATIC_FILES[url.split("?")[0]];
    try {
      const data = fs.readFileSync(path.join(__dirname, file));
      res.writeHead(200, Object.assign({
        "Content-Type": type,
        "Cache-Control": "no-cache",
      }, SEC_HEADERS));
      return res.end(req.method === "HEAD" ? undefined : data);
    } catch (_) {
      /* fall through to the SPA */
    }
  }
  if (req.method === "GET" || req.method === "HEAD") {
    // Single-page storefront: every non-API page route serves index.html,
    // exactly like the static hosting on Vercel did.
    res.writeHead(200, Object.assign({
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-cache",
    }, SEC_HEADERS));
    res.end(req.method === "HEAD" ? undefined : indexHtml);
    return;
  }
  res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
  res.end("Not found");
});

server.listen(PORT, HOST, () => {
  console.log(
    "[rawstate] listening on " + HOST + ":" + PORT +
    " | database: " + (process.env.DATABASE_URL ? "postgres" : "IN-MEMORY (fallback)") +
    " | mail: " + (process.env.RESEND_API_KEY ? "resend" : "disabled")
  );
});

for (const sig of ["SIGINT", "SIGTERM"]) {
  process.on(sig, () => server.close(() => process.exit(0)));
}
