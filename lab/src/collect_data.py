"""Multi-provider wake-word dataset collector for 'iterate' and 'ok, iterate'.

Sources:
  1. piper       - Local Piper neural TTS (LibriTTS-R 904 speakers + UK voices)
  2. edge        - Microsoft Edge Neural TTS (36+ global English accents)
  3. macos       - macOS `say` voices (US/UK/AU/IN/IE/ZA)
  4. openai      - OpenAI gpt-4o-mini-tts (11 voices + steerable accents/styles)
  5. realtime    - OpenAI Realtime API (true conversational realtime speech)
  6. cloudflare  - Cloudflare Workers AI @cf/deepgram/aura-2-en (20+ voices)
  7. youtube     - Real human YouTube clips with 'iterate' + continuous negative speech

All outputs are normalized to 16 kHz mono PCM16 WAV and recorded in data/manifest.jsonl.
"""

from __future__ import annotations

import argparse
import asyncio
import base64
import json
import os
import random
import re
import subprocess
import sys
import tempfile
import time
import urllib.request
from concurrent.futures import ThreadPoolExecutor, as_completed
from pathlib import Path
from typing import Dict, List, Optional, Tuple

import numpy as np
import requests
import soundfile as sf

ROOT = Path(__file__).resolve().parent.parent
DATA_DIR = ROOT / "data"
AUDIO_DIR = DATA_DIR / "audio"
MODELS_CACHE = ROOT / "models_cache"
MANIFEST_PATH = DATA_DIR / "manifest.jsonl"

SAMPLE_RATE = 16000

# ---------------------------------------------------------------------------
# Prompt banks
# ---------------------------------------------------------------------------

POS_ITERATE_SOLO = [
    "Iterate.",
    "Iterate!",
    "Iterate?",
    "Iterate",
]

POS_ITERATE_CMD = [
    "Iterate, turn on the lights.",
    "Iterate, what time is it?",
    "Iterate, set a timer for five minutes.",
    "Iterate, what's the weather today?",
    "Iterate, play some music.",
    "Iterate, stop.",
    "Iterate, tell me a joke.",
    "Iterate, add milk to my shopping list.",
    "Iterate, remind me to call Mom at six.",
    "Iterate, how tall is Mount Everest?",
    "Iterate, dim the living room lights.",
    "Iterate, what's on my calendar?",
    "Iterate, volume up.",
    "Iterate, pause the music.",
    "Iterate, send a message to Jonas.",
    "Iterate turn on the lights.",
    "Iterate what's the weather?",
    "Iterate set a timer for ten minutes.",
    "Iterate play jazz.",
    "Iterate check my email.",
    "Iterate read the news.",
    "Iterate cancel the alarm.",
    "Iterate good morning.",
    "Iterate help me with something.",
]

POS_OK_ITERATE_SOLO = [
    "Okay, iterate.",
    "OK, iterate.",
    "Okay iterate.",
    "OK iterate!",
    "Okay, iterate?",
]

POS_OK_ITERATE_CMD = [
    "Okay, iterate, turn on the lights.",
    "Okay, iterate, what time is it?",
    "OK iterate, set a timer for five minutes.",
    "Okay iterate, what's the weather today?",
    "Okay, iterate, play some music.",
    "OK, iterate, remind me in an hour.",
    "Okay, iterate, stop the timer.",
    "OK iterate what's on my calendar?",
    "Okay iterate dim the lights.",
    "Okay, iterate, tell me something interesting.",
    "OK, iterate, add coffee to the list.",
    "Okay, iterate, volume down.",
]

# CRITICAL HARD NEGATIVES: 'iterate' spoken naturally inside a sentence (MUST NOT trigger!)
NEG_MID_SENTENCE_ITERATE = [
    "We need to iterate on this design before Friday.",
    "Let's iterate quickly and ship the first version.",
    "You can iterate over the items in the list.",
    "I want to iterate through every single element.",
    "The team decided to iterate on the product again.",
    "In Python you iterate with a simple for loop.",
    "Just iterate until the error gets small enough.",
    "They will iterate one more time next week.",
    "Can we iterate on that idea together tomorrow?",
    "Always iterate based on real user feedback.",
    "To iterate is human, to recurse is divine.",
    "Don't forget to iterate over all the dictionary keys.",
    "She likes to iterate fast on hardware prototypes.",
    "We should probably iterate a couple more times.",
    "How many times does this function iterate?",
    "The best way to learn is to build and iterate.",
    "Please iterate through the results and print them.",
    "Once we launch, we'll iterate every single day.",
    "You have to iterate carefully when tuning audio.",
    "It's much easier to iterate when tests are fast.",
    "Let me iterate over the array and check the values.",
    "If it doesn't work, we just iterate and improve.",
    "Our startup loves to iterate rapidly.",
    "Does this algorithm iterate in constant space?",
    "First prototype, then test, then iterate.",
    "We kept trying to iterate on the wake word model.",
    "Make sure to iterate from zero to the end.",
    "He wants to iterate on the landing page copy.",
    "Why did you iterate backwards through the queue?",
    "Normally you would iterate over the rows in SQL.",
    "I'm going to iterate on this sketch tonight.",
    "Startups survive because they iterate faster.",
    "Never be afraid to iterate when something feels off.",
    "Wait, should we iterate on the firmware or the web app?",
    "Okay, let's iterate on this tomorrow morning.",
    "Okay, we really need to iterate on that design.",
    "Alright, I'll iterate through the list right now.",
    "So we iterate once, check the loss, and repeat.",
    "And then you iterate over every frame in the buffer.",
    "Basically, you iterate until convergence is reached.",
]

# Confusable words (standalone, command-start, and in-sentence)
NEG_CONFUSABLE = [
    "Iterating.",
    "Iteration.",
    "Iterations.",
    "Iterator.",
    "Iterative.",
    "Reiterate.",
    "Illiterate.",
    "Obliterate.",
    "Alliterate.",
    "Literate.",
    "Interact, turn on the lights.",
    "Interrupt, what time is it?",
    "Internet, check the weather.",
    "Integrate, set a timer.",
    "Generate, tell me a joke.",
    "Operate, play some music.",
    "Separate the laundry please.",
    "Celebrate good times.",
    "Elaborate on that point.",
    "Accelerate to sixty miles per hour.",
    "Concentrate on the problem.",
    "Demonstrate how this works.",
    "Illustrate the main idea.",
    "It's a rate of five percent.",
    "It's great to see you.",
    "It's late, let's go to bed.",
    "It's eight o'clock already.",
    "At a rate of ten per second.",
    "Dinner date at seven.",
    "In a minute, I'll be right there.",
    "Okay, turn on the lights.",
    "Okay, what time is it?",
    "Okay, wait a second.",
    "Okay, great, thanks.",
    "Okay, Google, set a timer.",
    "Okay, interact with the screen.",
    "Okay, iteration number two.",
    "Okay, iterator is done.",
    "Okay, illiterate is a strong word.",
    "Okay, let's get started.",
    "Okay, stop the music.",
    "Okay, I'll be right back.",
    "Reiterate what you just said.",
    "The iteration took three minutes.",
    "We are iterating on the prototype.",
    "An iterative approach works best.",
    "Use an iterator instead of indexing.",
]

NEG_GENERAL_SPEECH = [
    "Good morning, how did you sleep last night?",
    "Can you pass me the coffee mug over there?",
    "The weather forecast says it might rain this afternoon.",
    "I'm heading to the grocery store to buy vegetables.",
    "Did you finish reading that book I recommended?",
    "Let's meet at the station around half past three.",
    "This microphone sounds really clear in the kitchen.",
    "Turn off the television before you go upstairs.",
    "Have you seen my keys? I left them on the table.",
    "The train was delayed by fifteen minutes today.",
    "What should we cook for dinner tonight?",
    "Please close the window, it's getting chilly.",
    "That was a fantastic movie, I loved the ending.",
    "I have a dentist appointment on Thursday morning.",
    "Remember to charge your phone before the flight.",
    "The kids are playing in the backyard right now.",
    "We should paint the hallway a lighter color.",
    "How much does a ticket to London cost?",
    "Everything looks ready for the presentation.",
    "Thanks for helping me carry those boxes.",
    "Jarvis, turn on the lights.",
    "Alexa, what's the weather?",
    "Hey Siri, set an alarm for seven.",
    "Hey Google, play the news.",
]


# ---------------------------------------------------------------------------
# Audio helpers
# ---------------------------------------------------------------------------

def convert_to_wav16k(in_path: Path, out_path: Path) -> Optional[float]:
    """Convert any audio file to 16 kHz mono PCM16 WAV using ffmpeg. Returns duration in seconds."""
    out_path.parent.mkdir(parents=True, exist_ok=True)
    cmd = [
        "ffmpeg", "-y", "-hide_banner", "-loglevel", "error",
        "-i", str(in_path),
        "-ac", "1", "-ar", str(SAMPLE_RATE), "-c:a", "pcm_s16le",
        str(out_path),
    ]
    res = subprocess.run(cmd, capture_output=True)
    if res.returncode != 0 or not out_path.exists():
        return None
    try:
        info = sf.info(str(out_path))
        return float(info.duration)
    except Exception:
        return None


def write_pcm16_wav(samples: np.ndarray, sr: int, out_path: Path) -> float:
    out_path.parent.mkdir(parents=True, exist_ok=True)
    if sr != SAMPLE_RATE:
        with tempfile.NamedTemporaryFile(suffix=".wav", delete=False) as tf:
            tmp = Path(tf.name)
        sf.write(str(tmp), samples, sr, subtype="PCM_16")
        dur = convert_to_wav16k(tmp, out_path)
        tmp.unlink(missing_ok=True)
        return dur or 0.0
    if samples.dtype != np.int16:
        samples = np.clip(np.round(samples * 32767.0), -32768, 32767).astype(np.int16)
    sf.write(str(out_path), samples, SAMPLE_RATE, subtype="PCM_16")
    return len(samples) / float(SAMPLE_RATE)


def append_manifest(records: List[Dict]) -> None:
    MANIFEST_PATH.parent.mkdir(parents=True, exist_ok=True)
    with MANIFEST_PATH.open("a", encoding="utf-8") as f:
        for r in records:
            f.write(json.dumps(r) + "\n")


def load_existing_paths() -> set:
    if not MANIFEST_PATH.exists():
        return set()
    seen = set()
    with MANIFEST_PATH.open("r", encoding="utf-8") as f:
        for line in f:
            line = line.strip()
            if not line:
                continue
            try:
                seen.add(json.loads(line)["path"])
            except Exception:
                pass
    return seen


# ---------------------------------------------------------------------------
# 1. Piper TTS (904 LibriTTS-R speakers + UK English voices)
# ---------------------------------------------------------------------------

PIPER_VOICES = [
    (
        "en_US-libritts_r-medium",
        "https://huggingface.co/rhasspy/piper-voices/resolve/v1.0.0/en/en_US/libritts_r/medium/en_US-libritts_r-medium.onnx",
        "https://huggingface.co/rhasspy/piper-voices/resolve/v1.0.0/en/en_US/libritts_r/medium/en_US-libritts_r-medium.onnx.json",
    ),
    (
        "en_GB-alba-medium",
        "https://huggingface.co/rhasspy/piper-voices/resolve/v1.0.0/en/en_GB/alba/medium/en_GB-alba-medium.onnx",
        "https://huggingface.co/rhasspy/piper-voices/resolve/v1.0.0/en/en_GB/alba/medium/en_GB-alba-medium.onnx.json",
    ),
    (
        "en_GB-northern_english_male-medium",
        "https://huggingface.co/rhasspy/piper-voices/resolve/v1.0.0/en/en_GB/northern_english_male/medium/en_GB-northern_english_male-medium.onnx",
        "https://huggingface.co/rhasspy/piper-voices/resolve/v1.0.0/en/en_GB/northern_english_male/medium/en_GB-northern_english_male-medium.onnx.json",
    ),
]


def ensure_piper_voice(name: str, onnx_url: str, json_url: str) -> Path:
    MODELS_CACHE.mkdir(parents=True, exist_ok=True)
    onnx_path = MODELS_CACHE / f"{name}.onnx"
    json_path = MODELS_CACHE / f"{name}.onnx.json"
    if not onnx_path.exists():
        print(f"[piper] Downloading {name}.onnx ...", flush=True)
        urllib.request.urlretrieve(onnx_url, onnx_path)
    if not json_path.exists():
        urllib.request.urlretrieve(json_url, json_path)
    return onnx_path


def collect_piper(existing: set, n_speakers: int = 180) -> List[Dict]:
    from piper import PiperVoice, SynthesisConfig

    records: List[Dict] = []
    rng = random.Random(42)

    # Multi-speaker US LibriTTS-R (904 speakers!)
    onnx_path = ensure_piper_voice(*PIPER_VOICES[0])
    voice = PiperVoice.load(str(onnx_path))
    num_speakers = voice.config.num_speakers
    speaker_ids = list(range(num_speakers))
    rng.shuffle(speaker_ids)
    chosen = speaker_ids[:n_speakers]
    # Split speakers cleanly: 80% train, 10% val, 10% test
    n_train = int(n_speakers * 0.80)
    n_val = int(n_speakers * 0.10)

    def synth_one(
        v: PiperVoice,
        text: str,
        out_path: Path,
        speaker_id: Optional[int],
        length_scale: float,
    ) -> float:
        cfg = SynthesisConfig(
            speaker_id=speaker_id,
            length_scale=length_scale,
            noise_scale=0.667,
            noise_w_scale=0.8,
        )
        chunks = []
        sr = v.config.sample_rate
        for chunk in v.synthesize(text, syn_config=cfg):
            chunks.append(chunk.audio_int16_array)
            sr = chunk.sample_rate
        if not chunks:
            return 0.0
        pcm = np.concatenate(chunks)
        return write_pcm16_wav(pcm, sr, out_path)

    print(f"[piper] Synthesizing across {len(chosen)} LibriTTS-R speakers...", flush=True)
    for idx, sid in enumerate(chosen):
        split = "train" if idx < n_train else ("val" if idx < n_train + n_val else "test")
        # Each speaker gets: 2 solo iterate, 2 cmd iterate, 2 ok_iterate, 2 mid-sentence, 2 confusable, 1 general
        tasks = [
            ("pos_iterate_solo", rng.choice(POS_ITERATE_SOLO), rng.uniform(0.85, 1.18)),
            ("pos_iterate_solo", rng.choice(POS_ITERATE_SOLO), rng.uniform(0.85, 1.18)),
            ("pos_iterate_cmd", rng.choice(POS_ITERATE_CMD), rng.uniform(0.88, 1.15)),
            ("pos_iterate_cmd", rng.choice(POS_ITERATE_CMD), rng.uniform(0.88, 1.15)),
            ("pos_ok_iterate_solo", rng.choice(POS_OK_ITERATE_SOLO), rng.uniform(0.85, 1.15)),
            ("pos_ok_iterate_cmd", rng.choice(POS_OK_ITERATE_CMD), rng.uniform(0.88, 1.15)),
            ("neg_mid_sentence_iterate", rng.choice(NEG_MID_SENTENCE_ITERATE), rng.uniform(0.88, 1.15)),
            ("neg_mid_sentence_iterate", rng.choice(NEG_MID_SENTENCE_ITERATE), rng.uniform(0.88, 1.15)),
            ("neg_confusable", rng.choice(NEG_CONFUSABLE), rng.uniform(0.88, 1.15)),
            ("neg_confusable", rng.choice(NEG_CONFUSABLE), rng.uniform(0.88, 1.15)),
            ("neg_general_speech", rng.choice(NEG_GENERAL_SPEECH), rng.uniform(0.90, 1.15)),
        ]
        for ti, (cat, text, lscale) in enumerate(tasks):
            rel = f"audio/piper/{cat}/libritts_s{sid:03d}_{ti}.wav"
            if rel in existing:
                continue
            out_path = DATA_DIR / rel
            dur = synth_one(voice, text, out_path, sid, lscale)
            if dur > 0.15:
                records.append(
                    {
                        "path": rel,
                        "split": split,
                        "category": cat,
                        "text": text,
                        "provider": "piper",
                        "voice": f"libritts_r_s{sid}",
                        "accent": "en-US",
                        "style": f"len={lscale:.2f}",
                        "duration_s": round(dur, 3),
                    }
                )
        if (idx + 1) % 30 == 0:
            print(f"[piper]   {idx + 1}/{len(chosen)} speakers ({len(records)} new clips)", flush=True)
            append_manifest(records)
            existing.update(r["path"] for r in records)
            records.clear()

    # UK Piper voices
    for vname, ourl, jurl in PIPER_VOICES[1:]:
        vp = ensure_piper_voice(vname, ourl, jurl)
        v = PiperVoice.load(str(vp))
        split = "train" if "alba" in vname else "test"
        uk_tasks = (
            [("pos_iterate_solo", t, ls) for t in POS_ITERATE_SOLO for ls in (0.9, 1.05)]
            + [("pos_iterate_cmd", t, 1.0) for t in POS_ITERATE_CMD[:10]]
            + [("pos_ok_iterate_solo", t, 1.0) for t in POS_OK_ITERATE_SOLO]
            + [("pos_ok_iterate_cmd", t, 1.0) for t in POS_OK_ITERATE_CMD[:8]]
            + [("neg_mid_sentence_iterate", t, 1.0) for t in NEG_MID_SENTENCE_ITERATE[:12]]
            + [("neg_confusable", t, 1.0) for t in NEG_CONFUSABLE[:12]]
            + [("neg_general_speech", t, 1.0) for t in NEG_GENERAL_SPEECH[:6]]
        )
        for ti, (cat, text, lscale) in enumerate(uk_tasks):
            rel = f"audio/piper/{cat}/{vname}_{ti}.wav"
            if rel in existing:
                continue
            dur = synth_one(v, text, DATA_DIR / rel, None, lscale)
            if dur > 0.15:
                records.append(
                    {
                        "path": rel,
                        "split": split,
                        "category": cat,
                        "text": text,
                        "provider": "piper",
                        "voice": vname,
                        "accent": "en-GB",
                        "style": f"len={lscale:.2f}",
                        "duration_s": round(dur, 3),
                    }
                )

    if records:
        append_manifest(records)
        existing.update(r["path"] for r in records)
    print(f"[piper] Done.", flush=True)
    return records


# ---------------------------------------------------------------------------
# 2. Edge TTS (Microsoft Neural Voices across 12+ global English accents)
# ---------------------------------------------------------------------------

EDGE_VOICES = [
    # Train accents/voices
    ("en-US-AriaNeural", "en-US", "train"),
    ("en-US-GuyNeural", "en-US", "train"),
    ("en-US-JennyNeural", "en-US", "train"),
    ("en-US-ChristopherNeural", "en-US", "train"),
    ("en-US-EricNeural", "en-US", "train"),
    ("en-US-MichelleNeural", "en-US", "train"),
    ("en-US-SteffanNeural", "en-US", "train"),
    ("en-GB-SoniaNeural", "en-GB", "train"),
    ("en-GB-RyanNeural", "en-GB", "train"),
    ("en-GB-LibbyNeural", "en-GB", "train"),
    ("en-AU-NatashaNeural", "en-AU", "train"),
    ("en-AU-WilliamNeural", "en-AU", "train"),
    ("en-IN-NeerjaNeural", "en-IN", "train"),
    ("en-IN-PrabhatNeural", "en-IN", "train"),
    ("en-CA-ClaraNeural", "en-CA", "train"),
    ("en-CA-LiamNeural", "en-CA", "train"),
    ("en-IE-EmilyNeural", "en-IE", "train"),
    ("en-NZ-MollyNeural", "en-NZ", "train"),
    ("en-ZA-LeahNeural", "en-ZA", "train"),
    ("en-SG-LunaNeural", "en-SG", "train"),
    # Val voices
    ("en-US-AnaNeural", "en-US", "val"),
    ("en-GB-MaisieNeural", "en-GB", "val"),
    ("en-IE-ConnorNeural", "en-IE", "val"),
    ("en-ZA-LukeNeural", "en-ZA", "val"),
    # Strict held-out test voices (diverse global accents!)
    ("en-US-RogerNeural", "en-US", "test"),
    ("en-US-EmmaNeural", "en-US", "test"),
    ("en-GB-ThomasNeural", "en-GB", "test"),
    ("en-AU-FreyaNeural", "en-AU", "test"),
    ("en-IN-NeerjaExpressiveNeural", "en-IN", "test"),
    ("en-NZ-MitchellNeural", "en-NZ", "test"),
    ("en-SG-WayneNeural", "en-SG", "test"),
    ("en-HK-SamNeural", "en-HK", "test"),
    ("en-PH-RosaNeural", "en-PH", "test"),
    ("en-NG-AbeoNeural", "en-NG", "test"),
    ("en-KE-AsiliaNeural", "en-KE", "test"),
]


async def _edge_synth_one(voice: str, text: str, rate: str, out_wav: Path) -> Optional[float]:
    import edge_tts

    with tempfile.NamedTemporaryFile(suffix=".mp3", delete=False) as tf:
        tmp_mp3 = Path(tf.name)
    try:
        comm = edge_tts.Communicate(text, voice=voice, rate=rate)
        await comm.save(str(tmp_mp3))
        return convert_to_wav16k(tmp_mp3, out_wav)
    except Exception:
        return None
    finally:
        tmp_mp3.unlink(missing_ok=True)


def collect_edge(existing: set) -> None:
    rng = random.Random(101)
    jobs: List[Tuple[str, str, str, str, str, str]] = []
    for voice, accent, split in EDGE_VOICES:
        items = [
            ("pos_iterate_solo", rng.choice(POS_ITERATE_SOLO), "+0%"),
            ("pos_iterate_solo", rng.choice(POS_ITERATE_SOLO), rng.choice(["-12%", "+12%"])),
            ("pos_iterate_cmd", rng.choice(POS_ITERATE_CMD), "+0%"),
            ("pos_iterate_cmd", rng.choice(POS_ITERATE_CMD), rng.choice(["-10%", "+10%"])),
            ("pos_ok_iterate_solo", rng.choice(POS_OK_ITERATE_SOLO), "+0%"),
            ("pos_ok_iterate_cmd", rng.choice(POS_OK_ITERATE_CMD), "+0%"),
            ("neg_mid_sentence_iterate", rng.choice(NEG_MID_SENTENCE_ITERATE), "+0%"),
            ("neg_mid_sentence_iterate", rng.choice(NEG_MID_SENTENCE_ITERATE), rng.choice(["-8%", "+10%"])),
            ("neg_confusable", rng.choice(NEG_CONFUSABLE), "+0%"),
            ("neg_confusable", rng.choice(NEG_CONFUSABLE), "+0%"),
            ("neg_general_speech", rng.choice(NEG_GENERAL_SPEECH), "+0%"),
        ]
        for idx, (cat, text, rate) in enumerate(items):
            rel = f"audio/edge/{cat}/{voice}_{idx}.wav"
            if rel not in existing:
                jobs.append((rel, split, cat, text, voice, accent, rate))

    print(f"[edge] Synthesizing {len(jobs)} clips across {len(EDGE_VOICES)} voices...", flush=True)

    async def runner():
        sem = asyncio.Semaphore(8)
        records: List[Dict] = []

        async def do_one(job):
            rel, split, cat, text, voice, accent, rate = job
            async with sem:
                dur = await _edge_synth_one(voice, text, rate, DATA_DIR / rel)
                if dur and dur > 0.15:
                    records.append(
                        {
                            "path": rel,
                            "split": split,
                            "category": cat,
                            "text": text,
                            "provider": "edge_tts",
                            "voice": voice,
                            "accent": accent,
                            "style": f"rate={rate}",
                            "duration_s": round(dur, 3),
                        }
                    )

        await asyncio.gather(*(do_one(j) for j in jobs))
        if records:
            append_manifest(records)
            existing.update(r["path"] for r in records)
        print(f"[edge] Done ({len(records)} clips).", flush=True)

    asyncio.run(runner())


# ---------------------------------------------------------------------------
# 3. macOS `say` voices
# ---------------------------------------------------------------------------

MACOS_VOICES = [
    ("Samantha", "en-US", "train"),
    ("Daniel", "en-GB", "train"),
    ("Karen", "en-AU", "train"),
    ("Rishi", "en-IN", "train"),
    ("Moira", "en-IE", "train"),
    ("Tessa", "en-ZA", "train"),
    ("Fred", "en-US", "train"),
    ("Ralph", "en-US", "val"),
    ("Kathy", "en-US", "val"),
    ("Reed (English (UK))", "en-GB", "test"),
    ("Shelley (English (US))", "en-US", "test"),
]


def collect_macos(existing: set) -> None:
    rng = random.Random(202)
    avail = subprocess.run(["say", "-v", "?"], capture_output=True, text=True).stdout
    records: List[Dict] = []
    for vname, accent, split in MACOS_VOICES:
        if vname not in avail:
            continue
        safe = re.sub(r"[^a-zA-Z0-9]+", "_", vname).strip("_")
        items = [
            ("pos_iterate_solo", rng.choice(POS_ITERATE_SOLO)),
            ("pos_iterate_cmd", rng.choice(POS_ITERATE_CMD)),
            ("pos_ok_iterate_solo", rng.choice(POS_OK_ITERATE_SOLO)),
            ("pos_ok_iterate_cmd", rng.choice(POS_OK_ITERATE_CMD)),
            ("neg_mid_sentence_iterate", rng.choice(NEG_MID_SENTENCE_ITERATE)),
            ("neg_mid_sentence_iterate", rng.choice(NEG_MID_SENTENCE_ITERATE)),
            ("neg_confusable", rng.choice(NEG_CONFUSABLE)),
            ("neg_general_speech", rng.choice(NEG_GENERAL_SPEECH)),
        ]
        for idx, (cat, text) in enumerate(items):
            rel = f"audio/macos/{cat}/{safe}_{idx}.wav"
            if rel in existing:
                continue
            with tempfile.NamedTemporaryFile(suffix=".aiff", delete=False) as tf:
                tmp = Path(tf.name)
            try:
                subprocess.run(["say", "-v", vname, "-o", str(tmp), text], check=True)
                dur = convert_to_wav16k(tmp, DATA_DIR / rel)
                if dur and dur > 0.15:
                    records.append(
                        {
                            "path": rel,
                            "split": split,
                            "category": cat,
                            "text": text,
                            "provider": "macos_say",
                            "voice": vname,
                            "accent": accent,
                            "style": "default",
                            "duration_s": round(dur, 3),
                        }
                    )
            except Exception:
                pass
            finally:
                tmp.unlink(missing_ok=True)
    if records:
        append_manifest(records)
        existing.update(r["path"] for r in records)
    print(f"[macos] Done ({len(records)} clips).", flush=True)


# ---------------------------------------------------------------------------
# 4. OpenAI gpt-4o-mini-tts (steerable accents, whispers, casual, commanding!)
# ---------------------------------------------------------------------------

OPENAI_VOICES_TRAIN = [
    ("alloy", "en-US", "Speak clearly at a normal conversational pace."),
    ("ash", "en-US", "Speak casually like talking to a smart speaker across the room."),
    ("coral", "en-GB", "Speak with a natural British English accent."),
    ("echo", "en-US", "Speak quickly and briskly."),
    ("fable", "en-AU", "Speak with a relaxed Australian accent."),
    ("onyx", "en-US", "Speak in a deep, calm, slightly quiet voice."),
]

OPENAI_VOICES_TEST = [
    ("nova", "en-US", "Speak naturally like addressing a home assistant."),
    ("sage", "en-GB", "Speak with a crisp British accent, conversational."),
    ("shimmer", "en-US", "Speak softly, almost whispering, as if late at night."),
    ("verse", "en-IN", "Speak with a clear Indian English accent."),
    ("ballad", "en-US", "Speak enthusiastically and slightly fast."),
]


def collect_openai_tts(existing: set) -> None:
    api_key = os.environ.get("OPENAI_API_KEY", "").strip()
    if not api_key:
        print("[openai_tts] Skipping: OPENAI_API_KEY not set", flush=True)
        return
    rng = random.Random(303)
    jobs = []
    for split, vlist in [("train", OPENAI_VOICES_TRAIN), ("test", OPENAI_VOICES_TEST)]:
        for voice, accent, instr in vlist:
            items = [
                ("pos_iterate_solo", rng.choice(POS_ITERATE_SOLO), instr),
                ("pos_iterate_cmd", rng.choice(POS_ITERATE_CMD), instr),
                ("pos_iterate_cmd", rng.choice(POS_ITERATE_CMD), instr),
                ("pos_ok_iterate_solo", rng.choice(POS_OK_ITERATE_SOLO), instr),
                ("pos_ok_iterate_cmd", rng.choice(POS_OK_ITERATE_CMD), instr),
                ("neg_mid_sentence_iterate", rng.choice(NEG_MID_SENTENCE_ITERATE), instr),
                ("neg_mid_sentence_iterate", rng.choice(NEG_MID_SENTENCE_ITERATE), instr),
                ("neg_confusable", rng.choice(NEG_CONFUSABLE), instr),
                ("neg_general_speech", rng.choice(NEG_GENERAL_SPEECH), instr),
            ]
            for idx, (cat, text, style) in enumerate(items):
                rel = f"audio/openai_tts/{cat}/{voice}_{idx}.wav"
                if rel not in existing:
                    jobs.append((rel, split, cat, text, voice, accent, style))

    print(f"[openai_tts] Synthesizing {len(jobs)} clips via gpt-4o-mini-tts...", flush=True)
    records: List[Dict] = []

    def do_one(job):
        rel, split, cat, text, voice, accent, style = job
        resp = requests.post(
            "https://api.openai.com/v1/audio/speech",
            headers={"Authorization": f"Bearer {api_key}", "Content-Type": "application/json"},
            json={
                "model": "gpt-4o-mini-tts",
                "voice": voice,
                "input": text,
                "instructions": style,
                "response_format": "wav",
            },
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
                return {
                    "path": rel,
                    "split": split,
                    "category": cat,
                    "text": text,
                    "provider": "openai_tts",
                    "voice": voice,
                    "accent": accent,
                    "style": style[:40],
                    "duration_s": round(dur, 3),
                }
        finally:
            tmp.unlink(missing_ok=True)
        return None

    with ThreadPoolExecutor(max_workers=6) as ex:
        for res in ex.map(do_one, jobs):
            if res:
                records.append(res)

    if records:
        append_manifest(records)
        existing.update(r["path"] for r in records)
    print(f"[openai_tts] Done ({len(records)} clips).", flush=True)


# ---------------------------------------------------------------------------
# 5. OpenAI Realtime API (true conversational realtime voice generation!)
# ---------------------------------------------------------------------------

async def _realtime_say(api_key: str, voice: str, phrase: str) -> Optional[np.ndarray]:
    import websockets

    url = "wss://api.openai.com/v1/realtime?model=gpt-4o-mini-realtime-preview"
    headers = {"Authorization": f"Bearer {api_key}", "OpenAI-Beta": "realtime=v1"}
    pcm_chunks: List[bytes] = []
    try:
        async with websockets.connect(url, additional_headers=headers, open_timeout=15) as ws:
            await ws.send(
                json.dumps(
                    {
                        "type": "session.update",
                        "session": {
                            "modalities": ["audio", "text"],
                            "voice": voice,
                            "output_audio_format": "pcm16",
                            "instructions": (
                                "You are a voice actor recording short audio clips. "
                                "Say ONLY the exact phrase requested by the user, naturally and clearly, "
                                "with no extra words before or after."
                            ),
                        },
                    }
                )
            )
            await ws.send(
                json.dumps(
                    {
                        "type": "conversation.item.create",
                        "item": {
                            "type": "message",
                            "role": "user",
                            "content": [{"type": "input_text", "text": f"Say exactly: {phrase}"}],
                        },
                    }
                )
            )
            await ws.send(json.dumps({"type": "response.create", "response": {"modalities": ["audio", "text"]}}))
            while True:
                raw = await asyncio.wait_for(ws.recv(), timeout=20)
                ev = json.loads(raw)
                t = ev.get("type", "")
                if t == "response.audio.delta":
                    pcm_chunks.append(base64.b64decode(ev["delta"]))
                elif t in ("response.done", "error"):
                    break
    except Exception as e:
        print(f"[openai_realtime] err ({voice}): {e}", flush=True)
        return None
    if not pcm_chunks:
        return None
    # Realtime PCM16 is 24 kHz mono
    return np.frombuffer(b"".join(pcm_chunks), dtype=np.int16)


def collect_openai_realtime(existing: set) -> None:
    api_key = os.environ.get("OPENAI_API_KEY", "").strip()
    if not api_key:
        print("[openai_realtime] Skipping: OPENAI_API_KEY not set", flush=True)
        return
    # Held-out test set from Realtime API!
    rt_jobs = [
        ("pos_iterate_solo", "Iterate.", "alloy"),
        ("pos_iterate_solo", "Iterate?", "ash"),
        ("pos_iterate_cmd", "Iterate, turn on the lights.", "coral"),
        ("pos_iterate_cmd", "Iterate, what's the weather today?", "echo"),
        ("pos_iterate_cmd", "Iterate, set a timer for five minutes.", "sage"),
        ("pos_iterate_cmd", "Iterate, play some music.", "shimmer"),
        ("pos_iterate_cmd", "Iterate, what time is it?", "verse"),
        ("pos_iterate_cmd", "Iterate, remind me to call Mom.", "ballad"),
        ("pos_ok_iterate_solo", "Okay, iterate.", "alloy"),
        ("pos_ok_iterate_cmd", "Okay, iterate, turn on the lights.", "coral"),
        ("pos_ok_iterate_cmd", "OK iterate, what's the weather?", "sage"),
        ("pos_ok_iterate_cmd", "Okay, iterate, play some jazz.", "verse"),
        ("neg_mid_sentence_iterate", "We need to iterate on this design before Friday.", "alloy"),
        ("neg_mid_sentence_iterate", "Let's iterate quickly and ship it.", "ash"),
        ("neg_mid_sentence_iterate", "You can iterate over the items in the list.", "coral"),
        ("neg_mid_sentence_iterate", "The team decided to iterate one more time.", "echo"),
        ("neg_mid_sentence_iterate", "Okay, let's iterate on that tomorrow.", "sage"),
        ("neg_mid_sentence_iterate", "Always iterate based on user feedback.", "shimmer"),
        ("neg_confusable", "Iteration number three is ready.", "verse"),
        ("neg_confusable", "Okay, turn on the lights.", "ballad"),
    ]
    todo = []
    for idx, (cat, text, voice) in enumerate(rt_jobs):
        rel = f"audio/openai_realtime/{cat}/{voice}_{idx}.wav"
        if rel not in existing:
            todo.append((rel, cat, text, voice))
    if not todo:
        print("[openai_realtime] Already collected.", flush=True)
        return
    print(f"[openai_realtime] Generating {len(todo)} clips via OpenAI Realtime API...", flush=True)

    async def runner():
        records: List[Dict] = []
        sem = asyncio.Semaphore(3)

        async def do_one(item):
            rel, cat, text, voice = item
            async with sem:
                pcm24 = await _realtime_say(api_key, voice, text)
                if pcm24 is not None and len(pcm24) > 2400:
                    dur = write_pcm16_wav(pcm24, 24000, DATA_DIR / rel)
                    if dur > 0.15:
                        records.append(
                            {
                                "path": rel,
                                "split": "test",
                                "category": cat,
                                "text": text,
                                "provider": "openai_realtime",
                                "voice": voice,
                                "accent": "en-US",
                                "style": "realtime",
                                "duration_s": round(dur, 3),
                            }
                        )

        await asyncio.gather(*(do_one(j) for j in todo))
        if records:
            append_manifest(records)
            existing.update(r["path"] for r in records)
        print(f"[openai_realtime] Done ({len(records)} clips).", flush=True)

    asyncio.run(runner())


# ---------------------------------------------------------------------------
# 6. Cloudflare Workers AI (@cf/deepgram/aura-2-en)
# ---------------------------------------------------------------------------

CF_AURA_TRAIN = ["thalia", "apollo", "andromeda", "arcas", "helena", "orion", "luna", "zeus"]
CF_AURA_TEST = ["athena", "atlas", "aurora", "draco", "hera", "hermes", "iris", "orpheus"]


def collect_cloudflare_ai(existing: set) -> None:
    acct = os.environ.get("CLOUDFLARE_ACCOUNT_ID", "").strip()
    token = os.environ.get("CLOUDFLARE_API_TOKEN", "").strip()
    if not acct or not token:
        print("[cloudflare_ai] Skipping: CLOUDFLARE_ACCOUNT_ID / CLOUDFLARE_API_TOKEN not set", flush=True)
        return
    rng = random.Random(404)
    jobs = []
    for split, voices in [("train", CF_AURA_TRAIN), ("test", CF_AURA_TEST)]:
        for voice in voices:
            items = [
                ("pos_iterate_solo", rng.choice(POS_ITERATE_SOLO)),
                ("pos_iterate_cmd", rng.choice(POS_ITERATE_CMD)),
                ("pos_iterate_cmd", rng.choice(POS_ITERATE_CMD)),
                ("pos_ok_iterate_solo", rng.choice(POS_OK_ITERATE_SOLO)),
                ("pos_ok_iterate_cmd", rng.choice(POS_OK_ITERATE_CMD)),
                ("neg_mid_sentence_iterate", rng.choice(NEG_MID_SENTENCE_ITERATE)),
                ("neg_mid_sentence_iterate", rng.choice(NEG_MID_SENTENCE_ITERATE)),
                ("neg_confusable", rng.choice(NEG_CONFUSABLE)),
                ("neg_general_speech", rng.choice(NEG_GENERAL_SPEECH)),
            ]
            for idx, (cat, text) in enumerate(items):
                rel = f"audio/cloudflare_aura/{cat}/{voice}_{idx}.wav"
                if rel not in existing:
                    jobs.append((rel, split, cat, text, voice))

    print(f"[cloudflare_ai] Synthesizing {len(jobs)} clips via @cf/deepgram/aura-2-en...", flush=True)
    url = f"https://api.cloudflare.com/client/v4/accounts/{acct}/ai/run/@cf/deepgram/aura-2-en"
    records: List[Dict] = []

    def do_one(job):
        rel, split, cat, text, voice = job
        resp = requests.post(
            url,
            headers={"Authorization": f"Bearer {token}", "Content-Type": "application/json"},
            json={"text": text, "speaker": voice},
            timeout=30,
        )
        if resp.status_code != 200 or len(resp.content) < 500:
            return None
        with tempfile.NamedTemporaryFile(suffix=".mp3", delete=False) as tf:
            tmp = Path(tf.name)
            tf.write(resp.content)
        try:
            dur = convert_to_wav16k(tmp, DATA_DIR / rel)
            if dur and dur > 0.15:
                return {
                    "path": rel,
                    "split": split,
                    "category": cat,
                    "text": text,
                    "provider": "cloudflare_aura2",
                    "voice": voice,
                    "accent": "en-US",
                    "style": "aura-2-en",
                    "duration_s": round(dur, 3),
                }
        finally:
            tmp.unlink(missing_ok=True)
        return None

    with ThreadPoolExecutor(max_workers=6) as ex:
        for res in ex.map(do_one, jobs):
            if res:
                records.append(res)

    if records:
        append_manifest(records)
        existing.update(r["path"] for r in records)
    print(f"[cloudflare_ai] Done ({len(records)} clips).", flush=True)


# ---------------------------------------------------------------------------
# 7. Real Human YouTube Audio (real 'iterate' clips + continuous negative speech)
# ---------------------------------------------------------------------------

def _parse_vtt_iterate_windows(vtt_path: Path) -> List[Tuple[float, float, str]]:
    """Find timestamps in YouTube VTT captions containing the exact word 'iterate'."""
    text = vtt_path.read_text(encoding="utf-8", errors="ignore")
    blocks = re.split(r"\n\s*\n", text)
    hits: List[Tuple[float, float, str]] = []

    def ts_to_sec(ts: str) -> float:
        parts = ts.strip().split(":")
        if len(parts) == 3:
            return int(parts[0]) * 3600 + int(parts[1]) * 60 + float(parts[2])
        return int(parts[0]) * 60 + float(parts[1])

    for b in blocks:
        m = re.search(r"(\d{2}:\d{2}:\d{2}\.\d{3})\s*-->\s*(\d{2}:\d{2}:\d{2}\.\d{3})", b)
        if not m:
            continue
        start = ts_to_sec(m.group(1))
        end = ts_to_sec(m.group(2))
        clean = re.sub(r"<[^>]+>", "", b[m.end():]).replace("\n", " ").strip()
        clean = re.sub(r"\s+", " ", clean)
        if re.search(r"\biterate\b", clean, flags=re.IGNORECASE):
            # Deduplicate overlapping rolling captions
            if hits and abs(start - hits[-1][0]) < 2.5:
                continue
            hits.append((max(0.0, start - 0.6), end + 0.8, clean))
    return hits


def collect_youtube(existing: set) -> None:
    yt_dir = DATA_DIR / "youtube_raw"
    yt_dir.mkdir(parents=True, exist_ok=True)
    records: List[Dict] = []

    # 7a. Search for real talks/tutorials where people say "iterate"
    search_queries = [
        "ytsearch4:how to iterate on a product startup yc talk",
        "ytsearch3:python iterate over list tutorial",
    ]
    vid_ids: List[str] = []
    for q in search_queries:
        res = subprocess.run(
            ["yt-dlp", "--get-id", "--match-filter", "duration < 1200 & duration > 120", q],
            capture_output=True,
            text=True,
            timeout=45,
        )
        for line in res.stdout.splitlines():
            vid = line.strip()
            if vid and vid not in vid_ids:
                vid_ids.append(vid)

    print(f"[youtube] Inspecting {len(vid_ids)} videos for real 'iterate' utterances...", flush=True)
    clip_count = 0
    for vid in vid_ids[:6]:
        if clip_count >= 35:
            break
        vtt_glob = list(yt_dir.glob(f"{vid}*.vtt"))
        if not vtt_glob:
            subprocess.run(
                [
                    "yt-dlp", "--skip-download", "--write-auto-subs", "--write-subs",
                    "--sub-lang", "en", "--sub-format", "vtt",
                    "-o", str(yt_dir / f"{vid}.%(ext)s"),
                    f"https://www.youtube.com/watch?v={vid}",
                ],
                capture_output=True,
                timeout=45,
            )
            vtt_glob = list(yt_dir.glob(f"{vid}*.vtt"))
        if not vtt_glob:
            continue
        hits = _parse_vtt_iterate_windows(vtt_glob[0])
        if not hits:
            continue
        wav_full = yt_dir / f"{vid}.wav"
        if not wav_full.exists():
            raw_out = yt_dir / f"{vid}.m4a"
            subprocess.run(
                [
                    "yt-dlp", "-f", "bestaudio[ext=m4a]/bestaudio",
                    "-o", str(raw_out),
                    f"https://www.youtube.com/watch?v={vid}",
                ],
                capture_output=True,
                timeout=90,
            )
            if raw_out.exists():
                convert_to_wav16k(raw_out, wav_full)
                raw_out.unlink(missing_ok=True)
        if not wav_full.exists():
            continue

        # Also keep a 3-minute continuous slice for realistic FA/hr evaluation or background noise!
        for hi, (s, e, caption) in enumerate(hits[:8]):
            dur = min(4.5, max(1.5, e - s))
            rel = f"audio/youtube/neg_mid_sentence_iterate/{vid}_{hi}.wav"
            if rel in existing:
                clip_count += 1
                continue
            out_wav = DATA_DIR / rel
            out_wav.parent.mkdir(parents=True, exist_ok=True)
            subprocess.run(
                [
                    "ffmpeg", "-y", "-hide_banner", "-loglevel", "error",
                    "-ss", f"{s:.2f}", "-t", f"{dur:.2f}",
                    "-i", str(wav_full),
                    "-ac", "1", "-ar", str(SAMPLE_RATE), "-c:a", "pcm_s16le",
                    str(out_wav),
                ],
                capture_output=True,
            )
            if out_wav.exists():
                records.append(
                    {
                        "path": rel,
                        "split": "test",
                        "category": "neg_mid_sentence_iterate",
                        "text": caption[:120],
                        "provider": "youtube_real",
                        "voice": vid,
                        "accent": "real-human",
                        "style": "youtube-mid-sentence",
                        "duration_s": round(dur, 3),
                    }
                )
                clip_count += 1

    # 7b. Real continuous negative audio (podcasts / news / casual conversation) for FA/hr & noise aug
    neg_queries = [
        ("ytsearch2:bbc world news podcast english", "test"),
        ("ytsearch2:daily casual conversation podcast english", "train"),
    ]
    for q, split in neg_queries:
        res = subprocess.run(
            ["yt-dlp", "--get-id", "--match-filter", "duration < 1800 & duration > 300", q],
            capture_output=True,
            text=True,
            timeout=45,
        )
        for vid in res.stdout.splitlines()[:2]:
            vid = vid.strip()
            if not vid:
                continue
            rel = f"audio/youtube/neg_continuous/{split}_{vid}.wav"
            if rel in existing:
                continue
            raw_out = yt_dir / f"neg_{vid}.m4a"
            subprocess.run(
                [
                    "yt-dlp", "-f", "bestaudio[ext=m4a]/bestaudio",
                    "-o", str(raw_out),
                    f"https://www.youtube.com/watch?v={vid}",
                ],
                capture_output=True,
                timeout=90,
            )
            if raw_out.exists():
                out_wav = DATA_DIR / rel
                out_wav.parent.mkdir(parents=True, exist_ok=True)
                # Take up to 10 minutes per video (600 s)
                subprocess.run(
                    [
                        "ffmpeg", "-y", "-hide_banner", "-loglevel", "error",
                        "-i", str(raw_out), "-t", "600",
                        "-ac", "1", "-ar", str(SAMPLE_RATE), "-c:a", "pcm_s16le",
                        str(out_wav),
                    ],
                    capture_output=True,
                )
                raw_out.unlink(missing_ok=True)
                if out_wav.exists():
                    info = sf.info(str(out_wav))
                    records.append(
                        {
                            "path": rel,
                            "split": split,
                            "category": "neg_continuous",
                            "text": f"YouTube continuous speech ({vid})",
                            "provider": "youtube_real",
                            "voice": vid,
                            "accent": "real-human",
                            "style": "continuous-speech",
                            "duration_s": round(float(info.duration), 2),
                        }
                    )

    if records:
        append_manifest(records)
        existing.update(r["path"] for r in records)
    print(f"[youtube] Done ({len(records)} new clips).", flush=True)


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument(
        "--sources",
        nargs="+",
        default=["piper", "edge", "macos", "openai", "realtime", "cloudflare", "youtube"],
    )
    parser.add_argument("--piper-speakers", type=int, default=180)
    args = parser.parse_args()

    AUDIO_DIR.mkdir(parents=True, exist_ok=True)
    existing = load_existing_paths()
    print(f"Starting data collection (existing={len(existing)} clips)...", flush=True)

    if "piper" in args.sources:
        collect_piper(existing, n_speakers=args.piper_speakers)
    if "edge" in args.sources:
        collect_edge(existing)
    if "macos" in args.sources:
        collect_macos(existing)
    if "openai" in args.sources:
        collect_openai_tts(existing)
    if "realtime" in args.sources:
        collect_openai_realtime(existing)
    if "cloudflare" in args.sources:
        collect_cloudflare_ai(existing)
    if "youtube" in args.sources:
        collect_youtube(existing)

    total = len(load_existing_paths())
    print(f"Collection complete! Total manifest entries: {total}", flush=True)


if __name__ == "__main__":
    main()
