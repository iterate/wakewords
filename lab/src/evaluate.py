"""Comprehensive held-out evaluation for quantized INT8 wake-word models.

Evaluates on strict held-out test voices/APIs (OpenAI Realtime, OpenAI TTS,
Cloudflare Aura-2, Edge TTS global accents, Piper held-out speakers, macOS,
and real human YouTube clips + continuous YouTube speech for FA/hr).
"""

from __future__ import annotations

import argparse
import json
from collections import defaultdict
from pathlib import Path
from typing import Dict, List, Tuple

import numpy as np
import soundfile as sf

from augment import augment_waveform
from features import HOP_LEN, SAMPLE_RATE, extract_features_float
from model import load_quantized_npz, streaming_forward_int8_ref

ROOT = Path(__file__).resolve().parent.parent
DATA_DIR = ROOT / "data"
MANIFEST_PATH = DATA_DIR / "manifest.jsonl"
RUNS_DIR = ROOT / "runs"


def run_detector(
    probs: np.ndarray, threshold: float, window_frames: int, cooldown_frames: int = 40
) -> Tuple[List[int], np.ndarray]:
    """Exact mirror of iterate_kit_tcn_detect() in wake_word_tcn.c."""
    win = max(1, int(window_frames))
    smooth = np.empty_like(probs)
    buf = np.zeros(win, dtype=np.float32)
    pos = 0
    count = 0
    cooldown = 0
    triggers: List[int] = []
    for t, p in enumerate(probs):
        buf[pos] = p
        pos = (pos + 1) % win
        if count < win:
            count += 1
        s = float(np.sum(buf[:count]) / float(count))
        smooth[t] = s
        if cooldown > 0:
            cooldown -= 1
            continue
        if count >= win and s >= threshold:
            triggers.append(t)
            cooldown = cooldown_frames
    return triggers, smooth


def load_feedback() -> Dict[str, str]:
    fb_path = DATA_DIR / "feedback.json"
    if not fb_path.exists():
        return {}
    try:
        return json.loads(fb_path.read_text(encoding="utf-8"))
    except Exception:
        return {}


def load_manifest_test() -> List[Dict]:
    feedback = load_feedback()
    items = []
    for mp in (
        MANIFEST_PATH,
        DATA_DIR / "manifest_jeeves.jsonl",
        DATA_DIR / "manifest_british_t.jsonl",
        DATA_DIR / "manifest_ok_tldraw.jsonl",
        DATA_DIR / "manifest_youtube_hard_negs.jsonl",
        DATA_DIR / "manifest_user.jsonl",
    ):
        if not mp.exists():
            continue
        with mp.open("r", encoding="utf-8") as f:
            for line in f:
                line = line.strip()
                if not line:
                    continue
                r = json.loads(line)
                if r["split"] != "test":
                    continue
                if feedback.get(r["path"]) == "bad":
                    continue
                p = DATA_DIR / r["path"]
                if p.exists():
                    r["abs_path"] = str(p)
                    r["feedback"] = feedback.get(r["path"], "")
                    items.append(r)
    return items


def evaluate_target(target: str, threshold_override: float | None = None) -> Dict:
    npz_path = RUNS_DIR / target / "model_int8.npz"
    qmodel, meta = load_quantized_npz(npz_path)
    threshold = threshold_override if threshold_override is not None else float(meta["threshold"])
    win_frames = int(meta["window_frames"])

    pos_cats_map = {
        "iterate": {"pos_iterate_solo", "pos_iterate_cmd"},
        "ok_iterate": {"pos_ok_iterate_solo", "pos_ok_iterate_cmd"},
        "jeeves": {"pos_jeeves_solo", "pos_jeeves_cmd"},
        "ok_jeeves": {"pos_ok_jeeves_solo", "pos_ok_jeeves_cmd"},
        "ok_tldraw": {"pos_ok_tldraw_solo", "pos_ok_tldraw_cmd"},
    }
    mid_cat_map = {
        "iterate": "neg_mid_sentence_iterate",
        "ok_iterate": "neg_mid_sentence_iterate",
        "jeeves": "neg_mid_sentence_jeeves",
        "ok_jeeves": "neg_mid_sentence_jeeves",
        "ok_tldraw": "neg_mid_sentence_tldraw",
    }
    pos_cats = pos_cats_map[target]
    mid_cat = mid_cat_map[target]

    test_records = load_manifest_test()
    short_recs = [r for r in test_records if r["category"] != "neg_continuous"]
    cont_recs = [r for r in test_records if r["category"] == "neg_continuous"]

    rng = np.random.default_rng(2026)
    clip_results = []
    by_category = defaultdict(lambda: {"total": 0, "triggered": 0, "triggered_noisy": 0})
    by_provider = defaultdict(lambda: {"pos_total": 0, "pos_hit": 0, "neg_total": 0, "neg_fp": 0})

    for r in short_recs:
        audio, sr = sf.read(r["abs_path"], dtype="float32")
        if audio.ndim > 1:
            audio = audio[:, 0]
        if sr != SAMPLE_RATE:
            continue
        # Prepend 0.6s quiet lead-in + 0.4s tail (realistic streaming context)
        lead = np.zeros(int(0.6 * SAMPLE_RATE), dtype=np.float32)
        tail = np.zeros(int(0.4 * SAMPLE_RATE), dtype=np.float32)
        wav_clean = np.concatenate([lead, audio, tail])
        feats_clean = extract_features_float(wav_clean)
        probs_clean = streaming_forward_int8_ref(qmodel, feats_clean)
        trigs_clean, smooth_clean = run_detector(probs_clean, threshold, win_frames)
        max_clean = float(np.max(smooth_clean)) if len(smooth_clean) else 0.0

        # Simulated far-field room + noise version
        wav_noisy = augment_waveform(wav_clean, rng, bg_pool=None, apply_rir_prob=0.8, apply_noise_prob=0.8)
        feats_noisy = extract_features_float(wav_noisy)
        probs_noisy = streaming_forward_int8_ref(qmodel, feats_noisy)
        trigs_noisy, smooth_noisy = run_detector(probs_noisy, threshold, win_frames)
        max_noisy = float(np.max(smooth_noisy)) if len(smooth_noisy) else 0.0

        is_pos = r["category"] in pos_cats
        hit_clean = len(trigs_clean) > 0
        hit_noisy = len(trigs_noisy) > 0

        cat = r["category"]
        by_category[cat]["total"] += 1
        if hit_clean:
            by_category[cat]["triggered"] += 1
        if hit_noisy:
            by_category[cat]["triggered_noisy"] += 1

        prov = r["provider"]
        if is_pos:
            by_provider[prov]["pos_total"] += 1
            if hit_clean:
                by_provider[prov]["pos_hit"] += 1
        else:
            by_provider[prov]["neg_total"] += 1
            if hit_clean:
                by_provider[prov]["neg_fp"] += 1

        clip_results.append(
            {
                "path": r["path"],
                "category": cat,
                "is_positive": is_pos,
                "provider": prov,
                "voice": r["voice"],
                "accent": r.get("accent", ""),
                "text": r["text"],
                "duration_s": r["duration_s"],
                "max_smooth_clean": round(max_clean, 4),
                "max_smooth_noisy": round(max_noisy, 4),
                "triggered_clean": hit_clean,
                "triggered_noisy": hit_noisy,
                "trigger_times_s": [round(t * 0.02, 2) for t in trigs_clean],
            }
        )

    # Continuous real YouTube audio FA/hr evaluation
    cont_total_sec = 0.0
    cont_false_accepts = 0
    cont_details = []
    for r in cont_recs:
        audio, sr = sf.read(r["abs_path"], dtype="float32")
        if audio.ndim > 1:
            audio = audio[:, 0]
        if sr != SAMPLE_RATE:
            continue
        dur = len(audio) / float(SAMPLE_RATE)
        feats = extract_features_float(audio)
        probs = streaming_forward_int8_ref(qmodel, feats)
        trigs, smooth = run_detector(probs, threshold, win_frames)
        cont_total_sec += dur
        cont_false_accepts += len(trigs)
        cont_details.append(
            {
                "path": r["path"],
                "duration_s": round(dur, 1),
                "false_accepts": len(trigs),
                "max_smooth": round(float(np.max(smooth)) if len(smooth) else 0.0, 4),
                "trigger_times_s": [round(t * 0.02, 2) for t in trigs],
            }
        )

    fa_per_hour = (cont_false_accepts / (cont_total_sec / 3600.0)) if cont_total_sec > 0 else 0.0

    pos_clips = [c for c in clip_results if c["is_positive"]]
    neg_clips = [c for c in clip_results if not c["is_positive"]]
    mid_clips = [c for c in clip_results if c["category"] == mid_cat]

    summary = {
        "target": target,
        "threshold": threshold,
        "window_frames": win_frames,
        "pos_total": len(pos_clips),
        "pos_recall_clean": round(sum(c["triggered_clean"] for c in pos_clips) / max(1, len(pos_clips)), 4),
        "pos_recall_noisy": round(sum(c["triggered_noisy"] for c in pos_clips) / max(1, len(pos_clips)), 4),
        "neg_total": len(neg_clips),
        "neg_fpr_clean": round(sum(c["triggered_clean"] for c in neg_clips) / max(1, len(neg_clips)), 4),
        "neg_fpr_noisy": round(sum(c["triggered_noisy"] for c in neg_clips) / max(1, len(neg_clips)), 4),
        "mid_sentence_total": len(mid_clips),
        "mid_sentence_rejection_clean": round(
            1.0 - sum(c["triggered_clean"] for c in mid_clips) / max(1, len(mid_clips)), 4
        ),
        "mid_sentence_rejection_noisy": round(
            1.0 - sum(c["triggered_noisy"] for c in mid_clips) / max(1, len(mid_clips)), 4
        ),
        "continuous_youtube_minutes": round(cont_total_sec / 60.0, 2),
        "continuous_youtube_false_accepts": cont_false_accepts,
        "fa_per_hour": round(fa_per_hour, 2),
        "by_category": dict(by_category),
        "by_provider": dict(by_provider),
        "continuous_details": cont_details,
        "clips": clip_results,
    }

    out_path = RUNS_DIR / target / "eval_report.json"
    out_path.write_text(json.dumps(summary, indent=2), encoding="utf-8")

    print(f"\n================ EVAL REPORT: {target} (th={threshold:.3f}, win={win_frames}) ================")
    print(f"Positive Recall (clean / room+noise): {summary['pos_recall_clean']*100:.1f}% / {summary['pos_recall_noisy']*100:.1f}% ({len(pos_clips)} clips)")
    print(f"Negative FPR    (clean / room+noise): {summary['neg_fpr_clean']*100:.1f}% / {summary['neg_fpr_noisy']*100:.1f}% ({len(neg_clips)} clips)")
    print(f"Mid-Sentence Rejection ({mid_cat}): {summary['mid_sentence_rejection_clean']*100:.1f}% clean / {summary['mid_sentence_rejection_noisy']*100:.1f}% noisy ({len(mid_clips)} clips)")
    print(f"Continuous YouTube Speech:            {cont_false_accepts} FAs over {summary['continuous_youtube_minutes']:.1f} min => {fa_per_hour:.2f} FA/hr")
    print("By Category:")
    for cat, st in sorted(by_category.items()):
        rate = st["triggered"] / max(1, st["total"]) * 100.0
        print(f"  {cat:28s}: {st['triggered']:3d}/{st['total']:3d} ({rate:5.1f}% clean, {st['triggered_noisy']:3d}/{st['total']:3d} noisy)")
    print("By Provider (clean):")
    for prov, st in sorted(by_provider.items()):
        pr = f"{st['pos_hit']}/{st['pos_total']}" if st["pos_total"] else "-"
        nr = f"{st['neg_fp']}/{st['neg_total']}" if st["neg_total"] else "-"
        print(f"  {prov:20s}: pos_hit={pr:8s}  neg_fp={nr:8s}")
    return summary


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--targets", nargs="+", default=["iterate", "ok_iterate"])
    parser.add_argument("--threshold", type=float, default=None)
    args = parser.parse_args()
    for t in args.targets:
        evaluate_target(t, args.threshold)


if __name__ == "__main__":
    main()
