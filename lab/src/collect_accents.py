"""Collect targeted non-US accent & fluent command-start training clips for 'iterate' & 'ok, iterate'.

Directly addresses Round 2 error analysis (en-GB crisp /t/, en-IN, en-AU, en-KE/NG, fast no-pause commands).
Writes to data/manifest_accents.jsonl (all split='train').
"""

from __future__ import annotations

import base64
import json
import os
import random
import tempfile
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from typing import Dict, List

import numpy as np
import requests

from collect_data import (
    DATA_DIR,
    NEG_CONFUSABLE,
    NEG_MID_SENTENCE_ITERATE,
    POS_ITERATE_CMD,
    POS_ITERATE_SOLO,
    POS_OK_ITERATE_CMD,
    POS_OK_ITERATE_SOLO,
    SAMPLE_RATE,
    convert_to_wav16k,
    ensure_piper_voice,
    write_pcm16_wav,
)

MANIFEST_ACCENTS = DATA_DIR / "manifest_accents.jsonl"

UK_PIPER_TRAIN = [
    (
        "en_GB-alan-medium",
        "https://huggingface.co/rhasspy/piper-voices/resolve/v1.0.0/en/en_GB/alan/medium/en_GB-alan-medium.onnx",
        "https://huggingface.co/rhasspy/piper-voices/resolve/v1.0.0/en/en_GB/alan/medium/en_GB-alan-medium.onnx.json",
    ),
    (
        "en_GB-cori-medium",
        "https://huggingface.co/rhasspy/piper-voices/resolve/v1.0.0/en/en_GB/cori/medium/en_GB-cori-medium.onnx",
        "https://huggingface.co/rhasspy/piper-voices/resolve/v1.0.0/en/en_GB/cori/medium/en_GB-cori-medium.onnx.json",
    ),
    (
        "en_GB-jenny_dioco-medium",
        "https://huggingface.co/rhasspy/piper-voices/resolve/v1.0.0/en/en_GB/jenny_dioco/medium/en_GB-jenny_dioco-medium.onnx",
        "https://huggingface.co/rhasspy/piper-voices/resolve/v1.0.0/en/en_GB/jenny_dioco/medium/en_GB-jenny_dioco-medium.onnx.json",
    ),
]

ACCENT_STYLES = [
    ("en-GB", "Speak with a crisp British English accent, clearly pronouncing the T in iterate"),
    ("en-GB", "Speak with a Northern English accent, briskly"),
    ("en-GB", "Speak with a Scottish accent, conversational"),
    ("en-AU", "Speak with a natural Australian accent, relaxed"),
    ("en-IN", "Speak with a clear Indian English accent, slightly fast"),
    ("en-KE", "Speak with an East African Kenyan English accent, clear and rhythmic"),
    ("en-NG", "Speak with a Nigerian English accent, clear and confident"),
    ("en-US", "Speak quickly with no pause between words, like a hurried smart-home command"),
    ("en-US", "Whisper softly as if speaking late at night"),
]


def append_a(recs: List[Dict]) -> None:
    MANIFEST_ACCENTS.parent.mkdir(parents=True, exist_ok=True)
    with MANIFEST_ACCENTS.open("a", encoding="utf-8") as f:
        for r in recs:
            f.write(json.dumps(r) + "\n")


def load_seen() -> set:
    if not MANIFEST_ACCENTS.exists():
        return set()
    return {json.loads(l)["path"] for l in MANIFEST_ACCENTS.read_text(encoding="utf-8").splitlines() if l.strip()}


def collect_uk_piper(seen: set) -> None:
    from piper import PiperVoice, SynthesisConfig

    recs: List[Dict] = []
    for vname, ourl, jurl in UK_PIPER_TRAIN:
        vp = ensure_piper_voice(vname, ourl, jurl)
        v = PiperVoice.load(str(vp))
        tasks = (
            [("pos_iterate_solo", t, ls) for t in POS_ITERATE_SOLO for ls in (0.88, 1.0, 1.12)]
            + [("pos_iterate_cmd", t, ls) for t in POS_ITERATE_CMD[:16] for ls in (0.92, 1.05)]
            + [("pos_ok_iterate_solo", t, ls) for t in POS_OK_ITERATE_SOLO for ls in (0.92, 1.08)]
            + [("pos_ok_iterate_cmd", t, 1.0) for t in POS_OK_ITERATE_CMD]
            + [("neg_mid_sentence_iterate", t, 1.0) for t in NEG_MID_SENTENCE_ITERATE[:12]]
            + [("neg_confusable", t, 1.0) for t in NEG_CONFUSABLE[:10]]
        )
        for ti, (cat, text, ls) in enumerate(tasks):
            rel = f"audio/accents_piper/{cat}/{vname}_{ti}.wav"
            if rel in seen:
                continue
            cfg = SynthesisConfig(length_scale=ls, noise_scale=0.667, noise_w_scale=0.8)
            chunks, sr = [], v.config.sample_rate
            for ch in v.synthesize(text, syn_config=cfg):
                chunks.append(ch.audio_int16_array)
                sr = ch.sample_rate
            if chunks:
                dur = write_pcm16_wav(np.concatenate(chunks), sr, DATA_DIR / rel)
                if dur > 0.15:
                    recs.append({"path": rel, "split": "train", "category": cat, "text": text,
                                 "provider": "piper", "voice": vname, "accent": "en-GB",
                                 "style": f"uk/len={ls:.2f}", "duration_s": round(dur, 3)})
    append_a(recs)
    seen.update(r["path"] for r in recs)
    print(f"[accents/uk_piper] Done ({len(recs)} clips).", flush=True)


def collect_openai_accents(seen: set) -> None:
    api_key = os.environ.get("OPENAI_API_KEY", "").strip()
    if not api_key:
        return
    rng = random.Random(808)
    train_voices = ["alloy", "ash", "coral", "echo", "fable", "onyx"]
    jobs = []
    for vi, voice in enumerate(train_voices):
        for si, (accent, style) in enumerate(ACCENT_STYLES):
            if (vi + si) % 2 != 0:
                continue
            items = [
                ("pos_iterate_solo", rng.choice(POS_ITERATE_SOLO)),
                ("pos_iterate_cmd", rng.choice(POS_ITERATE_CMD)),
                ("pos_iterate_cmd", rng.choice(POS_ITERATE_CMD[15:])),  # no-comma fluent commands!
                ("pos_ok_iterate_cmd", rng.choice(POS_OK_ITERATE_CMD)),
                ("neg_mid_sentence_iterate", rng.choice(NEG_MID_SENTENCE_ITERATE)),
            ]
            for ti, (cat, text) in enumerate(items):
                rel = f"audio/accents_openai/{cat}/{voice}_s{si}_{ti}.wav"
                if rel not in seen:
                    jobs.append((rel, cat, text, voice, accent, style))

    def do_one(j):
        rel, cat, text, voice, accent, style = j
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
                return {"path": rel, "split": "train", "category": cat, "text": text,
                        "provider": "openai_tts", "voice": voice, "accent": accent,
                        "style": style[:40], "duration_s": round(dur, 3)}
        finally:
            tmp.unlink(missing_ok=True)
        return None

    with ThreadPoolExecutor(max_workers=6) as ex:
        recs = [r for r in ex.map(do_one, jobs) if r]
    append_a(recs)
    seen.update(r["path"] for r in recs)
    print(f"[accents/openai] Done ({len(recs)} clips).", flush=True)


def collect_gemini_accents(seen: set) -> None:
    api_key = os.environ.get("GEMINI_API_KEY", "").strip()
    if not api_key:
        return
    rng = random.Random(809)
    train_voices = ["Zephyr", "Puck", "Charon", "Kore", "Fenrir", "Leda", "Orus", "Aoede"]
    jobs = []
    for vi, voice in enumerate(train_voices):
        accent, style = ACCENT_STYLES[vi % len(ACCENT_STYLES)]
        items = [
            ("pos_iterate_solo", rng.choice(POS_ITERATE_SOLO)),
            ("pos_iterate_cmd", rng.choice(POS_ITERATE_CMD)),
            ("pos_iterate_cmd", rng.choice(POS_ITERATE_CMD[15:])),
            ("pos_ok_iterate_solo", rng.choice(POS_OK_ITERATE_SOLO)),
            ("pos_ok_iterate_cmd", rng.choice(POS_OK_ITERATE_CMD)),
            ("neg_mid_sentence_iterate", rng.choice(NEG_MID_SENTENCE_ITERATE)),
        ]
        for ti, (cat, text) in enumerate(items):
            rel = f"audio/accents_gemini/{cat}/{voice}_{ti}.wav"
            if rel not in seen:
                jobs.append((rel, cat, text, voice, accent, style))

    url = f"https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash-preview-tts:generateContent?key={api_key}"

    def do_one(j):
        rel, cat, text, voice, accent, style = j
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
                    return {"path": rel, "split": "train", "category": cat, "text": text,
                            "provider": "gemini_tts", "voice": voice, "accent": accent,
                            "style": style[:40], "duration_s": round(dur, 3)}
            except Exception:
                time.sleep(1.0)
        return None

    with ThreadPoolExecutor(max_workers=4) as ex:
        recs = [r for r in ex.map(do_one, jobs) if r]
    append_a(recs)
    seen.update(r["path"] for r in recs)
    print(f"[accents/gemini] Done ({len(recs)} clips).", flush=True)


def main() -> None:
    seen = load_seen()
    collect_uk_piper(seen)
    collect_openai_accents(seen)
    collect_gemini_accents(seen)
    print(f"Accent collection complete! Total entries: {len(load_seen())}", flush=True)


if __name__ == "__main__":
    main()
