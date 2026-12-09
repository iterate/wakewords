"""Train context-aware streaming INT8 wake-word TCN on Apple Silicon MPS.

Supports both targets:
  - 'iterate'     : triggers on standalone 'Iterate' or command-start 'Iterate, <cmd>',
                    rejects mid-sentence 'iterate', confusables, and general speech.
  - 'ok_iterate'  : triggers on 'Okay, iterate' / 'OK, iterate, <cmd>',
                    rejects standalone 'iterate', mid-sentence 'iterate', 'Okay, <other>', etc.

Produces:
  - runs/<target>/model.pt           (FP32 PyTorch checkpoint)
  - runs/<target>/model_int8.npz     (quantized INT8 weights + .json metadata)
  - c_runtime/model_<target>.h       (const C99 header for ESP32-S3 / HAVPE / host)
"""

from __future__ import annotations

import argparse
import json
import math
import random
import time
from pathlib import Path
from typing import Dict, List, Optional, Tuple

import numpy as np
import soundfile as sf
import torch
import torch.nn as nn
import torch.nn.functional as F
from torch.utils.data import DataLoader, Dataset

from augment import augment_waveform, detect_speech_bounds, spec_augment, speed_perturb
from features import HOP_LEN, N_MELS, SAMPLE_RATE, extract_features_float
from model import (
    StreamingWakeWordTCN,
    export_quantized_dict,
    save_quantized_npz,
    streaming_forward_int8_ref,
    write_c_header,
)

ROOT = Path(__file__).resolve().parent.parent
DATA_DIR = ROOT / "data"
MANIFEST_PATH = DATA_DIR / "manifest.jsonl"
RUNS_DIR = ROOT / "runs"
C_RUNTIME_DIR = ROOT / "c_runtime"

CLIP_SECONDS = 2.8
CLIP_SAMPLES = int(CLIP_SECONDS * SAMPLE_RATE)  # 44,800 samples = 140 frames
CLIP_FRAMES = CLIP_SAMPLES // HOP_LEN  # 140 frames @ 20ms


def load_feedback() -> Dict[str, str]:
    fb_path = DATA_DIR / "feedback.json"
    if not fb_path.exists():
        return {}
    try:
        return json.loads(fb_path.read_text(encoding="utf-8"))
    except Exception:
        return {}


def load_manifest() -> List[Dict]:
    feedback = load_feedback()
    items = []
    for mp in (
        MANIFEST_PATH,
        DATA_DIR / "manifest_jeeves.jsonl",
        DATA_DIR / "manifest_accents.jsonl",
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
                if feedback.get(r["path"]) == "bad":
                    continue
                p = DATA_DIR / r["path"]
                if p.exists():
                    r["abs_path"] = str(p)
                    r["feedback"] = feedback.get(r["path"], "")
                    items.append(r)
    return items


def load_wav_cache(records: List[Dict]) -> Dict[str, Tuple[np.ndarray, float, float]]:
    """Preload short clips into RAM (we have 128 GB!) with speech onset/offset bounds."""
    cache: Dict[str, Tuple[np.ndarray, float, float]] = {}
    for r in records:
        if r["category"] == "neg_continuous":
            continue
        p = r["abs_path"]
        if p in cache:
            continue
        try:
            audio, sr = sf.read(p, dtype="float32")
            if audio.ndim > 1:
                audio = audio[:, 0]
            if sr != SAMPLE_RATE or len(audio) < 1600:
                continue
            onset, offset = detect_speech_bounds(audio, sr)
            cache[p] = (audio, onset, offset)
        except Exception:
            pass
    return cache


def load_continuous_pool(records: List[Dict], split: str) -> List[np.ndarray]:
    pool: List[np.ndarray] = []
    for r in records:
        if r["category"] == "neg_continuous" and r["split"] == split:
            try:
                audio, sr = sf.read(r["abs_path"], dtype="float32")
                if audio.ndim > 1:
                    audio = audio[:, 0]
                if sr == SAMPLE_RATE and len(audio) > CLIP_SAMPLES:
                    pool.append(audio)
            except Exception:
                pass
    return pool


class WakeWordDataset(Dataset):
    """Dynamic augmented streaming dataset with explicit mid-sentence hard negatives."""

    def __init__(
        self,
        target: str,
        records: List[Dict],
        wav_cache: Dict[str, Tuple[np.ndarray, float, float]],
        bg_pool: List[np.ndarray],
        n_samples: int,
        is_train: bool,
        seed: int = 42,
    ):
        self.target = target
        self.wav_cache = wav_cache
        self.bg_pool = bg_pool
        self.n_samples = n_samples
        self.is_train = is_train
        self.seed = seed

        valid = [r for r in records if r["abs_path"] in wav_cache]
        if target == "iterate":
            self.pos_solo = [r for r in valid if r["category"] == "pos_iterate_solo"]
            self.pos_cmd = [r for r in valid if r["category"] == "pos_iterate_cmd"]
            self.neg_mid = [r for r in valid if r["category"] == "neg_mid_sentence_iterate"]
            self.neg_conf = [r for r in valid if r["category"] == "neg_confusable"]
            self.neg_gen = [r for r in valid if r["category"] == "neg_general_speech"]
        elif target == "ok_iterate":
            self.pos_solo = [r for r in valid if r["category"] == "pos_ok_iterate_solo"]
            self.pos_cmd = [r for r in valid if r["category"] == "pos_ok_iterate_cmd"]
            self.neg_mid = [
                r
                for r in valid
                if r["category"] in ("neg_mid_sentence_iterate", "pos_iterate_solo", "pos_iterate_cmd")
            ]
            self.neg_conf = [
                r
                for r in valid
                if r["category"] in ("neg_confusable", "pos_ok_jeeves_solo", "pos_ok_jeeves_cmd", "pos_jeeves_cmd")
            ]
            self.neg_gen = [r for r in valid if r["category"] == "neg_general_speech"]
        elif target == "jeeves":
            self.pos_solo = [r for r in valid if r["category"] == "pos_jeeves_solo"]
            self.pos_cmd = [r for r in valid if r["category"] == "pos_jeeves_cmd"]
            self.neg_mid = [r for r in valid if r["category"] == "neg_mid_sentence_jeeves"]
            self.neg_conf = [r for r in valid if r["category"] in ("neg_confusable_jeeves", "neg_confusable")]
            self.neg_gen = [
                r
                for r in valid
                if r["category"] in ("neg_general_speech", "pos_iterate_solo", "pos_iterate_cmd")
            ]
        elif target == "ok_jeeves":
            self.pos_solo = [r for r in valid if r["category"] == "pos_ok_jeeves_solo"]
            self.pos_cmd = [r for r in valid if r["category"] == "pos_ok_jeeves_cmd"]
            self.neg_mid = [
                r
                for r in valid
                if r["category"] in ("neg_mid_sentence_jeeves", "pos_jeeves_solo", "pos_jeeves_cmd")
            ]
            self.neg_conf = [r for r in valid if r["category"] in ("neg_confusable_jeeves", "neg_confusable")]
            self.neg_gen = [
                r
                for r in valid
                if r["category"] in ("neg_general_speech", "pos_ok_iterate_solo", "pos_ok_iterate_cmd")
            ]
        elif target == "ok_tldraw":
            self.pos_solo = [r for r in valid if r["category"] == "pos_ok_tldraw_solo"]
            self.pos_cmd = [r for r in valid if r["category"] == "pos_ok_tldraw_cmd"]
            self.neg_mid = [r for r in valid if r["category"] == "neg_mid_sentence_tldraw"]
            self.neg_conf = [
                r
                for r in valid
                if r["category"] in (
                    "neg_confusable_tldraw",
                    "pos_ok_iterate_solo",
                    "pos_ok_iterate_cmd",
                    "pos_ok_jeeves_solo",
                    "pos_ok_jeeves_cmd",
                )
            ]
            self.neg_gen = [
                r
                for r in valid
                if r["category"] in ("neg_general_speech", "neg_confusable", "pos_iterate_cmd", "pos_jeeves_cmd")
            ]
        else:
            raise ValueError(f"Unknown target: {target}")

        assert len(self.pos_solo) > 0 and len(self.pos_cmd) > 0, (
            f"Missing positive samples for {target}: solo={len(self.pos_solo)}, cmd={len(self.pos_cmd)}"
        )
        self.pos_solo_p = self._provider_probs(self.pos_solo)
        self.pos_cmd_p = self._provider_probs(self.pos_cmd)
        self.neg_mid_p = self._provider_probs(self.neg_mid)
        self.neg_conf_p = self._provider_probs(self.neg_conf)
        self.neg_gen_p = self._provider_probs(self.neg_gen)

    @staticmethod
    def _provider_probs(recs: List[Dict]) -> Optional[np.ndarray]:
        if not recs:
            return None
        # Upweight realistic neural APIs & real human YouTube so Piper doesn't drown them out
        weights_by_prov = {
            "user_recorded": 12.0,
            "gemini_tts": 5.0,
            "openai_tts": 5.0,
            "elevenlabs": 5.0,
            "cloudflare_aura2": 4.0,
            "youtube_real": 8.0,
            "edge_tts": 2.8,
            "macos_say": 1.0,
            "piper": 0.6,
        }
        vals = []
        for r in recs:
            w_i = weights_by_prov.get(r["provider"], 1.0)
            acc = r.get("accent", "en-US")
            if acc == "en-GB":
                w_i *= 3.2
            elif acc not in ("en-US", ""):
                w_i *= 2.2
            if r.get("feedback") == "good":
                w_i *= 1.5
            vals.append(w_i)
        w = np.array(vals, dtype=np.float64)
        return w / w.sum()

    def _pick(self, rng: np.random.Generator, recs: List[Dict], probs: Optional[np.ndarray]) -> Dict:
        idx = int(rng.choice(len(recs), p=probs))
        return recs[idx]

    def __len__(self) -> int:
        return self.n_samples

    def _trim_speech(self, audio: np.ndarray, onset: float, offset: float) -> np.ndarray:
        s = max(0, int((onset - 0.04) * SAMPLE_RATE))
        e = min(len(audio), int((offset + 0.06) * SAMPLE_RATE))
        return audio[s:e] if e > s + 1600 else audio

    def _place_in_window(self, clip: np.ndarray, start_sample: int) -> np.ndarray:
        buf = np.zeros(CLIP_SAMPLES, dtype=np.float32)
        if start_sample < 0:
            clip = clip[-start_sample:]
            start_sample = 0
        avail = CLIP_SAMPLES - start_sample
        if avail <= 0:
            return buf
        take = min(len(clip), avail)
        buf[start_sample : start_sample + take] = clip[:take]
        return buf

    def __getitem__(self, idx: int):
        rng = np.random.default_rng(self.seed + idx if not self.is_train else None)
        u = rng.random()

        # 38% Positive, 62% Negative (heavily weighted toward hard negatives!)
        if u < 0.38:
            is_pos = 1.0
            weight = 1.0
            if rng.random() < 0.38:
                # Solo wake word placed after 0.45..1.15s silence (optionally followed by a command!)
                rec = self._pick(rng, self.pos_solo, self.pos_solo_p)
                raw, onset, offset = self.wav_cache[rec["abs_path"]]
                speech = self._trim_speech(raw, onset, offset)
                if self.is_train and rng.random() < 0.5:
                    speech = speed_perturb(speech, float(rng.uniform(0.90, 1.12)))
                lead_s = float(rng.uniform(0.45, 1.15))
                start = int(lead_s * SAMPLE_RATE)
                buf = self._place_in_window(speech, start)
                end_s = min(CLIP_SECONDS - 0.1, (start + len(speech)) / float(SAMPLE_RATE))

                # 45% of solo positives: append a random command right after!
                if self.neg_gen and rng.random() < 0.45:
                    cmd_rec = self._pick(rng, self.neg_gen, self.neg_gen_p)
                    c_raw, c_on, c_off = self.wav_cache[cmd_rec["abs_path"]]
                    c_sp = self._trim_speech(c_raw, c_on, c_off)
                    gap = int(rng.uniform(0.04, 0.32) * SAMPLE_RATE)
                    c_start = start + len(speech) + gap
                    if c_start < CLIP_SAMPLES - 1600:
                        take = min(len(c_sp), CLIP_SAMPLES - c_start)
                        buf[c_start : c_start + take] += c_sp[:take]

                t0 = max(4, int(end_s * 50) - 4)
                t1 = min(CLIP_FRAMES - 1, int(end_s * 50) + 12)
            else:
                # Natural command-start TTS ("Iterate, turn on the lights.")
                rec = self._pick(rng, self.pos_cmd, self.pos_cmd_p)
                raw, onset, offset = self.wav_cache[rec["abs_path"]]
                speech = self._trim_speech(raw, onset, offset)
                if self.is_train and rng.random() < 0.5:
                    speech = speed_perturb(speech, float(rng.uniform(0.92, 1.10)))
                lead_s = float(rng.uniform(0.45, 0.95))
                start = int(lead_s * SAMPLE_RATE)
                buf = self._place_in_window(speech, start)
                onset_f = int(lead_s * 50)
                if self.target in ("iterate", "jeeves"):
                    # Single-word wake word at start of command finishes ~0.35s..0.95s after onset
                    t0 = min(CLIP_FRAMES - 8, onset_f + 14)
                    t1 = min(CLIP_FRAMES - 1, onset_f + 48)
                else:
                    # "okay, <word>" at start of command finishes ~0.65s..1.45s after onset
                    t0 = min(CLIP_FRAMES - 8, onset_f + 28)
                    t1 = min(CLIP_FRAMES - 1, onset_f + 74)
        else:
            is_pos = 0.0
            t0, t1 = 0, 0
            nu = rng.random()
            if nu < 0.32 and self.neg_mid:
                # Natural mid-sentence "iterate" (HARD NEGATIVE, weight=2.2)
                weight = 2.2
                rec = self._pick(rng, self.neg_mid, self.neg_mid_p)
                raw, onset, offset = self.wav_cache[rec["abs_path"]]
                speech = self._trim_speech(raw, onset, offset)
                if self.is_train and rng.random() < 0.5:
                    speech = speed_perturb(speech, float(rng.uniform(0.92, 1.10)))
                lead_s = float(rng.uniform(0.05, 0.50))
                buf = self._place_in_window(speech, int(lead_s * SAMPLE_RATE))
            elif nu < 0.48 and self.target in ("iterate", "jeeves") and self.neg_gen:
                # Synthetic mid-sentence splice: [0.5-1.2s random speech] + [solo "iterate"] + [optional tail]
                # Teaches the model that continuous speech right before "iterate" => DO NOT TRIGGER!
                weight = 2.4
                pre_rec = self._pick(rng, self.neg_gen, self.neg_gen_p)
                p_raw, p_on, p_off = self.wav_cache[pre_rec["abs_path"]]
                pre_sp = self._trim_speech(p_raw, p_on, p_off)
                pre_len = int(rng.uniform(0.45, 1.15) * SAMPLE_RATE)
                if len(pre_sp) > pre_len:
                    pre_sp = pre_sp[:pre_len]
                it_rec = self._pick(rng, self.pos_solo, self.pos_solo_p)
                i_raw, i_on, i_off = self.wav_cache[it_rec["abs_path"]]
                it_sp = self._trim_speech(i_raw, i_on, i_off)
                gap = int(rng.uniform(0.0, 0.08) * SAMPLE_RATE)
                # Normalize pre and it to same RMS so splice is acoustically seamless
                p_rms = float(np.sqrt(np.mean(pre_sp * pre_sp) + 1e-8))
                i_rms = float(np.sqrt(np.mean(it_sp * it_sp) + 1e-8))
                if p_rms > 1e-4 and i_rms > 1e-4:
                    it_sp = it_sp * (p_rms / i_rms)
                spliced = np.concatenate([pre_sp, np.zeros(gap, dtype=np.float32), it_sp])
                buf = self._place_in_window(spliced, int(rng.uniform(0.05, 0.35) * SAMPLE_RATE))
            elif nu < 0.72 and self.neg_conf:
                # Confusable words placed AT COMMAND START (with leading silence!)
                weight = 1.8
                rec = self._pick(rng, self.neg_conf, self.neg_conf_p)
                raw, onset, offset = self.wav_cache[rec["abs_path"]]
                speech = self._trim_speech(raw, onset, offset)
                lead_s = float(rng.uniform(0.35, 1.05))
                buf = self._place_in_window(speech, int(lead_s * SAMPLE_RATE))
            elif nu < 0.88 and self.neg_gen:
                # General speech placed AT COMMAND START (with leading silence!)
                weight = 1.2
                rec = self._pick(rng, self.neg_gen, self.neg_gen_p)
                raw, onset, offset = self.wav_cache[rec["abs_path"]]
                speech = self._trim_speech(raw, onset, offset)
                lead_s = float(rng.uniform(0.35, 1.05))
                buf = self._place_in_window(speech, int(lead_s * SAMPLE_RATE))
            elif self.bg_pool:
                # Real YouTube continuous speech/ambient crop!
                weight = 1.5
                src = self.bg_pool[int(rng.integers(0, len(self.bg_pool)))]
                start = int(rng.integers(0, max(1, len(src) - CLIP_SAMPLES)))
                buf = src[start : start + CLIP_SAMPLES].copy()
            else:
                weight = 1.0
                buf = np.zeros(CLIP_SAMPLES, dtype=np.float32)

        # Acoustic augmentation (room RIR, background noise, mic EQ, gain)
        if self.is_train:
            buf = augment_waveform(buf, rng, bg_pool=self.bg_pool, apply_rir_prob=0.55, apply_noise_prob=0.80)
        else:
            # Light deterministic noise on val
            buf = augment_waveform(buf, rng, bg_pool=self.bg_pool, apply_rir_prob=0.35, apply_noise_prob=0.45)

        feats = extract_features_float(buf)  # (CLIP_FRAMES, 40)
        if self.is_train and rng.random() < 0.45:
            feats = spec_augment(feats, rng)

        return (
            torch.from_numpy(feats.T.copy()),  # (40, T)
            torch.tensor(is_pos, dtype=torch.float32),
            torch.tensor(t0, dtype=torch.long),
            torch.tensor(t1, dtype=torch.long),
            torch.tensor(weight, dtype=torch.float32),
        )


def streaming_wake_word_loss(
    logits: torch.Tensor,
    is_pos: torch.Tensor,
    t0: torch.Tensor,
    t1: torch.Tensor,
    weight: torch.Tensor,
) -> torch.Tensor:
    """Context-aware MIL peak-window loss + online hard-negative mining."""
    B, T = logits.shape
    # 4-frame causal sliding-window average of logits (80 ms, crisp for command-start!)
    win_logits = F.avg_pool1d(F.pad(logits.unsqueeze(1), (3, 0)), kernel_size=4, stride=1).squeeze(1)

    total = logits.new_tensor(0.0)
    for i in range(B):
        w = weight[i]
        if is_pos[i] > 0.5:
            a = int(t0[i].item())
            b = max(a + 1, min(T, int(t1[i].item())))
            # Require the 5-frame window peak inside [a, b) to fire strongly
            peak_logit = torch.max(win_logits[i, a:b])
            pos_loss = F.binary_cross_entropy_with_logits(peak_logit, logits.new_tensor(1.0))

            # Suppress pre-wake-word frames (before a - 10) and far post-wake-word frames (after b + 14)
            outside_parts = []
            if a > 10:
                outside_parts.append(logits[i, : a - 10])
            if b + 14 < T:
                outside_parts.append(logits[i, b + 14 :])
            if outside_parts:
                out_l = torch.cat(outside_parts)
                out_bce = F.binary_cross_entropy_with_logits(out_l, torch.zeros_like(out_l), reduction="none")
                k = min(5, out_bce.numel())
                out_loss = out_bce.mean() + 1.5 * torch.topk(out_bce, k).values.mean()
            else:
                out_loss = logits.new_tensor(0.0)
            total = total + w * (2.0 * pos_loss + 0.6 * out_loss)
        else:
            # Negative: EVERY frame must be 0, with strong top-k online hard-negative mining!
            neg_bce = F.binary_cross_entropy_with_logits(
                logits[i], torch.zeros_like(logits[i]), reduction="none"
            )
            win_bce = F.binary_cross_entropy_with_logits(
                win_logits[i], torch.zeros_like(win_logits[i]), reduction="none"
            )
            k = min(6, T)
            hard_loss = torch.topk(neg_bce, k).values.mean() + torch.topk(win_bce, k).values.mean()
            total = total + w * (neg_bce.mean() + 2.0 * hard_loss)

    return total / float(B)


def calibrate_threshold(
    qmodel: Dict, val_records: List[Dict], wav_cache: Dict, target: str
) -> Tuple[float, int, Dict]:
    """Sweep window_frames & threshold on clean + lightly-noised val clips to find optimal operating point."""
    rng = np.random.default_rng(777)
    pos_cats_map = {
        "iterate": {"pos_iterate_solo", "pos_iterate_cmd"},
        "ok_iterate": {"pos_ok_iterate_solo", "pos_ok_iterate_cmd"},
        "jeeves": {"pos_jeeves_solo", "pos_jeeves_cmd"},
        "ok_jeeves": {"pos_ok_jeeves_solo", "pos_ok_jeeves_cmd"},
        "ok_tldraw": {"pos_ok_tldraw_solo", "pos_ok_tldraw_cmd"},
    }
    pos_cats = pos_cats_map[target]
    eval_items = []
    for r in val_records:
        if r["abs_path"] not in wav_cache:
            continue
        raw, onset, offset = wav_cache[r["abs_path"]]
        # Prepend 0.6s quiet silence so command-start has realistic room lead-in
        lead = np.zeros(int(0.6 * SAMPLE_RATE), dtype=np.float32)
        tail = np.zeros(int(0.4 * SAMPLE_RATE), dtype=np.float32)
        wav = np.concatenate([lead, raw, tail])
        wav = augment_waveform(wav, rng, bg_pool=None, apply_rir_prob=0.25, apply_noise_prob=0.30)
        feats = extract_features_float(wav)
        probs = streaming_forward_int8_ref(qmodel, feats)
        is_pos = r["category"] in pos_cats
        eval_items.append((is_pos, r["category"], probs))

    best_score = -1e9
    best_cfg = (0.55, 5)
    best_stats = {}
    for win in (4, 5, 6):
        kernel = np.ones(win, dtype=np.float32) / float(win)
        max_probs = []
        for is_pos, cat, probs in eval_items:
            sm = np.convolve(probs, kernel, mode="valid") if len(probs) >= win else probs
            max_probs.append((is_pos, cat, float(np.max(sm)) if len(sm) else 0.0))
        for th in np.linspace(0.25, 0.90, 27):
            tp = sum(1 for p, _, mp in max_probs if p and mp >= th)
            fn = sum(1 for p, _, mp in max_probs if p and mp < th)
            fp = sum(1 for p, _, mp in max_probs if not p and mp >= th)
            tn = sum(1 for p, _, mp in max_probs if not p and mp < th)
            rec = tp / max(1, tp + fn)
            fpr = fp / max(1, fp + tn)
            # Strongly favor very low FPR while keeping high recall
            score = rec - 2.5 * fpr
            if score > best_score:
                best_score = score
                best_cfg = (float(th), int(win))
                best_stats = {
                    "val_recall": round(rec, 4),
                    "val_fpr": round(fpr, 4),
                    "val_tp": tp,
                    "val_fn": fn,
                    "val_fp": fp,
                    "val_tn": tn,
                }
    return best_cfg[0], best_cfg[1], best_stats


def train_target(
    target: str, epochs: int, samples_per_epoch: int, batch_size: int, finetune: bool = False
) -> None:
    device = torch.device("mps" if torch.backends.mps.is_available() else "cpu")
    print(f"\n=== Training '{target}' on {device} ({epochs} epochs x {samples_per_epoch} samples, finetune={finetune}) ===", flush=True)

    records = load_manifest()
    train_recs = [r for r in records if r["split"] == "train"]
    val_recs = [r for r in records if r["split"] == "val"]
    print(f"Manifest loaded: train={len(train_recs)}, val={len(val_recs)}", flush=True)

    wav_cache = load_wav_cache(train_recs + val_recs)
    bg_train = load_continuous_pool(records, "train")
    print(f"Cached {len(wav_cache)} short clips + {len(bg_train)} continuous background tracks", flush=True)

    train_ds = WakeWordDataset(target, train_recs, wav_cache, bg_train, samples_per_epoch, is_train=True)
    val_ds = WakeWordDataset(target, val_recs, wav_cache, bg_train, 512, is_train=False, seed=999)

    train_loader = DataLoader(train_ds, batch_size=batch_size, shuffle=True, num_workers=0)
    val_loader = DataLoader(val_ds, batch_size=batch_size, shuffle=False, num_workers=0)

    model = StreamingWakeWordTCN().to(device)
    out_dir = RUNS_DIR / target
    out_dir.mkdir(parents=True, exist_ok=True)
    ckpt_path = out_dir / "model.pt"
    if finetune and ckpt_path.exists():
        try:
            model.load_state_dict(torch.load(ckpt_path, map_location=device, weights_only=True))
            print(f"[{target}] Loaded checkpoint for fine-tuning: {ckpt_path}", flush=True)
        except Exception as e:
            print(f"[{target}] Could not warm-start ({e}); training fresh", flush=True)
    n_params = sum(p.numel() for p in model.parameters())
    print(f"Model parameters: {n_params:,}", flush=True)

    lr = 8e-4 if finetune else 2.5e-3
    optimizer = torch.optim.AdamW(model.parameters(), lr=lr, weight_decay=1e-4)
    scheduler = torch.optim.lr_scheduler.CosineAnnealingLR(optimizer, T_max=epochs, eta_min=1e-4)

    best_val_score = -1e9
    best_val_loss = float("inf")
    best_state = None
    history = []

    for ep in range(1, epochs + 1):
        t_start = time.time()
        model.train()
        tr_loss = 0.0
        for feats, is_pos, t0, t1, weight in train_loader:
            feats = feats.to(device)
            is_pos = is_pos.to(device)
            t0 = t0.to(device)
            t1 = t1.to(device)
            weight = weight.to(device)

            optimizer.zero_grad(set_to_none=True)
            logits = model(feats)
            loss = streaming_wake_word_loss(logits, is_pos, t0, t1, weight)
            loss.backward()
            nn.utils.clip_grad_norm_(model.parameters(), 2.0)
            optimizer.step()
            tr_loss += float(loss.item()) * feats.size(0)
        scheduler.step()
        tr_loss /= len(train_ds)

        model.eval()
        va_loss = 0.0
        pos_peaks, neg_peaks = [], []
        with torch.no_grad():
            for feats, is_pos, t0, t1, weight in val_loader:
                feats = feats.to(device)
                is_pos = is_pos.to(device)
                t0 = t0.to(device)
                t1 = t1.to(device)
                weight = weight.to(device)
                logits = model(feats)
                loss = streaming_wake_word_loss(logits, is_pos, t0, t1, weight)
                va_loss += float(loss.item()) * feats.size(0)
                probs = torch.sigmoid(
                    F.avg_pool1d(F.pad(logits.unsqueeze(1), (3, 0)), kernel_size=4, stride=1).squeeze(1)
                )
                mx = probs.max(dim=1).values.cpu().numpy()
                ip = is_pos.cpu().numpy()
                for m_v, p_v in zip(mx, ip):
                    if p_v > 0.5:
                        pos_peaks.append(float(m_v))
                    else:
                        neg_peaks.append(float(m_v))
        va_loss /= len(val_ds)
        pos_rec = float(np.mean([p >= 0.5 for p in pos_peaks])) if pos_peaks else 0.0
        neg_fpr = float(np.mean([p >= 0.5 for p in neg_peaks])) if neg_peaks else 0.0
        dt = time.time() - t_start
        history.append(
            {
                "epoch": ep,
                "train_loss": round(tr_loss, 4),
                "val_loss": round(va_loss, 4),
                "val_recall_05": round(pos_rec, 4),
                "val_fpr_05": round(neg_fpr, 4),
            }
        )
        print(
            f"[{target}] ep {ep:02d}/{epochs} ({dt:.1f}s) "
            f"train={tr_loss:.4f} val={va_loss:.4f} rec@0.5={pos_rec:.3f} fpr@0.5={neg_fpr:.3f}",
            flush=True,
        )
        val_score = pos_rec - 2.0 * neg_fpr
        if va_loss < best_val_loss:
            best_val_loss = va_loss
        if ep >= 8 and val_score > best_val_score:
            best_val_score = val_score
            best_state = {k: v.detach().cpu().clone() for k, v in model.state_dict().items()}
        elif best_state is None:
            best_state = {k: v.detach().cpu().clone() for k, v in model.state_dict().items()}

    assert best_state is not None
    model.load_state_dict(best_state)
    torch.save(best_state, out_dir / "model.pt")

    # Export quantized INT8 model and calibrate threshold on val
    qmodel = export_quantized_dict(model)
    threshold, win_frames, val_stats = calibrate_threshold(qmodel, val_recs, wav_cache, target)
    print(f"[{target}] Calibrated INT8: threshold={threshold:.3f}, window={win_frames}, {val_stats}", flush=True)

    meta = {
        "target": target,
        "threshold": threshold,
        "window_frames": win_frames,
        "params": n_params,
        "best_val_loss": round(best_val_loss, 4),
        "val_stats": val_stats,
        "history": history,
    }
    save_quantized_npz(qmodel, out_dir / "model_int8.npz", meta)
    write_c_header(
        qmodel,
        C_RUNTIME_DIR / f"model_{target}.h",
        f"iterate_kit_ww_{target}",
        target,
        threshold,
        win_frames,
    )
    print(f"[{target}] Exported {out_dir / 'model_int8.npz'} and {C_RUNTIME_DIR / f'model_{target}.h'}", flush=True)


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--targets", nargs="+", default=["iterate", "ok_iterate"])
    parser.add_argument("--epochs", type=int, default=28)
    parser.add_argument("--samples-per-epoch", type=int, default=3200)
    parser.add_argument("--batch-size", type=int, default=64)
    parser.add_argument("--finetune", action="store_true")
    args = parser.parse_args()
    for t in args.targets:
        train_target(t, args.epochs, args.samples_per_epoch, args.batch_size, finetune=args.finetune)


if __name__ == "__main__":
    main()
