"""Collect high-realism voice data from ElevenLabs, Gemini 2.5 TTS, OpenAI Realtime GA, and YouTube.

Run with:
  doppler run --project voice --config dev -- wakeword-lab/.venv/bin/python wakeword-lab/src/collect_premium.py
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
import tempfile
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from typing import Dict, List, Optional, Tuple

import numpy as np
import requests
import soundfile as sf

from collect_data import (
    DATA_DIR,
    NEG_CONFUSABLE,
    NEG_GENERAL_SPEECH,
    NEG_MID_SENTENCE_ITERATE,
    POS_ITERATE_CMD,
    POS_ITERATE_SOLO,
    POS_OK_ITERATE_CMD,
    POS_OK_ITERATE_SOLO,
    SAMPLE_RATE,
    append_manifest,
    convert_to_wav16k,
    load_existing_paths,
    write_pcm16_wav,
)


# ---------------------------------------------------------------------------
# 1. ElevenLabs TTS (real diverse voices from /v1/voices)
# ---------------------------------------------------------------------------

def collect_elevenlabs(existing: set, max_voices: int = 20) -> None:
    api_key = os.environ.get("ELEVENLABS_API_KEY", "").strip()
    if not api_key:
        print("[elevenlabs] Skipping: ELEVENLABS_API_KEY not set", flush=True)
        return

    r = requests.get(
        "https://api.elevenlabs.io/v1/voices",
        headers={"xi-api-key": api_key},
        timeout=20,
    )
    if r.status_code != 200:
        print(f"[elevenlabs] Failed to list voices: {r.status_code} {r.text[:200]}", flush=True)
        return

    voices = r.json().get("voices", [])
    # Prefer English voices with diverse accents
    en_voices = []
    for v in voices:
        vid = v.get("voice_id")
        name = v.get("name", vid)
        labels = v.get("labels") or {}
        accent = labels.get("accent", "unknown")
        if vid:
            en_voices.append((vid, name, accent))
    if not en_voices:
        print("[elevenlabs] No voices returned", flush=True)
        return

    rng = random.Random(505)
    rng.shuffle(en_voices)
    chosen = en_voices[:max_voices]
    n_train = max(1, int(len(chosen) * 0.55))
    n_val = max(1, int(len(chosen) * 0.15))

    jobs = []
    for vi, (vid, vname, accent) in enumerate(chosen):
        split = "train" if vi < n_train else ("val" if vi < n_train + n_val else "test")
        safe = re.sub(r"[^a-zA-Z0-9]+", "_", vname).strip("_")[:24]
        items = [
            ("pos_iterate_solo", rng.choice(POS_ITERATE_SOLO), "eleven_flash_v2_5", 0.55),
            ("pos_iterate_solo", rng.choice(POS_ITERATE_SOLO), "eleven_multilingual_v2", 0.35),
            ("pos_iterate_cmd", rng.choice(POS_ITERATE_CMD), "eleven_flash_v2_5", 0.50),
            ("pos_iterate_cmd", rng.choice(POS_ITERATE_CMD), "eleven_multilingual_v2", 0.45),
            ("pos_ok_iterate_solo", rng.choice(POS_OK_ITERATE_SOLO), "eleven_flash_v2_5", 0.55),
            ("pos_ok_iterate_cmd", rng.choice(POS_OK_ITERATE_CMD), "eleven_multilingual_v2", 0.50),
            ("neg_mid_sentence_iterate", rng.choice(NEG_MID_SENTENCE_ITERATE), "eleven_flash_v2_5", 0.50),
            ("neg_mid_sentence_iterate", rng.choice(NEG_MID_SENTENCE_ITERATE), "eleven_multilingual_v2", 0.45),
            ("neg_confusable", rng.choice(NEG_CONFUSABLE), "eleven_flash_v2_5", 0.55),
            ("neg_general_speech", rng.choice(NEG_GENERAL_SPEECH), "eleven_flash_v2_5", 0.55),
        ]
        for idx, (cat, text, model_id, stab) in enumerate(items):
            rel = f"audio/elevenlabs/{cat}/{safe}_{idx}.wav"
            if rel not in existing:
                jobs.append((rel, split, cat, text, vid, vname, accent, model_id, stab))

    print(f"[elevenlabs] Synthesizing {len(jobs)} clips across {len(chosen)} voices...", flush=True)
    records: List[Dict] = []

    def do_one(job):
        rel, split, cat, text, vid, vname, accent, model_id, stab = job
        for attempt in range(2):
            resp = requests.post(
                f"https://api.elevenlabs.io/v1/text-to-speech/{vid}?output_format=pcm_16000",
                headers={
                    "xi-api-key": api_key,
                    "Content-Type": "application/json",
                    "Accept": "application/octet-stream",
                },
                json={
                    "text": text,
                    "model_id": model_id,
                    "voice_settings": {"stability": stab, "similarity_boost": 0.75},
                },
                timeout=30,
            )
            if resp.status_code == 429:
                time.sleep(2.0)
                continue
            if resp.status_code != 200 or len(resp.content) < 640:
                return None
            raw = resp.content
            if len(raw) % 2 != 0:
                raw = raw[:-1]
            pcm = np.frombuffer(raw, dtype="<i2")
            dur = write_pcm16_wav(pcm, SAMPLE_RATE, DATA_DIR / rel)
            if dur > 0.15:
                return {
                    "path": rel,
                    "split": split,
                    "category": cat,
                    "text": text,
                    "provider": "elevenlabs",
                    "voice": vname,
                    "accent": accent,
                    "style": f"{model_id}/stab={stab}",
                    "duration_s": round(dur, 3),
                }
            return None
        return None

    with ThreadPoolExecutor(max_workers=4) as ex:
        for res in ex.map(do_one, jobs):
            if res:
                records.append(res)

    if records:
        append_manifest(records)
        existing.update(r["path"] for r in records)
    print(f"[elevenlabs] Done ({len(records)} clips).", flush=True)


# ---------------------------------------------------------------------------
# 2. Gemini 2.5 Flash TTS (20 distinct expressive voices!)
# ---------------------------------------------------------------------------

GEMINI_VOICES = [
    ("Zephyr", "en-US", "train", "Say naturally at a normal pace"),
    ("Puck", "en-US", "train", "Say casually and briskly"),
    ("Charon", "en-GB", "train", "Say with a relaxed British accent"),
    ("Kore", "en-US", "train", "Say clearly as if speaking to a smart speaker across the room"),
    ("Fenrir", "en-US", "train", "Say in a deep calm voice"),
    ("Leda", "en-AU", "train", "Say with a friendly Australian accent"),
    ("Orus", "en-US", "train", "Say slightly quickly, conversational"),
    ("Aoede", "en-GB", "train", "Say warmly with a British accent"),
    ("Callirrhoe", "en-IN", "train", "Say clearly with an Indian English accent"),
    ("Autonoe", "en-US", "train", "Say softly as if late at night"),
    ("Enceladus", "en-US", "val", "Say naturally and casually"),
    ("Iapetus", "en-GB", "val", "Say with a crisp British accent"),
    ("Umbriel", "en-US", "test", "Say casually like talking to a home assistant"),
    ("Algieba", "en-GB", "test", "Say with a natural British English accent"),
    ("Despina", "en-AU", "test", "Say with an Australian accent, conversational"),
    ("Erinome", "en-IN", "test", "Say with a clear Indian English accent"),
    ("Algenib", "en-US", "test", "Say briskly and slightly fast"),
    ("Rasalgethi", "en-US", "test", "Say quietly, almost whispering"),
    ("Laomedeia", "en-IE", "test", "Say with a gentle Irish accent"),
    ("Achernar", "en-US", "test", "Say enthusiastically and clearly"),
]


def collect_gemini_tts(existing: set) -> None:
    api_key = os.environ.get("GEMINI_API_KEY", "").strip()
    if not api_key:
        print("[gemini_tts] Skipping: GEMINI_API_KEY not set", flush=True)
        return
    rng = random.Random(606)
    jobs = []
    for voice, accent, split, style in GEMINI_VOICES:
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
            rel = f"audio/gemini_tts/{cat}/{voice}_{idx}.wav"
            if rel not in existing:
                jobs.append((rel, split, cat, text, voice, accent, style))

    print(f"[gemini_tts] Synthesizing {len(jobs)} clips across {len(GEMINI_VOICES)} Gemini voices...", flush=True)
    url = f"https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash-preview-tts:generateContent?key={api_key}"
    records: List[Dict] = []

    def do_one(job):
        rel, split, cat, text, voice, accent, style = job
        payload = {
            "contents": [{"parts": [{"text": f"{style}: {text}"}]}],
            "generationConfig": {
                "responseModalities": ["AUDIO"],
                "speechConfig": {
                    "voiceConfig": {"prebuiltVoiceConfig": {"voiceName": voice}}
                },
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
                body = resp.json()
                part = body["candidates"][0]["content"]["parts"][0]["inlineData"]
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
                pcm = np.frombuffer(raw, dtype="<i2")
                dur = write_pcm16_wav(pcm, sr, DATA_DIR / rel)
                if dur > 0.15:
                    return {
                        "path": rel,
                        "split": split,
                        "category": cat,
                        "text": text,
                        "provider": "gemini_tts",
                        "voice": voice,
                        "accent": accent,
                        "style": style[:40],
                        "duration_s": round(dur, 3),
                    }
            except Exception:
                time.sleep(1.0)
        return None

    with ThreadPoolExecutor(max_workers=4) as ex:
        for res in ex.map(do_one, jobs):
            if res:
                records.append(res)

    if records:
        append_manifest(records)
        existing.update(r["path"] for r in records)
    print(f"[gemini_tts] Done ({len(records)} clips).", flush=True)


# ---------------------------------------------------------------------------
# 3. OpenAI Realtime GA API (wss://api.openai.com/v1/realtime?model=gpt-realtime)
# ---------------------------------------------------------------------------

async def _realtime_ga_say(api_key: str, voice: str, phrase: str) -> Optional[np.ndarray]:
    import websockets

    url = "wss://api.openai.com/v1/realtime?model=gpt-realtime"
    headers = {"Authorization": f"Bearer {api_key}"}
    pcm_chunks: List[bytes] = []
    try:
        async with websockets.connect(url, additional_headers=headers, open_timeout=15) as ws:
            await ws.send(
                json.dumps(
                    {
                        "type": "session.update",
                        "session": {
                            "type": "realtime",
                            "output_modalities": ["audio"],
                            "audio": {
                                "output": {
                                    "voice": voice,
                                    "format": {"type": "audio/pcm", "rate": 24000},
                                }
                            },
                            "instructions": (
                                "You are recording voice samples. Say ONLY the exact phrase the user asks, "
                                "naturally as a human speaking in a room, with zero extra words."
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
            await ws.send(json.dumps({"type": "response.create"}))
            while True:
                raw = await asyncio.wait_for(ws.recv(), timeout=20)
                ev = json.loads(raw)
                t = ev.get("type", "")
                if t in ("response.output_audio.delta", "response.audio.delta"):
                    pcm_chunks.append(base64.b64decode(ev["delta"]))
                elif t in ("response.done", "error"):
                    if t == "error":
                        print(f"[openai_realtime] error ({voice}): {ev.get('error', {})}", flush=True)
                    break
    except Exception as e:
        print(f"[openai_realtime] err ({voice}): {e}", flush=True)
        return None
    if not pcm_chunks:
        return None
    return np.frombuffer(b"".join(pcm_chunks), dtype="<i2")


def collect_openai_realtime_ga(existing: set) -> None:
    api_key = os.environ.get("OPENAI_API_KEY", "").strip()
    if not api_key:
        print("[openai_realtime] Skipping: OPENAI_API_KEY not set", flush=True)
        return
    rt_jobs = [
        ("pos_iterate_solo", "Iterate.", "alloy"),
        ("pos_iterate_solo", "Iterate?", "ash"),
        ("pos_iterate_solo", "Iterate!", "marin"),
        ("pos_iterate_cmd", "Iterate, turn on the lights.", "coral"),
        ("pos_iterate_cmd", "Iterate, what's the weather today?", "echo"),
        ("pos_iterate_cmd", "Iterate, set a timer for five minutes.", "sage"),
        ("pos_iterate_cmd", "Iterate, play some music.", "shimmer"),
        ("pos_iterate_cmd", "Iterate, what time is it?", "verse"),
        ("pos_iterate_cmd", "Iterate, remind me to call Mom.", "ballad"),
        ("pos_iterate_cmd", "Iterate, tell me a joke.", "cedar"),
        ("pos_ok_iterate_solo", "Okay, iterate.", "alloy"),
        ("pos_ok_iterate_solo", "OK, iterate?", "ash"),
        ("pos_ok_iterate_cmd", "Okay, iterate, turn on the lights.", "coral"),
        ("pos_ok_iterate_cmd", "OK iterate, what's the weather?", "sage"),
        ("pos_ok_iterate_cmd", "Okay, iterate, play some jazz.", "verse"),
        ("pos_ok_iterate_cmd", "Okay, iterate, set an alarm.", "marin"),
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

    print(f"[openai_realtime] Generating {len(todo)} clips via OpenAI Realtime GA (gpt-realtime)...", flush=True)

    async def runner():
        records: List[Dict] = []
        sem = asyncio.Semaphore(3)

        async def do_one(item):
            rel, cat, text, voice = item
            async with sem:
                pcm24 = await _realtime_ga_say(api_key, voice, text)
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
                                "style": "gpt-realtime",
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
# 4. Expanded Real Human YouTube Audio (real "iterate" utterances from talks/podcasts)
# ---------------------------------------------------------------------------

def _parse_vtt_iterate(vtt_path: Path) -> List[Tuple[float, float, str]]:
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
            if hits and abs(start - hits[-1][0]) < 2.8:
                continue
            hits.append((max(0.0, start - 0.7), end + 0.9, clean))
    return hits


def collect_more_youtube(existing: set) -> None:
    yt_dir = DATA_DIR / "youtube_raw"
    yt_dir.mkdir(parents=True, exist_ok=True)
    queries = [
        "ytsearch5:startup iterate fast product design talk",
        "ytsearch5:software engineering iterate feedback podcast",
        "ytsearch4:javascript iterate over array object tutorial",
        "ytsearch4:game design iterate playtest talk",
    ]
    vids: List[str] = []
    for q in queries:
        try:
            res = subprocess.run(
                ["yt-dlp", "--get-id", "--match-filter", "duration < 1500 & duration > 90", q],
                capture_output=True,
                text=True,
                timeout=45,
            )
            for ln in res.stdout.splitlines():
                v = ln.strip()
                if v and v not in vids:
                    vids.append(v)
        except Exception:
            pass

    print(f"[youtube+] Scanning {len(vids)} additional videos for real human 'iterate' clips...", flush=True)
    records: List[Dict] = []
    new_clips = 0
    for vi, vid in enumerate(vids[:12]):
        if new_clips >= 60:
            break
        vtt_glob = list(yt_dir.glob(f"{vid}*.vtt"))
        if not vtt_glob:
            try:
                subprocess.run(
                    [
                        "yt-dlp", "--skip-download", "--write-auto-subs", "--write-subs",
                        "--sub-lang", "en", "--sub-format", "vtt",
                        "-o", str(yt_dir / f"{vid}.%(ext)s"),
                        f"https://www.youtube.com/watch?v={vid}",
                    ],
                    capture_output=True,
                    timeout=35,
                )
            except Exception:
                continue
            vtt_glob = list(yt_dir.glob(f"{vid}*.vtt"))
        if not vtt_glob:
            continue
        hits = _parse_vtt_iterate(vtt_glob[0])
        if not hits:
            continue

        wav_full = yt_dir / f"{vid}.wav"
        if not wav_full.exists():
            raw_out = yt_dir / f"{vid}.m4a"
            try:
                subprocess.run(
                    [
                        "yt-dlp", "-f", "bestaudio[ext=m4a]/bestaudio",
                        "-o", str(raw_out),
                        f"https://www.youtube.com/watch?v={vid}",
                    ],
                    capture_output=True,
                    timeout=90,
                )
            except Exception:
                continue
            if raw_out.exists():
                convert_to_wav16k(raw_out, wav_full)
                raw_out.unlink(missing_ok=True)
        if not wav_full.exists():
            continue

        # Put half the YouTube speakers in train (so model learns real human mid-sentence 'iterate'!) and half in strict test!
        split = "train" if (vi % 2 == 0) else "test"
        for hi, (s, e, caption) in enumerate(hits[:8]):
            dur = min(4.5, max(1.6, e - s))
            rel = f"audio/youtube/neg_mid_sentence_iterate/{vid}_{hi}.wav"
            if rel in existing:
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
                        "split": split,
                        "category": "neg_mid_sentence_iterate",
                        "text": caption[:120],
                        "provider": "youtube_real",
                        "voice": vid,
                        "accent": "real-human",
                        "style": "youtube-mid-sentence",
                        "duration_s": round(dur, 3),
                    }
                )
                new_clips += 1

    if records:
        append_manifest(records)
        existing.update(r["path"] for r in records)
    print(f"[youtube+] Done ({len(records)} new real human YouTube clips).", flush=True)


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument(
        "--sources",
        nargs="+",
        default=["elevenlabs", "gemini", "realtime", "youtube"],
    )
    args = parser.parse_args()
    existing = load_existing_paths()
    print(f"Starting premium collection (existing={len(existing)} clips)...", flush=True)
    if "elevenlabs" in args.sources:
        collect_elevenlabs(existing)
    if "gemini" in args.sources:
        collect_gemini_tts(existing)
    if "realtime" in args.sources:
        collect_openai_realtime_ga(existing)
    if "youtube" in args.sources:
        collect_more_youtube(existing)
    print(f"Premium collection complete! Total manifest entries: {len(load_existing_paths())}", flush=True)


if __name__ == "__main__":
    main()
