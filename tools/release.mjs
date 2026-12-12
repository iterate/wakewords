// Stage the checked, numeric-only export before the site exposes its manifest.
// No file discovery. Content hashes are the only R2 keys we accept.
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join, extname } from "node:path";
import { readObject } from "./recordings.mjs";

const { CLOUDFLARE_ACCOUNT_ID: account, CLOUDFLARE_API_TOKEN: token } = process.env;
if (!/^[0-9a-f]{32}$/.test(account || "") || !token) throw Error("Expected R2 credentials");
const manifest = JSON.parse(await readFile("web/public/packs/models.json"));
const targets = new Map();
const hash = b => createHash("sha256").update(b).digest("hex");
for (const [path, {sha256,bytes}] of Object.entries({...manifest.files, [manifest.archive.name]:manifest.archive})) {
  const name = sha256 + extname(path);
  if (!/^[a-f0-9]{64}\.(ikww|npz|zip)$/.test(name)) throw Error("Unknown file");
  const body = await readFile(join(process.argv[2], "networks", name));
  if (hash(body)!==sha256 || body.length!==bytes) throw Error("Invalid file " + name);
  targets.set(name,body);
}
let n=0;
for (const [name, body] of targets) {
  const key = "open/networks/" + name;
  const url = `https://api.cloudflare.com/client/v4/accounts/${account}/r2/buckets/iterate-wakewords-sessions/objects/${key}`;
  const response = await fetch(url, { method:"PUT", body, headers: {
    authorization:"Bearer " + token, "Content-Type":"application/octet-stream",
  }, redirect:"error", signal:AbortSignal.timeout(90000) });
  if (!response.ok || !(await response.json()).success) throw Error("R2 write failed " + response.status);
  if (hash(await readObject(key))!==hash(body)) throw Error("Readback mismatch");
  console.log(++n, "of", targets.size, name);
}
