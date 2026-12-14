// Offline film narration only. Never send a participant's speech or include
// these files in a detector corpus, replay, or evaluation.
import { ElevenLabsClient } from "@elevenlabs/elevenlabs-js";
import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { buffer } from "node:stream/consumers";

const line = process.argv.slice(2).join(" ").trim();
if (!line || line.length > 500) throw Error("Provide one short narration line (1–500 characters).");
if (!process.env.ELEVENLABS_API_KEY) throw Error("Run ElevenLabs onboarding in this checkout first.");
const folder = join(homedir(), "Movies", "WakeWords", "Source", "narration-check");
const client = new ElevenLabsClient();
const voice = "JBFqnCBsd6RMkjVDRZzb";
const options = { text: line, modelId: "eleven_v4", outputFormat: "mp3_44100_128" };
const id = createHash("sha256").update(JSON.stringify([voice, options])).digest("hex").slice(0, 16);
const file = join(folder, id + ".mp3");
await mkdir(folder, { recursive: true });
const cached = await readFile(file).catch(e => { if (e.code !== "ENOENT") throw e; });
if (cached?.length) {
  console.log("Saved narration", file);
} else {
  const started = new Date();
  try {
    const request = client.textToSpeech.convert(voice, options, { maxRetries: 0 });
    const { data, rawResponse } = request.withRawResponse ?
      await request.withRawResponse() : { data: await request };
    const audio = await buffer(Readable.fromWeb(data));
    if (!audio.length) throw Error("Empty audio");
    const characters = rawResponse?.headers?.get?.("x-character-count") ??
      rawResponse?.headers?.get?.("character-cost") ?? null;
    const receipt = { started, finished: new Date(), voice, ...options, characters, bytes: audio.length,
      sha256: createHash("sha256").update(audio).digest("hex") };
    await writeFile(file, audio, { mode: 0o600, flag: "wx" });
    await writeFile(file + ".json", JSON.stringify(receipt, null, 2) + "\n", { mode: 0o600 });
    console.log("Saved narration", file, audio.length, "bytes", characters ?? "unknown", "credits");
  } catch (err) {
    // Never print request headers or the SDK's full error object.
    console.error("Narration failed", err.statusCode ?? err.code ?? err.name, err.body?.detail?.status ?? "");
    process.exitCode = 1;
  }
}
