import { SHARED_WORDS } from "./recordings";
import { sha256 } from "./public/js/recording.js";

const DAY = 86400000;
const LIMIT = 10000;
const SOURCES = ["studio", "quick"];
const MODES = ["free", "words", "commands", "quiet", "guided", "custom"];
const VARIANTS = ["default", "subset", "adjusted"];
const LABELS = ["wake", "tp", "fp", "fn", "tn", "removed"] as const;
type Label = typeof LABELS[number];
type Vote = { day: number, word: string, target: string | null, source: string, mode: string, variant: string, label: Label };
type Group = Omit<Vote, "label"> & Partial<Record<Label, number>>;
type Input = Vote & { id: string, revision: number, round: string };
type Word = Pick<Vote, "word"> & Partial<Record<Label, number>>;
type Summary = Pick<Vote, "source" | "mode" | "variant" | "day"> & { words: Map<string,Word>, last: number };
const allowed = "day id label mode revision round source target variant word";
const uuid = (s: string) => typeof s === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(s);
const digest = (s: string) => sha256(new TextEncoder().encode(s));
const response = (data: object, status = 200) => Response.json(data, {
  status, headers: { "Cache-Control": "no-store" },
});
const invalid = () => response({ error: "Invalid feedback event" }, 400);
const datePrefix = (day: number) => String(999999 - day).padStart(6, "0");

function valid(v: Input, today: number) {
  return v && Object.keys(v).sort().join(" ") === allowed &&
    uuid(v.id) && uuid(v.round) &&
    Number.isInteger(v.revision) && v.revision >= 0 && v.revision < 10000 &&
    Number.isInteger(v.day) && v.day <= today + 1 && v.day >= today - 365 &&
    SHARED_WORDS.has(v.word) && (v.target === null || SHARED_WORDS.has(v.target)) &&
    SOURCES.includes(v.source) && MODES.includes(v.mode) && VARIANTS.includes(v.variant) &&
    LABELS.includes(v.label) && !(v.label === "removed" && v.revision === 0);
}

export async function submitEvent(request: Request, r2: R2Bucket, pack: string, committed?:()=>Promise<void>) {
  if (request.method !== "POST") return response({ error: "POST only" }, 405);
  const origin = request.headers.get("Origin");
  if (origin && origin !== new URL(request.url).origin) return response({ error: "Origin" }, 403);
  const length = Number(request.headers.get("Content-Length"));
  if (!request.headers.get("Content-Type")?.startsWith("application/json") || length < 1 ||
      length > 512 || request.headers.has("Content-Encoding")) return invalid();
  let raw: Input;
  try { raw = await request.json(); } catch { return invalid(); }
  if (!valid(raw, Math.floor(Date.now() / DAY))) return invalid();
  // Store only hashes of the two independent, short-lived random tokens.
  // A round is one practice run. It has no relationship to a recording receipt.
  const { id, revision, round, ...vote } = raw;
  const [run, opaque] = await Promise.all([digest(pack + round), digest(id)]);
  const key = `activity/v1/${pack}/${datePrefix(vote.day)}/${run}/${opaque}/${String(revision).padStart(4, "0")}`;
  const encoded = JSON.stringify(vote);
  // Distinct keys for revisions, so racing network requests cannot resurrect
  // obsolete labels. Replays of a request write exactly one event.
  const stored = await r2.put(key, encoded, {
    onlyIf: new Headers({ "If-None-Match": "*" }),
    httpMetadata: { contentType: "application/json" }, customMetadata: { vote: encoded },
  });
  if (!stored && (await r2.head(key))?.customMetadata?.vote !== encoded) {
    return response({ error: "Conflicting revision" }, 409);
  }
  await committed?.();
  return response({ ok: true });
}

export async function dashboard(request: Request, r2: R2Bucket, pack: string) {
  if (request.method !== "GET") return response({ error: "GET only" }, 405);
  const omit = request.headers.get("X-Exclude-Round");
  if (omit !== null && !uuid(omit)) return invalid();
  const exclude = omit ? await digest(pack + omit) : "";
  return response(await readActivity(r2,pack,exclude));
}

export async function readActivity(r2:R2Bucket, pack:string, exclude="") {
  const today = Math.floor(Date.now() / DAY);
  const prefix = `activity/v1/${pack}/`;
  const cutoff = datePrefix(today - 29);
  // R2 lists newest days first and revisions in ascending order within
  // an interaction. Only a completed group can contribute to public totals.
  const rows = new Map<string, Group>();
  const rounds = new Map<string, Summary>();
  let last = "", pending: Vote | undefined, read = 0, truncated = false, updated = 0;
  function count() {
    if (!pending || pending.label === "removed") return;
    const { label, day, source, mode, variant, target, word } = pending;
    const run = last.split("/")[1];
    if (run === exclude || day > today) return;
    const tags = { day, source, mode, variant, target, word };
    const key = JSON.stringify(tags);
    const row: Group = rows.get(key) || tags;
    row[label] = (row[label] || 0) + 1;
    rows.set(key, row);
    // Only rated interactions enter the public session summaries. Never
    // return a group identifier, an ordered trace, or its time of day.
    if (label === "wake") return;
    const group = [run, day, source, mode, variant].join("/");
    const round = rounds.get(group) || { day, source, mode, variant, words: new Map<string,Word>(), last: 0 };
    const outcome: Word = round.words.get(word) || { word };
    outcome[label] = (outcome[label] || 0) + 1;
    round.words.set(word, outcome);
    round.last = Math.max(round.last, updated);
    rounds.set(group, round);
  }
  let cursor: string | undefined;
  scan: while (true) {
    const page = await r2.list({ prefix, cursor, limit: 500, include: ["customMetadata"] });
    for (const object of page.objects) {
      const suffix = object.key.slice(prefix.length);
      if (suffix.slice(0, 6) > cutoff) break scan;
      const identity = suffix.slice(0, -5);
      if (identity !== last) {
        count();
        pending = undefined;
        last = identity;
        if (read >= LIMIT) { truncated = true; break scan; }
      }
      if (++read > LIMIT + 500) {
        pending = undefined;
        truncated = true;
        break scan;
      }
      const raw = object.customMetadata?.vote;
      if (raw) {
        pending = JSON.parse(raw);
        updated = object.uploaded.getTime();
      }
    }
    if (!page.truncated) break;
    cursor = page.cursor;
  }
  count();
  const sessions = [...rounds.values()].sort((a,b) => b.day - a.day || b.last - a.last)
    .map(({ words, day, source, mode, variant }) => ({
      day, source, mode, variant, words: [...words.values()].sort((a,b) => a.word.localeCompare(b.word)),
    }));
  return { pack_sha256:pack, today, truncated, rows:[...rows.values()], sessions };
}
