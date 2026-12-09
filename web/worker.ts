export interface Env {
  ASSETS: Fetcher;
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    const res = await env.ASSETS.fetch(request);
    const headers = new Headers(res.headers);
    headers.set("Access-Control-Allow-Origin", "*");
    if (url.pathname.endsWith(".ikww")) {
      headers.set("Content-Type", "application/octet-stream");
      headers.set("Cache-Control", "public, max-age=300");
    } else if (url.pathname.endsWith(".wasm")) {
      headers.set("Content-Type", "application/wasm");
      headers.set("Cache-Control", "public, max-age=3600");
    }
    return new Response(res.body, {
      status: res.status,
      statusText: res.statusText,
      headers,
    });
  },
};
