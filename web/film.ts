// The static binding can return the entire asset even for the two-byte
// probe that WebKit sends before playback. Stream just the requested span.
export async function serveFilm(request: Request, asset: Response, headers: Headers) {
  // Keep the CDN from changing the encoding or size of the byte ranges.
  headers.append("Cache-Control", "no-transform");
  headers.set("Accept-Ranges", "bytes");
  headers.set("Content-Type", "video/mp4");
  const range = /^bytes=(\d*)-(\d*)$/i.exec(request.headers.get("Range") || "");
  const tag = request.headers.get("If-Range");
  if (!asset.body || request.method !== "GET" || !range || !(range[1] || range[2]) ||
      tag && tag !== headers.get("ETag") && tag !== headers.get("Last-Modified")) {
    return new Response(asset.body, {headers});
  }

  const buffer = headers.has("Content-Length") ? null : await asset.blob();
  const size = buffer?.size ?? Number(headers.get("Content-Length"));
  const start = range[1] ? +range[1] : Math.max(0, size - Number(range[2]));
  const end = range[1] && range[2] ? Math.min(size - 1, +range[2]) : size - 1;
  headers.delete("Content-Length");
  if (start > end) {
    if (!buffer) await asset.body.cancel();
    headers.set("Content-Range", "bytes */" + size);
    return new Response(null, {headers, status:416});
  }

  headers.set("Content-Range", "bytes " + start + "-" + end + "/" + size);
  const options = {headers, status:206};
  if (buffer) return new Response(buffer.slice(start, end + 1), options);
  const {readable, writable} = new FixedLengthStream(end - start + 1);
  const writer = writable.getWriter(), reader = asset.body.getReader();
  async function stream() {
    try {
      for (let pos = 0; pos <= end;) {
        const {value, done} = await reader.read();
        if (done) throw Error("Short film response");
        if (pos + value.length > start) await writer.write(value.subarray(Math.max(0, start - pos), end + 1 - pos));
        pos += value.length;
      }
      await writer.close();
    } catch (err) {
      await writer.abort(err);
    } finally {
      await reader.cancel();
    }
  }
  void stream().catch(()=>{}); // A seek often cancels an earlier request.
  return new Response(readable, options);
}
