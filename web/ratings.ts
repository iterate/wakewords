/** One deliberate submission per guided test. Clip storage and training never see these rows. */
const PHRASES = ["computer", "ok_computer", "iterate", "ok_iterate", "jeeves", "ok_jeeves"];
const QUIET = [...PHRASES, "computer"];
const FIELDS = { tp: "correct", fn: "missed", fp: "incorrect", tn: "quiet" } as const;
type Answer = { step: number; word: string; label: keyof typeof FIELDS };
type Card = { mode: "words" | "commands" | "quiet"; answers: Answer[] };
type Tally = Record<typeof FIELDS[keyof typeof FIELDS], number>;

function hasOnly(value: unknown, names: string[]): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value) &&
    Object.keys(value).length === names.length && names.every((k) => Object.hasOwn(value, k));
}

function card(mode: unknown, answers: unknown): Card | undefined {
  if (mode !== "words" && mode !== "commands" && mode !== "quiet") return;
  const prompts = mode === "quiet" ? QUIET : PHRASES;
  if (!Array.isArray(answers) || !answers.length || answers.length > prompts.length) return;
  const clean: Answer[] = [];
  for (const answer of answers) {
    if (!hasOnly(answer, ["step", "word", "label"])) return;
    const { step, word, label } = answer;
    if (typeof step !== "number" || !Number.isInteger(step) || step < 0 || step >= prompts.length ||
        clean.some((a) => a.step === step) || typeof word !== "string" || !PHRASES.includes(word)) return;
    if (label === "fp" && mode !== "words") {
      // A false wake, including one on a command tail, belongs to the
      // phrase that actually lit up. The step identifies the original prompt.
      clean.push({ step, word, label: "fp" });
    } else if (mode === "quiet") {
      if (label !== "tn" || prompts[step] !== word) return;
      clean.push({ step, word, label: "tn" });
    } else {
      if (label !== "tp" && label !== "fn") return;
      if (prompts[step] !== word) return;
      clean.push({ step, word, label });
    }
  }
  return { mode, answers: clean.sort((a, b) => a.step - b.step) };
}

export async function submitRatings(request: Request, store: R2Bucket, prefix: string) {
  if (!request.headers.get("Content-Type")?.startsWith("application/json") ||
      Number(request.headers.get("Content-Length")) > 1536) return;
  const body = await request.text();
  if (body.length > 1536) return;
  let parsed: unknown;
  try { parsed = JSON.parse(body); } catch { return; }
  if (!hasOnly(parsed, ["test_id", "mode", "answers"]) || typeof parsed.test_id !== "string" ||
      !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(parsed.test_id)) return;
  const result = card(parsed.mode, parsed.answers);
  if (!result) return;

  // Retries target one immutable payload. Discard the per-test nonce.
  const data = JSON.stringify(result);
  const bytes = new TextEncoder().encode(parsed.test_id + data);
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  const id = Array.from(digest, (n) => n.toString(16).padStart(2, "0")).join("");
  await store.put(prefix + id + ".json", data, {
    customMetadata: { card: data },
    httpMetadata: { contentType: "application/json" },
  });
  return { ok: true, id, count: result.answers.length };
}

export function countRatings(rows: R2Object[]) {
  const by_word: Record<string, Tally> = {};
  let tests = 0, ratings = 0;
  for (const row of rows) {
    const raw = row.customMetadata?.card;
    if (!raw) continue;
    let parsed;
    try { parsed = JSON.parse(raw); } catch { continue; }
    const result = card(parsed?.mode, parsed?.answers);
    if (!result) continue;
    tests++;
    for (const { word, label } of result.answers) {
      const tally = by_word[word] ??= { correct: 0, missed: 0, incorrect: 0, quiet: 0 };
      tally[FIELDS[label]]++;
      ratings++;
    }
  }
  return { tests, ratings, by_word, at_list_limit: rows.length === 1000 };
}
