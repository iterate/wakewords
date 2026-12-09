"""Collect a rich, diverse British English (crisp un-flapped /t/) dataset for
'iterate' and 'ok, iterate' — positives, mid-sentence negatives, and confusables.

Writes to data/manifest_british_t.jsonl with strict speaker/voice splits across
train / val / test so British /t/ recall is measured honestly on unseen UK speakers.
"""

from __future__ import annotations

import asyncio
import base64
import json
import os
import subprocess
import tempfile
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from typing import Dict, List, Tuple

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
    write_pcm16_wav,
)

MANIFEST_UK = DATA_DIR / "manifest_british_t.jsonl"

UK_SOLO = [
    "Iterate.",
    "Iterate!",
    "Iterate?",
    "Iterate",
]

UK_CMD = [
    "Iterate, turn on the lights.",
    "Iterate turn on the lights.",
    "Iterate, what time is it?",
    "Iterate what time is it?",
    "Iterate, set a timer for five minutes.",
    "Iterate set a timer for five minutes.",
    "Iterate, what's the weather in London?",
    "Iterate read the news.",
    "Iterate, play some music.",
    "Iterate play some music.",
    "Iterate, stop.",
    "Iterate stop.",
    "Iterate, tell me a joke.",
    "Iterate, remind me to call Mum.",
    "Iterate, turn off the kitchen lights.",
    "Iterate, add milk to my shopping list.",
]

UK_OK_SOLO = [
    "Okay, iterate.",
    "OK, iterate.",
    "Okay iterate!",
    "OK iterate?",
]

UK_OK_CMD = [
    "Okay, iterate, turn on the lights.",
    "OK iterate, what time is it?",
    "Okay iterate, set a timer for five minutes.",
    "OK, iterate, play some music.",
    "Okay, iterate, what's the weather in London?",
    "OK iterate, stop the timer.",
    "Okay iterate read the news.",
    "OK, iterate, remind me in an hour.",
]

UK_MID_NEG = [
    "We need to iterate on this design before Friday.",
    "Let's iterate quickly until the prototype feels right.",
    "The team will iterate through every item in the list.",
    "If you iterate over the array you'll spot the bug.",
    "They plan to iterate twice more before the launch.",
    "Good engineers iterate based on user feedback.",
    "Can we iterate on the copy this afternoon?",
    "I'd rather iterate slowly than ship something broken.",
]

UK_CONF_NEG = [
    "Illiterate.",
    "Itinerary, please.",
    "At a rate of five per second.",
    "It's a rate limit issue.",
    "Hit a rate of sixty miles an hour.",
    "Interrogate the logs.",
    "Literal nonsense.",
    "Bitter eight o'clock coffee.",
]

# Edge TTS UK voices: strict speaker split across train / test (only active Edge en-GB voices)
EDGE_UK_VOICES: List[Tuple[str, str]] = [
    ("en-GB-SoniaNeural", "train"),
    ("en-GB-RyanNeural", "train"),
    ("en-GB-LibbyNeural", "train"),
    ("en-GB-ThomasNeural", "train"),
    ("en-GB-MaisieNeural", "test"),
]

# OpenAI gpt-4o-mini-tts UK instructions (explicit crisp British /t/)
OPENAI_UK_STYLES = [
    "Speak in natural British Received Pronunciation (RP). Pronounce 'iterate' with a crisp, clear British alveolar /t/ sound (IT-uh-rate), NOT an American flapped D sound.",
    "Speak in a natural modern London British accent, conversational and clear, with a crisp British /t/ in 'iterate'.",
    "Speak in a clear Northern English (Yorkshire/Manchester) British accent, crisp /t/ in 'iterate', brisk command.",
    "Speak in a natural Scottish British accent, clear /t/ in 'iterate', conversational.",
    "Speak in a quiet British English accent as if across a room, still articulating the British /t/ in 'iterate'.",
    "Speak quickly in a British English accent with no pause after 'iterate', clear British /t/.",
]

OPENAI_UK_VOICES: List[Tuple[str, str]] = [
    ("alloy", "train"),
    ("ash", "train"),
    ("ballad", "train"),
    ("coral", "train"),
    ("echo", "train"),
    ("fable", "train"),
    ("onyx", "train"),
    ("nova", "test"),
    ("sage", "test"),
    ("shimmer", "test"),
]

GEMINI_UK_VOICES: List[Tuple[str, str]] = [
    ("Kore", "train"),
    ("Puck", "train"),
    ("Charon", "train"),
    ("Fenrir", "train"),
    ("Aoede", "train"),
    ("Zephyr", "train"),
    ("Orus", "train"),
    ("Leda", "train"),
    ("Sulafat", "test"),
    ("Gacrux", "test"),
    ("Vindemiatrix", "test"),
]


def load_seen() -> set:
    if not MANIFEST_UK.exists():
        return set()
    return {json.loads(l)["path"] for l in MANIFEST_UK.read_text(encoding="utf-8").splitlines() if l.strip()}


def append_recs(recs: List[Dict]) -> None:
    if not recs:
        return
    MANIFEST_UK.parent.mkdir(parents=True, exist_ok=True)
    with MANIFEST_UK.open("a", encoding="utf-8") as f:
        for r in recs:
            f.write(json.dumps(r) + "\n")


async def _edge_synth_one(voice: str, rate: str, text: str, out_wav: Path) -> float:
    import edge_tts

    with tempfile.NamedTemporaryFile(suffix=".mp3", delete=False) as tf:
        mp3_path = Path(tf.name)
    try:
        comm = edge_tts.Communicate(text, voice=voice, rate=rate)
        await comm.save(str(mp3_path))
        return convert_to_wav16k(mp3_path, out_wav)
    finally:
        mp3_path.unlink(missing_ok=True)


def collect_edge_uk(seen: set) -> int:
    print("[british_t] Collecting Edge TTS en-GB (15 voices)...", flush=True)
    jobs: List[Tuple[str, str, str, str, str, Path]] = []
    for voice, split in EDGE_UK_VOICES:
        rates = ("-8%", "+0%", "+12%") if split == "train" else ("+0%",)
        # Positives
        for idx, text in enumerate(UK_SOLO):
            for r_i, rate in enumerate(rates):
                rel = f"audio/british_t/edge/{split}/pos_iterate_solo/{voice}_{idx}_r{r_i}.wav"
                if rel not in seen:
                    jobs.append(("pos_iterate_solo", voice, split, rate, text, DATA_DIR / rel))
        cmds = UK_CMD if split == "train" else UK_CMD[:8]
        for idx, text in enumerate(cmds):
            rate = rates[idx % len(rates)]
            rel = f"audio/british_t/edge/{split}/pos_iterate_cmd/{voice}_{idx}.wav"
            if rel not in seen:
                jobs.append(("pos_iterate_cmd", voice, split, rate, text, DATA_DIR / rel))
        for idx, text in enumerate(UK_OK_SOLO[:2]):
            rel = f"audio/british_t/edge/{split}/pos_ok_iterate_solo/{voice}_{idx}.wav"
            if rel not in seen:
                jobs.append(("pos_ok_iterate_solo", voice, split, "+0%", text, DATA_DIR / rel))
        for idx, text in enumerate(UK_OK_CMD[:4]):
            rel = f"audio/british_t/edge/{split}/pos_ok_iterate_cmd/{voice}_{idx}.wav"
            if rel not in seen:
                jobs.append(("pos_ok_iterate_cmd", voice, split, "+0%", text, DATA_DIR / rel))
        # British mid-sentence & confusable negatives
        for idx, text in enumerate(UK_MID_NEG[:4]):
            rel = f"audio/british_t/edge/{split}/neg_mid_sentence_iterate/{voice}_{idx}.wav"
            if rel not in seen:
                jobs.append(("neg_mid_sentence_iterate", voice, split, "+0%", text, DATA_DIR / rel))
        for idx, text in enumerate(UK_CONF_NEG[:3]):
            rel = f"audio/british_t/edge/{split}/neg_confusable/{voice}_{idx}.wav"
            if rel not in seen:
                jobs.append(("neg_confusable", voice, split, "+0%", text, DATA_DIR / rel))

    async def runner() -> List[Dict]:
        sem = asyncio.Semaphore(8)
        out: List[Dict] = []

        async def one(job):
            cat, voice, split, rate, text, dst = job
            if dst.exists() and dst.stat().st_size > 8000:
                dur = (dst.stat().st_size - 44) / (2.0 * SAMPLE_RATE)
                out.append({
                    "path": str(dst.relative_to(DATA_DIR)),
                    "category": cat,
                    "split": split,
                    "provider": "edge_tts",
                    "voice": voice,
                    "accent": "en-GB",
                    "text": text,
                    "duration_s": round(dur, 3),
                })
                return
            async with sem:
                for attempt in range(2):
                    try:
                        dur = await asyncio.wait_for(_edge_synth_one(voice, rate, text, dst), timeout=12.0)
                        if dur >= 0.25:
                            out.append({
                                "path": str(dst.relative_to(DATA_DIR)),
                                "category": cat,
                                "split": split,
                                "provider": "edge_tts",
                                "voice": voice,
                                "accent": "en-GB",
                                "text": text,
                                "duration_s": round(dur, 3),
                            })
                        return
                    except Exception:
                        await asyncio.sleep(0.5 * (attempt + 1))

        await asyncio.gather(*(one(j) for j in jobs))
        return out

    recs = asyncio.run(runner())
    append_recs(recs)
    print(f"[british_t] Edge TTS en-GB: +{len(recs)} clips", flush=True)
    return len(recs)


def collect_openai_uk(seen: set) -> int:
    api_key = os.environ.get("OPENAI_API_KEY", "").strip()
    if not api_key:
        print("[british_t] OPENAI_API_KEY missing; skipping OpenAI UK", flush=True)
        return 0
    print("[british_t] Collecting OpenAI gpt-4o-mini-tts crisp British /t/...", flush=True)
    jobs = []
    for v_idx, (voice, split) in enumerate(OPENAI_UK_VOICES):
        if split == "train":
            items = (
                [("pos_iterate_solo", t) for t in UK_SOLO[:3]]
                + [("pos_iterate_cmd", t) for t in UK_CMD[:8]]
                + [("pos_ok_iterate_solo", t) for t in UK_OK_SOLO[:2]]
                + [("pos_ok_iterate_cmd", t) for t in UK_OK_CMD[:3]]
                + [("neg_mid_sentence_iterate", t) for t in UK_MID_NEG[:3]]
                + [("neg_confusable", t) for t in UK_CONF_NEG[:2]]
            )
        else:
            items = (
                [("pos_iterate_solo", t) for t in UK_SOLO[:2]]
                + [("pos_iterate_cmd", t) for t in UK_CMD[:5]]
                + [("pos_ok_iterate_cmd", t) for t in UK_OK_CMD[:2]]
                + [("neg_mid_sentence_iterate", t) for t in UK_MID_NEG[:2]]
            )
        for idx, (cat, text) in enumerate(items):
            style = OPENAI_UK_STYLES[(v_idx + idx) % len(OPENAI_UK_STYLES)]
            rel = f"audio/british_t/openai/{split}/{cat}/{voice}_{idx}.wav"
            if rel not in seen:
                jobs.append((cat, voice, split, style, text, DATA_DIR / rel))

    def worker(job):
        cat, voice, split, style, text, dst = job
        for attempt in range(3):
            try:
                r = requests.post(
                    "https://api.openai.com/v1/audio/speech",
                    headers={"Authorization": f"Bearer {api_key}", "Content-Type": "application/json"},
                    json={
                        "model": "gpt-4o-mini-tts",
                        "voice": voice,
                        "input": text,
                        "instructions": style,
                        "response_format": "wav",
                    },
                    timeout=45,
                )
                if r.status_code == 200 and len(r.content) > 1000:
                    with tempfile.NamedTemporaryFile(suffix=".wav", delete=False) as tf:
                        tf.write(r.content)
                        tmp = Path(tf.name)
                    try:
                        dur = convert_to_wav16k(tmp, dst)
                    finally:
                        tmp.unlink(missing_ok=True)
                    if dur >= 0.25:
                        return {
                            "path": str(dst.relative_to(DATA_DIR)),
                            "category": cat,
                            "split": split,
                            "provider": "openai_tts",
                            "voice": f"{voice}_uk",
                            "accent": "en-GB",
                            "text": text,
                            "duration_s": round(dur, 3),
                        }
                elif r.status_code == 429:
                    time.sleep(2.0 * (attempt + 1))
                else:
                    time.sleep(0.5)
            except Exception:
                time.sleep(1.0)
        return None

    with ThreadPoolExecutor(max_workers=6) as ex:
        recs = [r for r in ex.map(worker, jobs) if r is not None]
    append_recs(recs)
    print(f"[british_t] OpenAI UK: +{len(recs)} clips", flush=True)
    return len(recs)


def collect_gemini_uk(seen: set) -> int:
    api_key = os.environ.get("GEMINI_API_KEY", "").strip()
    if not api_key:
        print("[british_t] GEMINI_API_KEY missing; skipping Gemini UK", flush=True)
        return 0
    print("[british_t] Collecting Gemini 2.5 Flash TTS crisp British /t/...", flush=True)
    styles = [
        "Say in a crisp British Received Pronunciation accent, clearly articulating the T in iterate (IT-uh-rate, not American ID-er-ate)",
        "Say in a modern London British accent with a clear British T in iterate",
        "Say in a Northern English British accent, briskly, with a clear T in iterate",
        "Say in a Scottish British accent, clearly pronouncing the T in iterate",
    ]
    jobs = []
    for v_idx, (voice, split) in enumerate(GEMINI_UK_VOICES):
        items = (
            [("pos_iterate_solo", t) for t in UK_SOLO[:2]]
            + [("pos_iterate_cmd", t) for t in UK_CMD[:4]]
            + [("pos_ok_iterate_cmd", t) for t in UK_OK_CMD[:2]]
            + [("neg_mid_sentence_iterate", t) for t in UK_MID_NEG[:2]]
        )
        for idx, (cat, text) in enumerate(items):
            style = styles[(v_idx + idx) % len(styles)]
            rel = f"audio/british_t/gemini/{split}/{cat}/{voice}_{idx}.wav"
            if rel not in seen:
                jobs.append((cat, voice, split, style, text, DATA_DIR / rel))

    url = f"https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash-preview-tts:generateContent?key={api_key}"

    def worker(job):
        cat, voice, split, style, text, dst = job
        for attempt in range(3):
            try:
                r = requests.post(
                    url,
                    json={
                        "contents": [{"parts": [{"text": f"{style}: {text}"}]}],
                        "generationConfig": {
                            "responseModalities": ["AUDIO"],
                            "speechConfig": {
                                "voiceConfig": {"prebuiltVoiceConfig": {"voiceName": voice}}
                            },
                        },
                    },
                    timeout=45,
                )
                if r.status_code == 200:
                    data = r.json()
                    parts = data["candidates"][0]["content"]["parts"]
                    inline = parts[0]["inlineData"]
                    pcm = base64.b64decode(inline["data"])
                    with tempfile.NamedTemporaryFile(suffix=".pcm", delete=False) as tf:
                        tf.write(pcm)
                        tmp = Path(tf.name)
                    try:
                        # Gemini TTS returns 24kHz 16-bit mono linear PCM
                        dst.parent.mkdir(parents=True, exist_ok=True)
                        subprocess.run(
                            [
                                "ffmpeg", "-y", "-hide_banner", "-loglevel", "error",
                                "-f", "s16le", "-ar", "24000", "-ac", "1", "-i", str(tmp),
                                "-ar", str(SAMPLE_RATE), "-ac", "1", "-c:a", "pcm_s16le",
                                str(dst),
                            ],
                            check=True,
                        )
                    finally:
                        tmp.unlink(missing_ok=True)
                    dur = (dst.stat().st_size - 44) / (2.0 * SAMPLE_RATE)
                    if dur >= 0.25:
                        return {
                            "path": str(dst.relative_to(DATA_DIR)),
                            "category": cat,
                            "split": split,
                            "provider": "gemini_tts",
                            "voice": f"{voice}_uk",
                            "accent": "en-GB",
                            "text": text,
                            "duration_s": round(dur, 3),
                        }
                elif r.status_code in (429, 503):
                    time.sleep(3.0 * (attempt + 1))
                else:
                    time.sleep(0.8)
            except Exception:
                time.sleep(1.0)
        return None

    with ThreadPoolExecutor(max_workers=4) as ex:
        recs = [r for r in ex.map(worker, jobs) if r is not None]
    append_recs(recs)
    print(f"[british_t] Gemini UK: +{len(recs)} clips", flush=True)
    return len(recs)


def collect_macos_uk(seen: set) -> int:
    print("[british_t] Collecting macOS say UK voices...", flush=True)
    voices = ["Daniel", "Eddy (English (UK))", "Flo (English (UK))", "Reed (English (UK))", "Shelley (English (UK))"]
    recs: List[Dict] = []
    for voice in voices:
        vslug = voice.replace(" ", "_").replace("(", "").replace(")", "")
        items = (
            [("pos_iterate_solo", t) for t in UK_SOLO[:2]]
            + [("pos_iterate_cmd", t) for t in UK_CMD[:6]]
            + [("pos_ok_iterate_cmd", t) for t in UK_OK_CMD[:2]]
            + [("neg_mid_sentence_iterate", t) for t in UK_MID_NEG[:3]]
        )
        for idx, (cat, text) in enumerate(items):
            rel = f"audio/british_t/macos/train/{cat}/{vslug}_{idx}.wav"
            if rel in seen:
                continue
            dst = DATA_DIR / rel
            with tempfile.NamedTemporaryFile(suffix=".aiff", delete=False) as tf:
                aiff = Path(tf.name)
            try:
                subprocess.run(["say", "-v", voice, "-o", str(aiff), text], check=True)
                dur = convert_to_wav16k(aiff, dst)
                if dur >= 0.25:
                    recs.append({
                        "path": rel,
                        "category": cat,
                        "split": "train",
                        "provider": "macos_say",
                        "voice": vslug,
                        "accent": "en-GB",
                        "text": text,
                        "duration_s": round(dur, 3),
                    })
            except Exception:
                pass
            finally:
                aiff.unlink(missing_ok=True)
    append_recs(recs)
    print(f"[british_t] macOS UK: +{len(recs)} clips", flush=True)
    return len(recs)


def main() -> None:
    seen = load_seen()
    total = 0
    total += collect_macos_uk(seen)
    total += collect_edge_uk(seen)
    total += collect_openai_uk(seen)
    total += collect_gemini_uk(seen)
    print(f"[british_t] Done! Total new British /t/ clips added: {total}", flush=True)


if __name__ == "__main__":
    main()
