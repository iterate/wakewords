"""Reusable YouTube .vtt-matched mid-sentence hard-negative miner for any wake word.

Searches YouTube via yt-dlp for videos mentioning the target word/phrase, downloads
English auto/manual .vtt subtitles, finds exact timestamps where the word appears
MID-SENTENCE (not as a wake-word command), downloads only the short audio clips
around those timestamps, converts to 16 kHz mono PCM16 WAV, and appends to
data/manifest_youtube_hard_negs.jsonl (strictly split by video_id into train/test).

Usage:
  wakeword-lab/.venv/bin/python wakeword-lab/src/collect_youtube_hard_negs.py \
    --word iterate --category neg_mid_sentence_iterate --queries "how to iterate fast product" "iterate over array python" --max-clips 30
"""

from __future__ import annotations

import argparse
import hashlib
import json
import re
import subprocess
import tempfile
from pathlib import Path
from typing import Dict, List, Tuple

ROOT = Path(__file__).resolve().parent.parent
DATA_DIR = ROOT / "data"
MANIFEST_YT = DATA_DIR / "manifest_youtube_hard_negs.jsonl"
SAMPLE_RATE = 16000


def _ts_to_sec(ts: str) -> float:
    parts = ts.strip().replace(",", ".").split(":")
    if len(parts) == 3:
        return int(parts[0]) * 3600 + int(parts[1]) * 60 + float(parts[2])
    if len(parts) == 2:
        return int(parts[0]) * 60 + float(parts[1])
    return float(parts[0])


def parse_vtt_matches(vtt_text: str, pattern: re.Pattern) -> List[Tuple[float, float, str]]:
    """Return list of (start_s, end_s, clean_text) where pattern appears in VTT cues."""
    matches: List[Tuple[float, float, str]] = []
    blocks = re.split(r"\n\s*\n", vtt_text)
    seen_t: List[float] = []
    for blk in blocks:
        lines = [ln.strip() for ln in blk.splitlines() if ln.strip()]
        if len(lines) < 2:
            continue
        ts_line = next((ln for ln in lines if "-->" in ln), None)
        if not ts_line:
            continue
        m_ts = re.search(r"(\d{1,2}:\d{2}:\d{2}[.,]\d{3}|\d{1,2}:\d{2}[.,]\d{3})\s*-->\s*(\d{1,2}:\d{2}:\d{2}[.,]\d{3}|\d{1,2}:\d{2}[.,]\d{3})", ts_line)
        if not m_ts:
            continue
        t0, t1 = _ts_to_sec(m_ts.group(1)), _ts_to_sec(m_ts.group(2))
        text_lines = [ln for ln in lines if "-->" not in ln and not ln.startswith("WEBVTT") and not ln.isdigit()]
        clean = re.sub(r"<[^>]+>", "", " ".join(text_lines))
        clean = re.sub(r"\s+", " ", clean).strip()
        if not clean or not pattern.search(clean):
            continue
        # Deduplicate overlapping auto-caption rolling cues within 5 seconds
        if any(abs(t0 - prev) < 5.0 for prev in seen_t):
            continue
        seen_t.append(t0)
        matches.append((t0, t1, clean))
    return matches


def search_videos(query: str, per_query: int = 8) -> List[str]:
    cmd = [
        "yt-dlp",
        f"ytsearch{per_query}:{query}",
        "--flat-playlist",
        "--get-id",
        "--no-warnings",
        "--ignore-errors",
    ]
    try:
        res = subprocess.run(cmd, capture_output=True, text=True, timeout=30)
        return [ln.strip() for ln in res.stdout.splitlines() if ln.strip() and len(ln.strip()) == 11]
    except Exception:
        return []


def fetch_vtt(video_id: str, tmpdir: Path) -> Path | None:
    url = f"https://www.youtube.com/watch?v={video_id}"
    cmd = [
        "yt-dlp",
        "--skip-download",
        "--write-auto-sub",
        "--write-sub",
        "--sub-lang", "en,en-US,en-GB",
        "--sub-format", "vtt",
        "-o", str(tmpdir / "%(id)s.%(ext)s"),
        "--no-warnings",
        url,
    ]
    subprocess.run(cmd, capture_output=True, text=True, timeout=45)
    vtts = sorted(tmpdir.glob(f"{video_id}*.vtt"))
    return vtts[0] if vtts else None


def download_audio_clip(video_id: str, start_s: float, dur_s: float, out_wav: Path) -> float:
    url = f"https://www.youtube.com/watch?v={video_id}"
    # Resolve direct audio stream URL then let ffmpeg seek + clip cleanly
    res = subprocess.run(
        ["yt-dlp", "-f", "bestaudio/best", "-g", "--no-warnings", url],
        capture_output=True, text=True, timeout=30,
    )
    stream_url = next((ln.strip() for ln in res.stdout.splitlines() if ln.strip().startswith("http")), None)
    if not stream_url:
        return 0.0
    out_wav.parent.mkdir(parents=True, exist_ok=True)
    subprocess.run(
        [
            "ffmpeg", "-y", "-hide_banner", "-loglevel", "error",
            "-ss", f"{max(0.0, start_s):.2f}",
            "-t", f"{dur_s:.2f}",
            "-i", stream_url,
            "-ac", "1", "-ar", str(SAMPLE_RATE), "-c:a", "pcm_s16le",
            str(out_wav),
        ],
        check=True,
        timeout=45,
    )
    if not out_wav.exists() or out_wav.stat().st_size < 16000:
        out_wav.unlink(missing_ok=True)
        return 0.0
    return (out_wav.stat().st_size - 44) / (2.0 * SAMPLE_RATE)


def mine_word(word_regex: str, slug: str, category: str, queries: List[str], max_clips: int = 24) -> int:
    pattern = re.compile(word_regex, re.IGNORECASE)
    seen = set()
    if MANIFEST_YT.exists():
        seen = {json.loads(l)["path"] for l in MANIFEST_YT.read_text(encoding="utf-8").splitlines() if l.strip()}

    vids: List[str] = []
    for q in queries:
        for vid in search_videos(q, per_query=6):
            if vid not in vids:
                vids.append(vid)
    print(f"[yt-mine:{slug}] Found {len(vids)} candidate videos for /{word_regex}/", flush=True)

    added = 0
    with tempfile.TemporaryDirectory() as td:
        tdir = Path(td)
        for vid in vids:
            if added >= max_clips:
                break
            vtt = fetch_vtt(vid, tdir)
            if not vtt:
                continue
            matches = parse_vtt_matches(vtt.read_text(encoding="utf-8", errors="ignore"), pattern)
            if not matches:
                continue
            # Deterministic split by video_id: 70% train, 30% test (never leak same video across splits)
            h = int(hashlib.md5(vid.encode()).hexdigest()[:8], 16) % 10
            split = "test" if h < 3 else "train"
            for idx, (t0, t1, text) in enumerate(matches[:3]):
                if added >= max_clips:
                    break
                rel = f"audio/youtube_hard_negs/{slug}/{split}/{category}/{vid}_{idx}.wav"
                if rel in seen:
                    continue
                clip_start = max(0.0, t0 - 1.5)
                clip_dur = min(6.0, max(4.0, (t1 - t0) + 3.0))
                try:
                    dur = download_audio_clip(vid, clip_start, clip_dur, DATA_DIR / rel)
                except Exception:
                    dur = 0.0
                if dur >= 1.5:
                    rec = {
                        "path": rel,
                        "category": category,
                        "split": split,
                        "provider": "youtube_real",
                        "voice": f"yt_{vid}",
                        "accent": "en-real",
                        "text": text[:160],
                        "duration_s": round(dur, 3),
                    }
                    MANIFEST_YT.parent.mkdir(parents=True, exist_ok=True)
                    with MANIFEST_YT.open("a", encoding="utf-8") as f:
                        f.write(json.dumps(rec) + "\n")
                    seen.add(rel)
                    added += 1
                    print(f"  + [{split}] {vid} @{t0:.1f}s: {text[:70]}", flush=True)
    print(f"[yt-mine:{slug}] Added {added} real YouTube mid-sentence clips", flush=True)
    return added


def main() -> None:
    p = argparse.ArgumentParser()
    p.add_argument("--word", required=True, help="Regex matching target word in .vtt captions")
    p.add_argument("--slug", required=True, help="Short folder slug (e.g. tldraw, jeeves, iterate)")
    p.add_argument("--category", required=True, help="Manifest category (e.g. neg_mid_sentence_tldraw)")
    p.add_argument("--queries", nargs="+", required=True, help="YouTube search queries")
    p.add_argument("--max-clips", type=int, default=20)
    args = p.parse_args()
    mine_word(args.word, args.slug, args.category, args.queries, args.max_clips)


if __name__ == "__main__":
    main()
