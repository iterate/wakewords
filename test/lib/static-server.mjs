import { createServer } from "node:http";
import { readFile, stat } from "node:fs/promises";
import path from "node:path";

const TYPES = { ".webp":"image/webp", ".mp4":"video/mp4", ".vtt":"text/vtt", ".jpg":"image/jpeg", ".svg": "image/svg+xml", ".ico": "image/x-icon", ".png": "image/png", ".html": "text/html", ".js": "text/javascript", ".mjs": "text/javascript", ".css": "text/css", ".json": "application/json", ".wasm": "application/wasm", ".ikww": "application/octet-stream", ".h": "text/plain" };

export async function staticAssets(req) {
  const { pathname } = new URL(req.url);
  const name = pathname==="/" ? "/index.html" : ["/dashboard","/studio","/charts","/open","/runs","/manage","/about","/faq","/watch","/player","/campaign","/join","/forge","/propose","/previews"].includes(pathname) ? pathname+".html" : pathname;
  if (!/^\/[\w.\-\/]+$/.test(name) || name.includes("..")) return new Response(null,{status:404});
  try {
    const data=await readFile(path.join("web/public",name));
    return new Response(req.method==="HEAD" ? null : data,{
      headers:{"Content-Type":TYPES[path.extname(name)] || "application/octet-stream","Content-Length":String(data.length)},
    });
  } catch { return new Response(null,{status:404}); }
}

/** Serves web/public like the Worker's static assets; /api/* returns 503 (transcription/R2 are not needed for detection). */
export function startStaticServer(root, port = 8788, onApi) {
  const server = createServer(async (req, res) => {
    const url = new URL(req.url, "http://x");
    if (url.pathname.startsWith("/api/")) {
      // Like other static-only reads, exercise the offline fallback for
      // EventSource. Forward any write or unexpected body to the test.
      if (req.method==="GET" && req.url==="/api/progress/live" &&
          req.headers.accept?.includes("text/event-stream") && !req.headers["transfer-encoding"] &&
          !Number(req.headers["content-length"])) return res.writeHead(503).end();
      if (onApi) return onApi(req, res);
      res.writeHead(503).end();
      return;
    }
    let p = path.join(root, decodeURIComponent(url.pathname));
    const clean = /^\/(studio|charts|dashboard|forge|open|runs|manage|about|watch|player|propose|previews)\/?$/.exec(url.pathname);
    if (clean) p = path.join(root, clean[1] + ".html");
    if (!p.startsWith(root)) { res.writeHead(403).end(); return; }
    try {
      if ((await stat(p)).isDirectory()) p = path.join(p, "index.html");
      const body = await readFile(p);
      const type=TYPES[path.extname(p)] || "application/octet-stream";
      res.writeHead(200, { "Content-Type":type, "Content-Length":body.length }).end(body);
    } catch {
      res.writeHead(404).end();
    }
  });
  // Static fixtures have no live bus. Exercise the HTTP fallback without
  // handing upgrade requests to the recording upload fixture.
  server.on("upgrade",(_req,socket)=>socket.end("HTTP/1.1 426 Upgrade Required\r\nConnection: close\r\n\r\n"));
  return new Promise((resolve) => server.listen(port, "127.0.0.1", () => resolve(server)));
}
