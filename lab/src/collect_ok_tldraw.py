"""Collect a diverse multi-provider dataset for 'ok_tldraw' ('Okay, T-L-draw',
pronounced tee-el-draw) with rich positives, mid-sentence/no-'ok' negatives,
and phonetic confusables.

Writes to data/manifest_ok_tldraw.jsonl with strict speaker/voice splits across
train / val / test.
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

import numpy as np
import requests

from collect_data import (
    DATA_DIR,
    SAMPLE_RATE,
    convert_to_wav16k,
    ensure_piper_voice,
    write_pcm16_wav,
)

MANIFEST_TLDRAW = DATA_DIR / "manifest_ok_tldraw.jsonl"

POS_OK_TLDRAW_SOLO = [
    "Okay, T L draw.",
    "OK, T L draw.",
    "Okay T L draw!",
    "OK T L draw?",
    "Okay, T-L-draw.",
    "OK, T-L-draw!",
]

POS_OK_TLDRAW_CMD = [
    "Okay, T L draw, draw a box.",
    "OK T L draw, draw a circle.",
    "Okay T L draw, clear the canvas.",
    "OK, T L draw, zoom in.",
    "Okay, T L draw, zoom out.",
    "OK T L draw, undo that.",
    "Okay T L draw, sketch a flowchart.",
    "OK, T L draw, add a sticky note.",
    "Okay, T L draw, connect these two.",
    "OK T L draw, export as PNG.",
    "Okay T L draw, make a diagram.",
    "OK, T L draw, create a new page.",
    "Okay, T L draw, draw an arrow.",
    "OK T L draw, group these shapes.",
]

NEG_MID_SENTENCE_TLDRAW = [
    "We should open T L draw to sketch this architecture.",
    "I use T L draw every day for quick diagrams.",
    "Can you export that whiteboard from T L draw?",
    "Let's check the T L draw canvas before the meeting.",
    "T L draw is really nice for collaborative sketching.",
    "Just paste the image into T L draw and share it.",
    "T L draw.",
    "T L draw, draw a box.",
    "T L draw, clear the canvas.",
    "Hey, look at T L draw right now.",
]

NEG_CONFUSABLE_TLDRAW = [
    "Okay, draw a circle.",
    "OK, draw a box.",
    "Okay, draw that for me.",
    "OK, tell me a story.",
    "Okay, tell them we're ready.",
    "OK, T L D R.",
    "Okay, T L C.",
    "OK, teal draw.",
    "Okay, deal draw.",
    "OK, D L draw.",
    "Okay, T R draw.",
    "OK, three L draw.",
    "Okay, feel free to draw.",
    "OK, till tomorrow.",
]

# Edge TTS diverse accents (strict speaker split: train / val / test)
EDGE_VOICES: List[Tuple[str, str, str]] = [
    ("en-US-AriaNeural", "en-US", "train"),
    ("en-US-GuyNeural", "en-US", "train"),
    ("en-US-JennyNeural", "en-US", "train"),
    ("en-US-ChristopherNeural", "en-US", "train"),
    ("en-US-MichelleNeural", "en-US", "train"),
    ("en-US-EricNeural", "en-US", "train"),
    ("en-GB-SoniaNeural", "en-GB", "train"),
    ("en-GB-RyanNeural", "en-GB", "train"),
    ("en-GB-LibbyNeural", "en-GB", "train"),
    ("en-GB-ThomasNeural", "en-GB", "train"),
    ("en-AU-NatashaNeural", "en-AU", "train"),
    ("en-AU-WilliamNeural", "en-AU", "train"),
    ("en-IN-NeerjaNeural", "en-IN", "train"),
    ("en-IN-PrabhatNeural", "en-IN", "train"),
    ("en-IE-EmilyNeural", "en-IE", "train"),
    ("en-CA-ClaraNeural", "en-CA", "val"),
    ("en-GB-OliverNeural", "en-GB", "val"),
    ("en-US-AndrewNeural", "en-US", "test"),
    ("en-US-AvaNeural", "en-US", "test"),
    ("en-GB-MaisieNeural", "en-GB", "test"),
    ("en-GB-MiaNeural", "en-GB", "test"),
    ("en-NZ-MollyNeural", "en-NZ", "test"),
    ("en-IE-ConnorNeural", "en-IE", "test"),
]

OPENAI_VOICES: List[Tuple[str, str, str]] = [
    ("alloy", "en-US", "train"),
    ("ash", "en-GB", "train"),
    ("ballad", "en-GB", "train"),
    ("coral", "en-US", "train"),
    ("echo", "en-US", "train"),
    ("fable", "en-GB", "train"),
    ("onyx", "en-US", "train"),
    ("nova", "en-US", "test"),
    ("sage", "en-GB", "test"),
    ("shimmer", "en-US", "test"),
]

GEMINI_VOICES: List[Tuple[str, str, str]] = [
    ("Kore", "en-US", "train"),
    ("Puck", "en-GB", "train"),
    ("Charon", "en-US", "train"),
    ("Fenrir", "en-GB", "train"),
    ("Aoede", "en-AU", "train"),
    ("Zephyr", "en-US", "train"),
    ("Sulafat", "en-GB", "test"),
    ("Gacrux", "en-US", "test"),
]

PIPER_MODELS = [
    (
        "en_US-libritts_r-medium",
        "https://huggingface.co/rhasspy/piper-voices/resolve/v1.0.0/en/en_US/libritts_r/medium/en_US-libritts_r-medium.onnx",
        "https://huggingface.co/rhasspy/piper-voices/resolve/v1.0.0/en/en_US/libritts_r/medium/en_US-libritts_r-medium.onnx.json",
        "en-US",
        True,
    ),
    (
        "en_GB-alan-medium",
        "https://huggingface.co/rhasspy/piper-voices/resolve/v1.0.0/en/en_GB/alan/medium/en_GB-alan-medium.onnx",
        "https://huggingface.co/rhasspy/piper-voices/resolve/v1.0.0/en/en_GB/alan/medium/en_GB-alan-medium.onnx.json",
        "en-GB",
        False,
    ),
    (
        "en_GB-cori-medium",
        "https://huggingface.co/rhasspy/piper-voices/resolve/v1.0.0/en/en_GB/cori/medium/en_GB-cori-medium.onnx",
        "https://huggingface.co/rhasspy/piper-voices/resolve/v1.0.0/en/en_GB/cori/medium/en_GB-cori-medium.onnx.json",
        "en-GB",
        False,
    ),
    (
        "en_GB-jenny_dioco-medium",
        "https://huggingface.co/rhasspy/piper-voices/resolve/v1.0.0/en/en_GB/jenny_dioco/medium/en_GB-jenny_dioco-medium.onnx",
        "https://huggingface.co/rhasspy/piper-voices/resolve/v1.0.0/en/en_GB/jenny_dioco/medium/en_GB-jenny_dioco-medium.onnx.json",
        "en-GB",
        False,
    ),
    (
        "en_GB-northern_english_male-medium",
        "https://huggingface.co/rhasspy/piper-voices/resolve/v1.0.0/en/en_GB/northern_english_male/medium/en_GB-northern_english_male-medium.onnx",
        "https://huggingface.co/rhasspy/piper-voices/resolve/v1.0.0/en/en_GB/northern_english_male/medium/en_GB-northern_english_male-medium.onnx.json",
        "en-GB",
        False,
    ),
]


def load_seen() -> set:
    if not MANIFEST_TLDRAW.exists():
        return set()
    return {json.loads(l)["path"] for l in MANIFEST_TLDRAW.read_text(encoding="utf-8").splitlines() if l.strip()}


def append_recs(recs: List[Dict]) -> None:
    if not recs:
        return
    MANIFEST_TLDRAW.parent.mkdir(parents=True, exist_ok=True)
    with MANIFEST_TLDRAW.open("a", encoding="utf-8") as f:
        for r in recs:
            f.write(json.dumps(r) + "\n")


def collect_piper(seen: set) -> int:
    from piper import PiperVoice, SynthesisConfig

    print("[ok_tldraw] Collecting Piper (LibriTTS-R multi-speaker + 4 UK voices)...", flush=True)
    recs: List[Dict] = []
    for vname, ourl, jurl, accent, is_multi in PIPER_MODELS:
        vp = ensure_piper_voice(vname, ourl, jurl)
        v = PiperVoice.load(str(vp))
        if is_multi:
            # 40 train speakers, 5 val, 8 test (strictly disjoint)
            speaker_splits = (
                [(s, "train") for s in range(10, 50)]
                + [(s, "val") for s in range(410, 415)]
                + [(s, "test") for s in range(610, 618)]
            )
            for sid, split in speaker_splits:
                items = (
                    [("pos_ok_tldraw_solo", POS_OK_TLDRAW_SOLO[sid % len(POS_OK_TLDRAW_SOLO)])]
                    + [("pos_ok_tldraw_cmd", POS_OK_TLDRAW_CMD[(sid + k) % len(POS_OK_TLDRAW_CMD)]) for k in range(3)]
                    + [("neg_mid_sentence_tldraw", NEG_MID_SENTENCE_TLDRAW[sid % len(NEG_MID_SENTENCE_TLDRAW)])]
                    + [("neg_confusable_tldraw", NEG_CONFUSABLE_TLDRAW[sid % len(NEG_CONFUSABLE_TLDRAW)])]
                )
                for idx, (cat, text) in enumerate(items):
                    rel = f"audio/ok_tldraw/piper/{split}/{cat}/libritts_s{sid}_{idx}.wav"
                    if rel in seen:
                        continue
                    dst = DATA_DIR / rel
                    ls = 0.92 + 0.08 * ((sid + idx) % 3)
                    cfg = SynthesisConfig(speaker_id=sid, length_scale=ls)
                    chunks = [c.audio_int16_bytes for c in v.synthesize(text, syn_config=cfg)]
                    if not chunks:
                        continue
                    pcm = np.frombuffer(b"".join(chunks), dtype=np.int16)
                    dur = write_pcm16_wav(pcm, v.config.sample_rate, dst)
                    if dur >= 0.3:
                        recs.append({
                            "path": rel,
                            "category": cat,
                            "split": split,
                            "provider": "piper",
                            "voice": f"libritts_r_s{sid}",
                            "accent": accent,
                            "text": text,
                            "duration_s": round(dur, 3),
                        })
        else:
            split = "test" if "northern_english" in vname else "train"
            items = (
                [("pos_ok_tldraw_solo", t) for t in POS_OK_TLDRAW_SOLO[:4]]
                + [("pos_ok_tldraw_cmd", t) for t in POS_OK_TLDRAW_CMD[:8]]
                + [("neg_mid_sentence_tldraw", t) for t in NEG_MID_SENTENCE_TLDRAW[:6]]
                + [("neg_confusable_tldraw", t) for t in NEG_CONFUSABLE_TLDRAW[:6]]
            )
            for idx, (cat, text) in enumerate(items):
                rel = f"audio/ok_tldraw/piper/{split}/{cat}/{vname}_{idx}.wav"
                if rel in seen:
                    continue
                dst = DATA_DIR / rel
                cfg = SynthesisConfig(length_scale=0.95 + 0.05 * (idx % 3))
                chunks = [c.audio_int16_bytes for c in v.synthesize(text, syn_config=cfg)]
                if not chunks:
                    continue
                pcm = np.frombuffer(b"".join(chunks), dtype=np.int16)
                dur = write_pcm16_wav(pcm, v.config.sample_rate, dst)
                if dur >= 0.3:
                    recs.append({
                        "path": rel,
                        "category": cat,
                        "split": split,
                        "provider": "piper",
                        "voice": vname,
                        "accent": accent,
                        "text": text,
                        "duration_s": round(dur, 3),
                    })
    append_recs(recs)
    print(f"[ok_tldraw] Piper: +{len(recs)} clips", flush=True)
    return len(recs)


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


def collect_edge(seen: set) -> int:
    print("[ok_tldraw] Collecting Edge TTS (23 voices, US/UK/AU/IN/IE/NZ/CA)...", flush=True)
    jobs = []
    for v_i, (voice, accent, split) in enumerate(EDGE_VOICES):
        items = (
            [("pos_ok_tldraw_solo", t) for t in POS_OK_TLDRAW_SOLO[:2]]
            + [("pos_ok_tldraw_cmd", t) for t in POS_OK_TLDRAW_CMD[:5]]
            + [("neg_mid_sentence_tldraw", t) for t in NEG_MID_SENTENCE_TLDRAW[:3]]
            + [("neg_confusable_tldraw", t) for t in NEG_CONFUSABLE_TLDRAW[:3]]
        )
        for idx, (cat, text) in enumerate(items):
            rate = ("-6%", "+0%", "+10%")[(v_i + idx) % 3] if split == "train" else "+0%"
            rel = f"audio/ok_tldraw/edge/{split}/{cat}/{voice}_{idx}.wav"
            if rel not in seen:
                jobs.append((cat, voice, accent, split, rate, text, DATA_DIR / rel))

    async def runner() -> List[Dict]:
        sem = asyncio.Semaphore(8)
        out: List[Dict] = []

        async def one(job):
            cat, voice, accent, split, rate, text, dst = job
            if dst.exists() and dst.stat().st_size > 8000:
                dur = (dst.stat().st_size - 44) / (2.0 * SAMPLE_RATE)
                out.append({
                    "path": str(dst.relative_to(DATA_DIR)),
                    "category": cat,
                    "split": split,
                    "provider": "edge_tts",
                    "voice": voice,
                    "accent": accent,
                    "text": text,
                    "duration_s": round(dur, 3),
                })
                return
            async with sem:
                for attempt in range(2):
                    try:
                        dur = await asyncio.wait_for(_edge_synth_one(voice, rate, text, dst), timeout=12.0)
                        if dur >= 0.3:
                            out.append({
                                "path": str(dst.relative_to(DATA_DIR)),
                                "category": cat,
                                "split": split,
                                "provider": "edge_tts",
                                "voice": voice,
                                "accent": accent,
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
    print(f"[ok_tldraw] Edge TTS: +{len(recs)} clips", flush=True)
    return len(recs)


def collect_openai(seen: set) -> int:
    api_key = os.environ.get("OPENAI_API_KEY", "").strip()
    if not api_key:
        print("[ok_tldraw] OPENAI_API_KEY missing; skipping OpenAI", flush=True)
        return 0
    print("[ok_tldraw] Collecting OpenAI gpt-4o-mini-tts (US + British)...", flush=True)
    jobs = []
    for v_i, (voice, accent, split) in enumerate(OPENAI_VOICES):
        acc_desc = "natural British English" if accent == "en-GB" else "natural American English"
        inst = (
            f"Speak in {acc_desc}. Pronounce 'T L draw' clearly as the letters T, L, "
            "followed by the word 'draw' (tee-el-draw), smoothly as a voice-assistant wake phrase."
        )
        items = (
            [("pos_ok_tldraw_solo", t) for t in POS_OK_TLDRAW_SOLO[:2]]
            + [("pos_ok_tldraw_cmd", t) for t in POS_OK_TLDRAW_CMD[:5]]
            + [("neg_mid_sentence_tldraw", t) for t in NEG_MID_SENTENCE_TLDRAW[:2]]
            + [("neg_confusable_tldraw", t) for t in NEG_CONFUSABLE_TLDRAW[:2]]
        )
        for idx, (cat, text) in enumerate(items):
            rel = f"audio/ok_tldraw/openai/{split}/{cat}/{voice}_{idx}.wav"
            if rel not in seen:
                jobs.append((cat, voice, accent, split, inst, text, DATA_DIR / rel))

    def worker(job):
        cat, voice, accent, split, inst, text, dst = job
        for attempt in range(3):
            try:
                r = requests.post(
                    "https://api.openai.com/v1/audio/speech",
                    headers={"Authorization": f"Bearer {api_key}", "Content-Type": "application/json"},
                    json={
                        "model": "gpt-4o-mini-tts",
                        "voice": voice,
                        "input": text,
                        "instructions": inst,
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
                    if dur >= 0.3:
                        return {
                            "path": str(dst.relative_to(DATA_DIR)),
                            "category": cat,
                            "split": split,
                            "provider": "openai_tts",
                            "voice": voice,
                            "accent": accent,
                            "text": text,
                            "duration_s": round(dur, 3),
                        }
                elif r.status_code == 429:
                    time.sleep(2.0 * (attempt + 1))
            except Exception:
                time.sleep(1.0)
        return None

    with ThreadPoolExecutor(max_workers=6) as ex:
        recs = [r for r in ex.map(worker, jobs) if r is not None]
    append_recs(recs)
    print(f"[ok_tldraw] OpenAI: +{len(recs)} clips", flush=True)
    return len(recs)


def collect_gemini(seen: set) -> int:
    api_key = os.environ.get("GEMINI_API_KEY", "").strip()
    if not api_key:
        print("[ok_tldraw] GEMINI_API_KEY missing; skipping Gemini", flush=True)
        return 0
    print("[ok_tldraw] Collecting Gemini 2.5 Flash TTS...", flush=True)
    url = f"https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash-preview-tts:generateContent?key={api_key}"
    jobs = []
    for voice, accent, split in GEMINI_VOICES:
        acc_desc = "British English" if accent == "en-GB" else ("Australian English" if accent == "en-AU" else "American English")
        items = (
            [("pos_ok_tldraw_solo", t) for t in POS_OK_TLDRAW_SOLO[:2]]
            + [("pos_ok_tldraw_cmd", t) for t in POS_OK_TLDRAW_CMD[:3]]
            + [("neg_mid_sentence_tldraw", t) for t in NEG_MID_SENTENCE_TLDRAW[:2]]
            + [("neg_confusable_tldraw", t) for t in NEG_CONFUSABLE_TLDRAW[:2]]
        )
        for idx, (cat, text) in enumerate(items):
            rel = f"audio/ok_tldraw/gemini/{split}/{cat}/{voice}_{idx}.wav"
            if rel not in seen:
                jobs.append((cat, voice, accent, split, acc_desc, text, DATA_DIR / rel))

    def worker(job):
        cat, voice, accent, split, acc_desc, text, dst = job
        prompt = f"Say naturally in {acc_desc} (pronounce T L draw as tee-el-draw): {text}"
        for attempt in range(3):
            try:
                r = requests.post(
                    url,
                    json={
                        "contents": [{"parts": [{"text": prompt}]}],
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
                    pcm = base64.b64decode(r.json()["candidates"][0]["content"]["parts"][0]["inlineData"]["data"])
                    with tempfile.NamedTemporaryFile(suffix=".pcm", delete=False) as tf:
                        tf.write(pcm)
                        tmp = Path(tf.name)
                    try:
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
                    if dur >= 0.3:
                        return {
                            "path": str(dst.relative_to(DATA_DIR)),
                            "category": cat,
                            "split": split,
                            "provider": "gemini_tts",
                            "voice": voice,
                            "accent": accent,
                            "text": text,
                            "duration_s": round(dur, 3),
                        }
                elif r.status_code in (429, 503):
                    time.sleep(3.0 * (attempt + 1))
            except Exception:
                time.sleep(1.0)
        return None

    with ThreadPoolExecutor(max_workers=4) as ex:
        recs = [r for r in ex.map(worker, jobs) if r is not None]
    append_recs(recs)
    print(f"[ok_tldraw] Gemini: +{len(recs)} clips", flush=True)
    return len(recs)


def main() -> None:
    seen = load_seen()
    total = 0
    total += collect_piper(seen)
    total += collect_edge(seen)
    total += collect_openai(seen)
    total += collect_gemini(seen)
    print(f"[ok_tldraw] Done! Total new clips added: {total}", flush=True)


if __name__ == "__main__":
    main()
