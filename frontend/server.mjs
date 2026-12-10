// Zero-dependency static server for the KerjaEscrow frontend.
//
// Serves:
//   /               -> frontend/index.html (+ app.js, lib.js)
//   /lib/*          -> off-chain/dist/* (the built MeshJS library the page imports)
//   /settings.json  -> off-chain/settings.json when it exists (after settings-init)
//   /escrow.json    -> off-chain/escrow.json when it exists (after lock)
//   /health         -> {"ok":true}
//
// No keys or seeds are served or stored here: the Blockfrost project ID is
// typed into the page and kept in the browser's localStorage only.
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { extname, join, normalize, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = resolve(join(fileURLToPath(import.meta.url), ".."));
const repoRoot = resolve(here, "..");
const FRONTEND_DIR = here;
const DIST_DIR = join(repoRoot, "off-chain", "dist");
const OFFCHAIN_DIR = join(repoRoot, "off-chain");

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".css": "text/css; charset=utf-8",
};

/** Resolve `requestPath` under `baseDir`, or null when it escapes it. */
function safeJoin(baseDir, requestPath) {
  const target = resolve(join(baseDir, normalize(requestPath)));
  return target.startsWith(baseDir + "/") || target === baseDir ? target : null;
}

async function serveFile(res, filePath) {
  try {
    const body = await readFile(filePath);
    res.writeHead(200, {
      "content-type": MIME[extname(filePath)] ?? "application/octet-stream",
      "cache-control": "no-store",
    });
    res.end(body);
    return true;
  } catch {
    return false;
  }
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url ?? "/", "http://localhost");
  const path = url.pathname;

  if (path === "/health") {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ ok: true }));
    return;
  }

  // The built off-chain library, imported by the page as /lib/index.js.
  if (path === "/lib" || path.startsWith("/lib/")) {
    const file = safeJoin(DIST_DIR, path.slice(5) || "index.js");
    if (file && (await serveFile(res, file))) return;
  }

  // Deployment records written by the CLI, when they exist.
  if (path === "/settings.json" || path === "/escrow.json") {
    const file = join(OFFCHAIN_DIR, path.slice(1));
    if (existsSync(file) && (await serveFile(res, file))) return;
    res.writeHead(404, { "content-type": "application/json" });
    res.end(JSON.stringify({ error: `${path.slice(1)} not found — run the matching CLI command first` }));
    return;
  }

  // The frontend itself.
  const file = safeJoin(FRONTEND_DIR, path === "/" ? "index.html" : path);
  if (file && (await serveFile(res, file))) return;

  res.writeHead(404, { "content-type": "text/plain" });
  res.end("not found");
});

const port = Number(process.env.PORT ?? 3000);
server.listen(port, "0.0.0.0", () => {
  console.log(`KerjaEscrow frontend: http://localhost:${port}/`);
  console.log("Serving frontend/ + off-chain/dist/ (the built MeshJS library).");
  console.log("Connect a CIP-30 wallet and save a Blockfrost preprod key in the page to act on-chain.");
});
