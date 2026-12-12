import { createServer } from "node:http";
import { readFile, stat } from "node:fs/promises";
import path from "node:path";

const TYPES = { ".html": "text/html", ".js": "text/javascript", ".mjs": "text/javascript", ".css": "text/css", ".json": "application/json", ".wasm": "application/wasm", ".ikww": "application/octet-stream", ".h": "text/plain" };

/** Serves web/public like the Worker's static assets; /api/* returns 503 (transcription/R2 are not needed for detection). */
export function startStaticServer(root, port = 8788, onApi) {
  const server = createServer(async (req, res) => {
    const url = new URL(req.url, "http://x");
    if (url.pathname.startsWith("/api/")) {
      if (onApi) return onApi(req, res);
      res.writeHead(503).end();
      return;
    }
    let p = path.join(root, decodeURIComponent(url.pathname));
    const clean = /^\/(studio|dashboard|forge)\/?$/.exec(url.pathname);
    if (clean) p = path.join(root, clean[1] + ".html");
    if (!p.startsWith(root)) { res.writeHead(403).end(); return; }
    try {
      if ((await stat(p)).isDirectory()) p = path.join(p, "index.html");
      const body = await readFile(p);
      res.writeHead(200, { "Content-Type": TYPES[path.extname(p)] || "application/octet-stream" }).end(body);
    } catch {
      res.writeHead(404).end();
    }
  });
  return new Promise((resolve) => server.listen(port, "127.0.0.1", () => resolve(server)));
}
