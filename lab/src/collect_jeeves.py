"""Collect multi-provider dataset for 'jeeves' and 'ok, jeeves' (shits & giggles edition!).

Uses:
  - Piper (100 LibriTTS-R speakers + 2 UK voices — Jeeves NEEDS British accents!)
  - Edge TTS (35 global English voices)
  - macOS `say` (11 voices)
  - OpenAI gpt-4o-mini-tts (11 voices + British/whisper/casual styles)
  - OpenAI Realtime GA (`gpt-realtime`) (held-out test)
  - Cloudflare Workers AI `@cf/deepgram/aura-2-en` (16 voices)
  - Gemini 2.5 Flash TTS (16 voices)

Writes to data/manifest_jeeves.jsonl so it can run safely in parallel with iterate training.
"""

from __future__ import annotations

import asyncio
import base64
import json
import os
import random
import re
import subprocess
import tempfile
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from typing import Dict, List, Optional

import numpy as np
import requests

from collect_data import (
    CF_AURA_TEST,
    CF_AURA_TRAIN,
    DATA_DIR,
    EDGE_VOICES,
    MACOS_VOICES,
    OPENAI_VOICES_TEST,
    OPENAI_VOICES_TRAIN,
    PIPER_VOICES,
    SAMPLE_RATE,
    _edge_synth_one,
    convert_to_wav16k,
    ensure_piper_voice,
    write_pcm16_wav,
)
from collect_premium import GEMINI_VOICES, _realtime_ga_say

MANIFEST_JEEVES = DATA_DIR / "manifest_jeeves.jsonl"

POS_JEEVES_SOLO = ["Jeeves.", "Jeeves!", "Jeeves?", "Jeeves"]

POS_JEEVES_CMD = [
    "Jeeves, turn on the lights.",
    "Jeeves, what time is it?",
    "Jeeves, set a timer for five minutes.",
    "Jeeves, what's the weather today?",
    "Jeeves, play some music.",
    "Jeeves, stop.",
    "Jeeves, tell me a joke.",
    "Jeeves, pour me a cup of tea.",
    "Jeeves, what's on my calendar?",
    "Jeeves, dim the living room lights.",
    "Jeeves, remind me to call Mom at six.",
    "Jeeves turn on the lights.",
    "Jeeves what's the weather?",
    "Jeeves play jazz.",
    "Jeeves check my email.",
    "Jeeves good morning.",
]

POS_OK_JEEVES_SOLO = [
    "Okay, Jeeves.",
    "OK, Jeeves.",
    "Okay Jeeves.",
    "OK Jeeves!",
    "Okay, Jeeves?",
]

POS_OK_JEEVES_CMD = [
    "Okay, Jeeves, turn on the lights.",
    "Okay, Jeeves, what time is it?",
    "OK Jeeves, set a timer for five minutes.",
    "Okay Jeeves, what's the weather today?",
    "Okay, Jeeves, play some music.",
    "OK, Jeeves, remind me in an hour.",
    "Okay, Jeeves, stop the timer.",
    "OK Jeeves what's on my calendar?",
]

NEG_MID_SENTENCE_JEEVES = [
    "Ask Jeeves was an old search engine from the nineties.",
    "I love reading Jeeves and Wooster stories before bed.",
    "My imaginary butler Jeeves always knows what to do.",
    "He reminds me of Jeeves from the Wodehouse novels.",
    "Let's watch an episode of Jeeves and Wooster tonight.",
    "Do you remember the website Ask Jeeves?",
    "We used to search everything on Ask Jeeves back then.",
    "Stephen Fry played Jeeves so brilliantly on television.",
    "Okay, let's ask Jeeves about that later.",
    "Wait, was that character named Jeeves or Jarvis?",
    "She named her robot vacuum Jeeves last summer.",
    "Everyone calls him Jeeves because he's so polite.",
]

NEG_CONFUSABLE_JEEVES = [
    "Jeans.",
    "Genes.",
    "Leaves.",
    "Sleeves.",
    "Believes.",
    "Achieves.",
    "Receives.",
    "Thieves.",
    "Cheese.",
    "Please.",
    "Freeze.",
    "Breeze.",
    "Keys.",
    "Jarvis.",
    "Jarvis, turn on the lights.",
    "Jarvis, what's the weather?",
    "Jesus.",
    "Steve, turn on the lights.",
    "Chief, what time is it?",
    "Leaves are falling from the trees.",
    "Roll up your sleeves and get to work.",
    "She believes we can finish today.",
    "Please pass the cheese and crackers.",
    "Okay, please turn on the lights.",
    "Okay, Jarvis, what time is it?",
    "Okay, cheese sounds great.",
    "Okay, Steve, see you tomorrow.",
    "Okay, leave it on the table.",
]


def append_j(records: List[Dict]) -> None:
    MANIFEST_JEEVES.parent.mkdir(parents=True, exist_ok=True)
    with MANIFEST_JEEVES.open("a", encoding="utf-8") as f:
        for r in records:
            f.write(json.dumps(r) + "\n")


def load_seen_j() -> set:
    if not MANIFEST_JEEVES.exists():
        return set()
    return {json.loads(l)["path"] for l in MANIFEST_JEEVES.read_text(encoding="utf-8").splitlines() if l.strip()}


def collect_piper_j(seen: set, n_speakers: int = 100) -> None:
    from piper import PiperVoice, SynthesisConfig

    rng = random.Random(707)
    onnx_path = ensure_piper_voice(*PIPER_VOICES[0])
    voice = PiperVoice.load(str(onnx_path))
    sids = list(range(voice.config.num_speakers))
    rng.shuffle(sids)
    chosen = sids[:n_speakers]
    n_train = int(n_speakers * 0.78)
    n_val = int(n_speakers * 0.12)

    def synth_one(v, text, out_path, sid, ls):
        cfg = SynthesisConfig(speaker_id=sid, length_scale=ls, noise_scale=0.667, noise_w_scale=0.8)
        chunks, sr = [], v.config.sample_rate
        for ch in v.synthesize(text, syn_config=cfg):
            chunks.append(ch.audio_int16_array)
            sr = ch.sample_rate
        return write_pcm16_wav(np.concatenate(chunks), sr, out_path) if chunks else 0.0

    records: List[Dict] = []
    for idx, sid in enumerate(chosen):
        split = "train" if idx < n_train else ("val" if idx < n_train + n_val else "test")
        tasks = [
            ("pos_jeeves_solo", rng.choice(POS_JEEVES_SOLO), rng.uniform(0.85, 1.15)),
            ("pos_jeeves_cmd", rng.choice(POS_JEEVES_CMD), rng.uniform(0.88, 1.15)),
            ("pos_jeeves_cmd", rng.choice(POS_JEEVES_CMD), rng.uniform(0.88, 1.15)),
            ("pos_ok_jeeves_solo", rng.choice(POS_OK_JEEVES_SOLO), rng.uniform(0.88, 1.15)),
            ("pos_ok_jeeves_cmd", rng.choice(POS_OK_JEEVES_CMD), rng.uniform(0.88, 1.15)),
            ("neg_mid_sentence_jeeves", rng.choice(NEG_MID_SENTENCE_JEEVES), rng.uniform(0.88, 1.15)),
            ("neg_confusable_jeeves", rng.choice(NEG_CONFUSABLE_JEEVES), rng.uniform(0.88, 1.15)),
            ("neg_confusable_jeeves", rng.choice(NEG_CONFUSABLE_JEEVES), rng.uniform(0.88, 1.15)),
        ]
        for ti, (cat, text, ls) in enumerate(tasks):
            rel = f"audio/jeeves_piper/{cat}/s{sid:03d}_{ti}.wav"
            if rel in seen:
                continue
            dur = synth_one(voice, text, DATA_DIR / rel, sid, ls)
            if dur > 0.15:
                records.append({"path": rel, "split": split, "category": cat, "text": text,
                                "provider": "piper", "voice": f"libritts_s{sid}", "accent": "en-US",
                                "style": f"len={ls:.2f}", "duration_s": round(dur, 3)})
    # UK Piper voices
    for vname, ourl, jurl in PIPER_VOICES[1:]:
        v = PiperVoice.load(str(ensure_piper_voice(vname, ourl, jurl)))
        split = "train" if "alba" in vname else "test"
        uk = (
            [("pos_jeeves_solo", t, 1.0) for t in POS_JEEVES_SOLO]
            + [("pos_jeeves_cmd", t, 1.0) for t in POS_JEEVES_CMD[:8]]
            + [("pos_ok_jeeves_solo", t, 1.0) for t in POS_OK_JEEVES_SOLO]
            + [("pos_ok_jeeves_cmd", t, 1.0) for t in POS_OK_JEEVES_CMD[:6]]
            + [("neg_mid_sentence_jeeves", t, 1.0) for t in NEG_MID_SENTENCE_JEEVES[:6]]
            + [("neg_confusable_jeeves", t, 1.0) for t in NEG_CONFUSABLE_JEEVES[:8]]
        )
        for ti, (cat, text, ls) in enumerate(uk):
            rel = f"audio/jeeves_piper/{cat}/{vname}_{ti}.wav"
            if rel in seen:
                continue
            dur = synth_one(v, text, DATA_DIR / rel, None, ls)
            if dur > 0.15:
                records.append({"path": rel, "split": split, "category": cat, "text": text,
                                "provider": "piper", "voice": vname, "accent": "en-GB",
                                "style": "uk", "duration_s": round(dur, 3)})
    append_j(records)
    seen.update(r["path"] for r in records)
    print(f"[jeeves/piper] Done ({len(records)} clips).", flush=True)


def collect_edge_j(seen: set) -> None:
    rng = random.Random(708)
    jobs = []
    for voice, accent, split in EDGE_VOICES:
        items = [
            ("pos_jeeves_solo", rng.choice(POS_JEEVES_SOLO), "+0%"),
            ("pos_jeeves_cmd", rng.choice(POS_JEEVES_CMD), "+0%"),
            ("pos_jeeves_cmd", rng.choice(POS_JEEVES_CMD), rng.choice(["-10%", "+10%"])),
            ("pos_ok_jeeves_solo", rng.choice(POS_OK_JEEVES_SOLO), "+0%"),
            ("pos_ok_jeeves_cmd", rng.choice(POS_OK_JEEVES_CMD), "+0%"),
            ("neg_mid_sentence_jeeves", rng.choice(NEG_MID_SENTENCE_JEEVES), "+0%"),
            ("neg_confusable_jeeves", rng.choice(NEG_CONFUSABLE_JEEVES), "+0%"),
        ]
        for idx, (cat, text, rate) in enumerate(items):
            rel = f"audio/jeeves_edge/{cat}/{voice}_{idx}.wav"
            if rel not in seen:
                jobs.append((rel, split, cat, text, voice, accent, rate))

    async def runner():
        sem = asyncio.Semaphore(8)
        recs = []

        async def do_one(j):
            rel, split, cat, text, voice, accent, rate = j
            async with sem:
                dur = await _edge_synth_one(voice, text, rate, DATA_DIR / rel)
                if dur and dur > 0.15:
                    recs.append({"path": rel, "split": split, "category": cat, "text": text,
                                 "provider": "edge_tts", "voice": voice, "accent": accent,
                                 "style": f"rate={rate}", "duration_s": round(dur, 3)})

        await asyncio.gather(*(do_one(j) for j in jobs))
        append_j(recs)
        seen.update(r["path"] for r in recs)
        print(f"[jeeves/edge] Done ({len(recs)} clips).", flush=True)

    asyncio.run(runner())


def collect_openai_j(seen: set) -> None:
    api_key = os.environ.get("OPENAI_API_KEY", "").strip()
    if not api_key:
        return
    rng = random.Random(709)
    jobs = []
    for split, vlist in [("train", OPENAI_VOICES_TRAIN), ("test", OPENAI_VOICES_TEST)]:
        for voice, accent, style in vlist:
            items = [
                ("pos_jeeves_solo", rng.choice(POS_JEEVES_SOLO)),
                ("pos_jeeves_cmd", rng.choice(POS_JEEVES_CMD)),
                ("pos_jeeves_cmd", rng.choice(POS_JEEVES_CMD)),
                ("pos_ok_jeeves_solo", rng.choice(POS_OK_JEEVES_SOLO)),
                ("pos_ok_jeeves_cmd", rng.choice(POS_OK_JEEVES_CMD)),
                ("neg_mid_sentence_jeeves", rng.choice(NEG_MID_SENTENCE_JEEVES)),
                ("neg_confusable_jeeves", rng.choice(NEG_CONFUSABLE_JEEVES)),
            ]
            for idx, (cat, text) in enumerate(items):
                rel = f"audio/jeeves_openai/{cat}/{voice}_{idx}.wav"
                if rel not in seen:
                    jobs.append((rel, split, cat, text, voice, accent, style))

    def do_one(j):
        rel, split, cat, text, voice, accent, style = j
        resp = requests.post(
            "https://api.openai.com/v1/audio/speech",
            headers={"Authorization": f"Bearer {api_key}", "Content-Type": "application/json"},
            json={"model": "gpt-4o-mini-tts", "voice": voice, "input": text, "instructions": style, "response_format": "wav"},
            timeout=30,
        )
        if resp.status_code != 200:
            return None
        with tempfile.NamedTemporaryFile(suffix=".wav", delete=False) as tf:
            tmp = Path(tf.name)
            tf.write(resp.content)
        try:
            dur = convert_to_wav16k(tmp, DATA_DIR / rel)
            if dur and dur > 0.15:
                return {"path": rel, "split": split, "category": cat, "text": text,
                        "provider": "openai_tts", "voice": voice, "accent": accent,
                        "style": style[:40], "duration_s": round(dur, 3)}
        finally:
            tmp.unlink(missing_ok=True)
        return None

    with ThreadPoolExecutor(max_workers=6) as ex:
        recs = [r for r in ex.map(do_one, jobs) if r]
    append_j(recs)
    seen.update(r["path"] for r in recs)
    print(f"[jeeves/openai_tts] Done ({len(recs)} clips).", flush=True)


def collect_gemini_j(seen: set) -> None:
    api_key = os.environ.get("GEMINI_API_KEY", "").strip()
    if not api_key:
        return
    rng = random.Random(710)
    jobs = []
    for voice, accent, split, style in GEMINI_VOICES:
        items = [
            ("pos_jeeves_solo", rng.choice(POS_JEEVES_SOLO)),
            ("pos_jeeves_cmd", rng.choice(POS_JEEVES_CMD)),
            ("pos_ok_jeeves_solo", rng.choice(POS_OK_JEEVES_SOLO)),
            ("pos_ok_jeeves_cmd", rng.choice(POS_OK_JEEVES_CMD)),
            ("neg_mid_sentence_jeeves", rng.choice(NEG_MID_SENTENCE_JEEVES)),
            ("neg_confusable_jeeves", rng.choice(NEG_CONFUSABLE_JEEVES)),
        ]
        for idx, (cat, text) in enumerate(items):
            rel = f"audio/jeeves_gemini/{cat}/{voice}_{idx}.wav"
            if rel not in seen:
                jobs.append((rel, split, cat, text, voice, accent, style))

    url = f"https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash-preview-tts:generateContent?key={api_key}"

    def do_one(j):
        rel, split, cat, text, voice, accent, style = j
        payload = {
            "contents": [{"parts": [{"text": f"{style}: {text}"}]}],
            "generationConfig": {
                "responseModalities": ["AUDIO"],
                "speechConfig": {"voiceConfig": {"prebuiltVoiceConfig": {"voiceName": voice}}},
            },
        }
        for attempt in range(3):
            try:
                resp = requests.post(url, json=payload, timeout=45)
                if resp.status_code == 429:
                    time.sleep(3.0 * (attempt + 1))
                    continue
                if resp.status_code != 200:
                    return None
                part = resp.json()["candidates"][0]["content"]["parts"][0]["inlineData"]
                raw = base64.b64decode(part["data"])
                sr = 24000
                mime = part.get("mimeType", "")
                if "rate=" in mime:
                    try:
                        sr = int(mime.split("rate=")[1].split(";")[0])
                    except ValueError:
                        pass
                if len(raw) % 2 != 0:
                    raw = raw[:-1]
                dur = write_pcm16_wav(np.frombuffer(raw, dtype="<i2"), sr, DATA_DIR / rel)
                if dur > 0.15:
                    return {"path": rel, "split": split, "category": cat, "text": text,
                            "provider": "gemini_tts", "voice": voice, "accent": accent,
                            "style": style[:40], "duration_s": round(dur, 3)}
            except Exception:
                time.sleep(1.0)
        return None

    with ThreadPoolExecutor(max_workers=4) as ex:
        recs = [r for r in ex.map(do_one, jobs) if r]
    append_j(recs)
    seen.update(r["path"] for r in recs)
    print(f"[jeeves/gemini] Done ({len(recs)} clips).", flush=True)


def collect_realtime_j(seen: set) -> None:
    api_key = os.environ.get("OPENAI_API_KEY", "").strip()
    if not api_key:
        return
    rt_jobs = [
        ("pos_jeeves_solo", "Jeeves.", "alloy"),
        ("pos_jeeves_solo", "Jeeves?", "ash"),
        ("pos_jeeves_cmd", "Jeeves, turn on the lights.", "coral"),
        ("pos_jeeves_cmd", "Jeeves, what's the weather today?", "echo"),
        ("pos_jeeves_cmd", "Jeeves, pour me a cup of tea.", "sage"),
        ("pos_jeeves_cmd", "Jeeves, play some jazz.", "verse"),
        ("pos_ok_jeeves_solo", "Okay, Jeeves.", "alloy"),
        ("pos_ok_jeeves_cmd", "Okay, Jeeves, turn on the lights.", "coral"),
        ("pos_ok_jeeves_cmd", "OK Jeeves, what time is it?", "sage"),
        ("pos_ok_jeeves_cmd", "Okay, Jeeves, set a timer.", "marin"),
        ("neg_mid_sentence_jeeves", "Ask Jeeves was an old search engine.", "alloy"),
        ("neg_mid_sentence_jeeves", "I love reading Jeeves and Wooster stories.", "coral"),
        ("neg_confusable_jeeves", "Jarvis, turn on the lights.", "echo"),
        ("neg_confusable_jeeves", "Please pass the cheese.", "sage"),
    ]
    todo = [(f"audio/jeeves_realtime/{cat}/{v}_{i}.wav", cat, txt, v)
            for i, (cat, txt, v) in enumerate(rt_jobs)
            if f"audio/jeeves_realtime/{cat}/{v}_{i}.wav" not in seen]

    async def runner():
        recs = []
        sem = asyncio.Semaphore(3)

        async def do_one(item):
            rel, cat, txt, v = item
            async with sem:
                pcm24 = await _realtime_ga_say(api_key, v, txt)
                if pcm24 is not None and len(pcm24) > 2400:
                    dur = write_pcm16_wav(pcm24, 24000, DATA_DIR / rel)
                    if dur > 0.15:
                        recs.append({"path": rel, "split": "test", "category": cat, "text": txt,
                                     "provider": "openai_realtime", "voice": v, "accent": "en-US",
                                     "style": "gpt-realtime", "duration_s": round(dur, 3)})

        await asyncio.gather(*(do_one(x) for x in todo))
        append_j(recs)
        seen.update(r["path"] for r in recs)
        print(f"[jeeves/realtime] Done ({len(recs)} clips).", flush=True)

    asyncio.run(runner())


def main() -> None:
    seen = load_seen_j()
    print(f"Collecting Jeeves dataset (existing={len(seen)})...", flush=True)
    collect_piper_j(seen, n_speakers=100)
    collect_edge_j(seen)
    collect_openai_j(seen)
    collect_gemini_j(seen)
    collect_realtime_j(seen)
    print(f"Jeeves collection complete! Total jeeves entries: {len(load_seen_j())}", flush=True)


if __name__ == "__main__":
    main()
