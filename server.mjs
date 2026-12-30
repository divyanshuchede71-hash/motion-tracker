#!/usr/bin/env node
/**
 * Zero-dependency static server for Kinetic.
 * Usage: node server.mjs [--port 4173] [--host 0.0.0.0]
 */
import { createServer } from "node:http";
import { createReadStream, existsSync, statSync } from "node:fs";
import { extname, join, normalize, resolve, sep } from "node:path";
import { networkInterfaces } from "node:os";
import { fileURLToPath } from "node:url";

const ROOT = resolve(fileURLToPath(new URL(".", import.meta.url)));

const args = process.argv.slice(2);
function argValue(flag) {
  const i = args.indexOf(flag);
  return i >= 0 ? args[i + 1] : undefined;
}
const HOST = argValue("--host") || process.env.HOST || "0.0.0.0";
let PORT = Number(argValue("--port") || process.env.PORT || 4173);
const MAX_PORT_TRIES = 12;

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".webmanifest": "application/manifest+json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
  ".txt": "text/plain; charset=utf-8",
  ".md": "text/markdown; charset=utf-8",
};

function resolveFile(urlPath) {
  let pathname;
  try {
    pathname = decodeURIComponent(new URL(urlPath, "http://localhost").pathname);
  } catch {
    return null;
  }
  if (pathname.endsWith("/")) pathname += "index.html";
  const candidate = normalize(join(ROOT, pathname));
  if (candidate !== ROOT && !candidate.startsWith(ROOT + sep)) return null;
  if (!existsSync(candidate)) return null;
  const stat = statSync(candidate);
  if (stat.isDirectory()) {
    const index = join(candidate, "index.html");
    return existsSync(index) ? index : null;
  }
  return candidate;
}

const server = createServer((req, res) => {
  if (req.method !== "GET" && req.method !== "HEAD") {
    res.writeHead(405, { Allow: "GET, HEAD" }).end("Method not allowed");
    return;
  }
  const file = resolveFile(req.url || "/");
  if (!file) {
    res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" }).end("Not found");
    return;
  }
  const ext = extname(file).toLowerCase();
  const type = MIME[ext] || "application/octet-stream";
  const headers = {
    "Content-Type": type,
    "Cache-Control": type.startsWith("text/html") ? "no-cache" : "no-cache",
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "strict-origin-when-cross-origin",
    "Permissions-Policy": "camera=(self), microphone=(), accelerometer=(), gyroscope=(), magnetometer=()",
  };
  if (ext === ".woff2") headers["Cache-Control"] = "public, max-age=31536000, immutable";
  if (req.method === "HEAD") {
    res.writeHead(200, { ...headers, "Content-Length": statSync(file).size }).end();
    return;
  }
  res.writeHead(200, headers);
  createReadStream(file).pipe(res);
});

function lanAddresses() {
  const out = [];
  for (const entries of Object.values(networkInterfaces())) {
    for (const entry of entries || []) {
      if (entry.family === "IPv4" && !entry.internal) out.push(entry.address);
    }
  }
  return out;
}

function listen(port, triesLeft) {
  server.once("error", (error) => {
    if (error.code === "EADDRINUSE" && triesLeft > 0) {
      listen(port + 1, triesLeft - 1);
      return;
    }
    console.error(error.message);
    process.exit(1);
  });
  server.listen(port, HOST, () => {
    const lan = lanAddresses();
    console.log("\n  KINETIC · Motion Lab\n");
    console.log(`  Local     http://localhost:${port}`);
    if (HOST === "0.0.0.0" || HOST === "::") {
      for (const ip of lan) console.log(`  Network   http://${ip}:${port}`);
      console.log("\n  Live camera needs HTTPS (localhost is exempt). Video and Demo work on plain HTTP.");
      console.log("  Deploy to any static HTTPS host or tunnel this port, e.g.");
      console.log(`  bunx localtunnel --port ${port}\n`);
    }
  });
}

listen(PORT, MAX_PORT_TRIES);
