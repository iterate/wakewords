"""Generate only synthetic script lines. Keep the original receipts and voice splits."""
import argparse
import base64
from datetime import datetime, timezone
import hashlib
import io
import json
import os
import random
import time

import numpy as np
import requests
import soundfile as sf
from scipy.signal import resample_poly

from corpus import BASE, DATA, RATE, WORDS, Writer, active, pcm, seed_for, space_budget
from prompts import COMMAND, CONTEXT

MODEL = "gemini-3.8-flash-tts"
VOICES = """Zephyr Puck Charon Kore Fenrir Leda Orus Aoede Callirrhoe Autonoe
Enceladus Iapetus Umbriel Algieba Despina Erinome Algenib Rasalgethi Laomedeia Achernar
Alnilam Schedar Gacrux Pulcherrima Achird Zubenelgenubi Vindemiatrix Sadachbia Sadaltager Sulafat""".split()
ACCENTS = ["Scottish", "Irish", "southern English", "northern English", "Australian",
           "Indian English", "New Zealand", "South African English", "Nigerian English",
           "Welsh", "Canadian", "southern American", "Midwestern American",
           "Singaporean English", "Jamaican English"]
STYLES = ["at a conversational pace", "warmly and quickly", "as if calling across the room",
          "softly and clearly", "casually", "at a measured pace"]
ALT = {"bimpse": "Bimps", "nooles": "Noolz", "bifbof": "Biffboff", "naptu": "Nap-too"}


def script(voice, split, i):
    for w, word in enumerate(WORDS):
        spec = BASE[word]
        rng = random.Random(seed_for("gemini-3.8/" + voice + "/" + word))
        near = spec["near"] if split == "train" else spec["probe"][int(split == "test")::2]
        for j, kind in enumerate(["solo", "solo", "cmd", "mid", "near"]):
            accent = ACCENTS[(i + w * 3 + j * 7) % len(ACCENTS)]
            pace = STYLES[(i + w + j) % len(STYLES)]
            alt = (i + j) % 2
            name = ALT.get(word, spec["text"]) if alt else spec["text"]
            if word == "pibler":
                name = "Pie-bler" if alt else "Pibbler"
            if kind == "solo":
                text = name + rng.choice(".!?")
            elif kind == "cmd":
                text = name + ", " + rng.choice(COMMAND[split])
            elif kind == "mid":
                text = rng.choice(CONTEXT[split]).format(name)
            else:
                text = rng.choice(near) + rng.choice(".!?")
            style = f"Use a natural {accent} accent. Speak {pace}. Say only the supplied words."
            if kind == "cmd":
                style += " Pause briefly at the comma."
            yield dict(model=MODEL, voice=voice, split=split, word=word, kind=kind, text=text,
                       style=style, accent=accent)


def utc():
    return datetime.now(timezone.utc).isoformat()


def cost(start, usage):
    # Standard list prices per token in billionths of a dollar.
    # https://ai.google.dev/gemini-api/docs/pricing#gemini-3.8-flash-tts
    return (1 if start[:10] < "2027-01-01" else 2) * (
        500 * usage.get("promptTokenCount", 0) + 9000 * usage.get("candidatesTokenCount", 0))


class Session:
    def __init__(self, limit, log):
        self.path = DATA / "tts" / MODEL
        self.path.mkdir(parents=True, exist_ok=True)
        self.ledger = self.path / "usage.jsonl"
        self.spent = sum(json.loads(line)["nanoUsd"] for line in self.ledger.read_text().splitlines()) \
            if self.ledger.exists() else 0
        self.limit = round(limit * 1e9)
        self.log = log
        self.http = requests.Session()

    def fetch(self, row):
        key = hashlib.sha256(json.dumps(row, sort_keys=True).encode()).hexdigest()
        path = self.path / (key + ".wav")
        if path.exists():
            return path.read_bytes()
        for attempt in range(4):
            space_budget(self.path, 2 << 20)
            if self.spent + 5_000_000 > self.limit:
                raise RuntimeError("API budget reached. Cached results remain reusable.")
            start = utc()
            try:
                response = self.http.post(
                    "https://generativelanguage.googleapis.com/v1beta/models/" + MODEL + ":generateContent",
                    headers={"x-goog-api-key": os.environ["GEMINI_API_KEY"]},
                    json={"contents": [{"parts": [{"text": row["text"],
                          "speechMetadata": {"style": row["style"]}}]}],
                          "generationConfig": {"responseModalities": ["AUDIO"],
                          "speechConfig": {"voiceConfig": {"prebuiltVoiceConfig": {"voiceName": row["voice"]}}}}},
                    allow_redirects=False, timeout=60,
                )
                status = response.status_code
                result = response.json() if response.ok else {}
            except (requests.RequestException, ValueError):
                result, status = {}, 0
            usage = result.get("usageMetadata", {})
            price = cost(start, usage)
            self.spent += price
            self.log["apiCostUsd"] = round(self.log["apiCostUsd"] + price / 1e9, 9)
            audio = next((p["inlineData"] for c in result.get("candidates", [])
                          for p in c.get("content", {}).get("parts", []) if "inlineData" in p), None)
            data = base64.b64decode(audio["data"]) if audio else b""
            receipt = dict(row, start=start, end=utc(), status=status, version=result.get("modelVersion"),
                           key=key, sha256=hashlib.sha256(data).hexdigest() if data else None,
                           usage=usage, nanoUsd=price)
            with self.ledger.open("a") as out:
                out.write(json.dumps(receipt) + "\n")
            if data:
                if not usage or data[:4] != b"RIFF":
                    raise RuntimeError("Missing receipt or unexpected audio format")
                temp = path.with_suffix(".part")
                temp.write_bytes(data)
                temp.replace(path)
                return data
            print("No audio", status, row["voice"], row["word"], flush=True)
            if status in (401, 403, 400, 404):
                raise RuntimeError("Provider rejected the request")
            if status == 200:
                return None
            time.sleep((10 if status == 429 else 2) * 2**attempt)
        raise RuntimeError("Provider unavailable. Resume from cache.")


def boundary(x, start, stop):
    # With no word timestamps, only use commands with an unambiguous gap.
    rms = np.mean(x[start:stop].astype(np.float32).reshape(-1, 160) ** 2, axis=1)
    silent = rms < rms.max() * 0.0005
    gaps = np.flatnonzero(np.diff(np.r_[0, silent, 0])).reshape(-1, 2)
    for a, b in gaps:
        if 20 <= a < 119 and b - a >= 10 and len(rms) - b >= 20:
            return start + 160 * int(a)
    return -1


def generate(args, log):
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--budget-usd", type=float, required=True, help="Cumulative standard list price limit")
    p.add_argument("--limit", type=int, default=len(VOICES))
    opts = p.parse_args(args)
    session = Session(opts.budget_usd, log)
    for i, voice in enumerate(VOICES[:opts.limit]):
        split = "train" if i < 20 else "dev" if i < 25 else "test"
        speaker = "gemini/" + voice
        writer = Writer(f"synth/gemini-{voice}")
        if writer.done.exists():
            continue
        accepted = 0
        with writer as out:
            for row in script(voice, split, i):
                data = session.fetch(row)
                if data is None:
                    continue
                audio, sr = sf.read(io.BytesIO(data), dtype="float32")
                x = pcm(resample_poly(audio, RATE, sr))
                try:
                    start, stop = active(x)
                except ValueError:
                    continue
                end = stop if row["kind"] == "solo" else -1
                if row["kind"] == "cmd":
                    end = boundary(x, start, stop)
                if row["kind"] in ("solo", "cmd") and not 2000 < end - start < 19200:
                    continue
                out.add(x, **row, engine="gemini", speaker=speaker, end=end, start=start, stop=stop, phones="")
                accepted += 1
            if accepted == 0:
                raise RuntimeError(f"No usable samples from {voice}")
        print(speaker, split, accepted, session.spent / 1e9, flush=True)
