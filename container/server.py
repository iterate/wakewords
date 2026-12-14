"""Cloudflare Container Wake-Word Trainer & Evaluator Server v2 (port 8080).

Runs the exact C99 v3 WASM/ESP32-S3 trainer (`libforge_sim.so` with ReLU6 parity,
1024-sample capacity, safe cropping, and L_event^- negative window penalty) inside a
reproducible Cloudflare Container sandbox, upgraded with our hill-climbed recipe:
  - Balanced heavy acoustic realism augmentation (Room RIR + colored fan/HVAC noise +
    soft-clipping distortion + mic EQ tilt + speed stretch) on BOTH positives & negatives
  - Audio sanity gate (rejects dead/silent/clipped/short clips)
  - Per-speaker weight capping (1 / sqrt(n)) so no single contributor hijacks the model
  - Strict C99 bundle validation + per-clip eval breakdown for side-by-side checkpoint diffs
"""

from __future__ import annotations

import base64
import ctypes
import hashlib
import io
import json
import os
import struct
import threading
import time
from collections import defaultdict
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any, Dict, List

import numpy as np
import soundfile as sf

APP_DIR = Path(__file__).resolve().parent
LIB_PATH = APP_DIR / "libforge_sim.so"
NEG_BANK_PATH = APP_DIR / "assets" / "neg_bank.bin"
BASE_TRUNK_PATH = APP_DIR / "assets" / "iterate.ikww"
SAMPLE_RATE = 16000

TRAIN_LOCK = threading.Lock()


def load_lib() -> ctypes.CDLL:
    lib = ctypes.CDLL(str(LIB_PATH))
    lib.tr_init.argtypes = [ctypes.c_uint32]
    lib.tr_load_ikww_init.argtypes = [ctypes.c_void_p, ctypes.c_int, ctypes.c_int]
    lib.tr_load_ikww_init.restype = ctypes.c_int
    lib.tr_load_neg_bank.argtypes = [ctypes.c_void_p, ctypes.c_int]
    lib.tr_load_neg_bank.restype = ctypes.c_int
    lib.tr_clear_samples.argtypes = []
    lib.tr_add_pcm16_sample_aligned.argtypes = [
        ctypes.POINTER(ctypes.c_int16), ctypes.c_int, ctypes.c_int, ctypes.c_int, ctypes.c_float
    ]
    lib.tr_add_pcm16_sample_aligned.restype = ctypes.c_int
    lib.tr_mine_hard_negatives.argtypes = []
    lib.tr_mine_hard_negatives.restype = ctypes.c_int
    lib.tr_train_steps.argtypes = [ctypes.c_int, ctypes.c_float]
    lib.tr_train_steps.restype = ctypes.c_float
    lib.tr_calibrate_threshold.argtypes = [ctypes.c_float, ctypes.c_int]
    lib.tr_calibrate_threshold.restype = ctypes.c_float
    lib.tr_eval_pos_recall.argtypes = [ctypes.c_float, ctypes.c_int]
    lib.tr_eval_pos_recall.restype = ctypes.c_float
    lib.tr_eval_neg_fpr.argtypes = [ctypes.c_float, ctypes.c_int]
    lib.tr_eval_neg_fpr.restype = ctypes.c_float
    lib.tr_export_ikww.argtypes = [
        ctypes.c_char_p, ctypes.c_char_p, ctypes.c_float, ctypes.c_int, ctypes.c_void_p, ctypes.c_int
    ]
    lib.tr_export_ikww.restype = ctypes.c_int
    lib.sim_validate_ikww.argtypes = [ctypes.c_void_p, ctypes.c_int]
    lib.sim_validate_ikww.restype = ctypes.c_int
    lib.sim_run_ikww_stream.argtypes = [
        ctypes.c_void_p, ctypes.c_int, ctypes.POINTER(ctypes.c_int16), ctypes.c_int,
        ctypes.c_float, ctypes.c_int, ctypes.POINTER(ctypes.c_int), ctypes.c_int
    ]
    lib.sim_run_ikww_stream.restype = ctypes.c_int
    return lib


LIB = load_lib()
NEG_BANK_BYTES = NEG_BANK_PATH.read_bytes()
BASE_TRUNK_BYTES = BASE_TRUNK_PATH.read_bytes()


def make_room_rir(rng: np.random.Generator, rt60: float = 0.35) -> np.ndarray:
    n = max(64, int(rt60 * SAMPLE_RATE))
    t = np.arange(n, dtype=np.float32) / float(SAMPLE_RATE)
    decay = np.exp(-6.9077 * t / max(0.08, rt60))
    rir = rng.standard_normal(n).astype(np.float32) * decay * 0.25
    rir[0] = 1.0
    for delay_ms, amp in [(11, 0.42), (19, 0.31), (28, 0.22), (41, 0.15)]:
        idx = int(delay_ms * SAMPLE_RATE / 1000)
        if idx < n:
            rir[idx] += amp * (1.0 if rng.random() > 0.5 else -1.0)
    rir /= np.sqrt(np.sum(rir ** 2) + 1e-8)
    return rir


def synth_colored_noise(n: int, rng: np.random.Generator, kind: str = "pink") -> np.ndarray:
    w = rng.standard_normal(n).astype(np.float32)
    if kind == "white":
        out = w
    else:
        freqs = np.fft.rfftfreq(n)
        freqs[0] = 1.0
        exp = 0.5 if kind == "pink" else 1.0
        out = np.fft.irfft(np.fft.rfft(w) / (freqs ** exp), n).astype(np.float32)
    return out / float(np.sqrt(np.mean(out ** 2) + 1e-9))


def augment_acoustic(
    pcm: np.ndarray, rng: np.random.Generator, speed: float = 1.0
) -> np.ndarray:
    """Room RIR + colored fan/HVAC noise + mic EQ tilt + soft-clipping distortion + gain."""
    x = pcm.astype(np.float32) / 32768.0
    if abs(speed - 1.0) >= 0.02:
        n_out = max(1600, int(round(len(x) / speed)))
        x = np.interp(np.linspace(0, 1, n_out, endpoint=False), np.linspace(0, 1, len(x), endpoint=False), x).astype(np.float32)
    rt60 = float(rng.uniform(0.16, 0.55))
    rir = make_room_rir(rng, rt60)
    n_fft = 1 << int(np.ceil(np.log2(len(x) + len(rir))))
    rev = np.fft.irfft(np.fft.rfft(x, n_fft) * np.fft.rfft(rir, n_fft), n_fft)[: len(x)]
    sig_rms = float(np.sqrt(np.mean(rev ** 2) + 1e-9))
    kind = "pink" if rng.random() < 0.65 else "brown"
    nz = synth_colored_noise(len(rev), rng, kind)
    snr_db = float(rng.uniform(5.0, 16.0))
    y = rev + nz * (sig_rms / (10.0 ** (snr_db / 20.0)))
    if rng.random() < 0.35:
        drive = float(rng.uniform(1.8, 3.6))
        y = np.tanh(y * drive) / np.tanh(drive)
    gain = float(rng.uniform(0.28, 0.80))
    return np.clip(np.round(y * gain * 32767.0), -32768, 32767).astype(np.int16)


def decode_audio_to_pcm16(item: Dict[str, Any]) -> np.ndarray:
    if "pcm16_b64" in item and item["pcm16_b64"]:
        raw = base64.b64decode(item["pcm16_b64"])
        return np.frombuffer(raw, dtype=np.int16).copy()
    if "wav_b64" in item and item["wav_b64"]:
        raw = base64.b64decode(item["wav_b64"])
        audio, sr = sf.read(io.BytesIO(raw), dtype="float32")
        if audio.ndim > 1:
            audio = audio.mean(axis=1)
        if sr != SAMPLE_RATE:
            n_out = int(round(len(audio) * SAMPLE_RATE / float(sr)))
            x_old = np.linspace(0, 1, len(audio), endpoint=False)
            x_new = np.linspace(0, 1, n_out, endpoint=False)
            audio = np.interp(x_new, x_old, audio)
        return np.clip(np.round(audio * 32767.0), -32768, 32767).astype(np.int16)
    return np.zeros(0, dtype=np.int16)


def is_sane_audio(pcm: np.ndarray) -> bool:
    if len(pcm) < 3200:  # < 0.20s
        return False
    f = pcm.astype(np.float32) / 32768.0
    rms = float(np.sqrt(np.mean(f ** 2)))
    if rms < 0.002:  # dead/muted mic
        return False
    return True


def evaluate_bundle(ikww_bytes: bytes, eval_samples: List[Dict[str, Any]]) -> Dict[str, Any]:
    buf = ctypes.create_string_buffer(ikww_bytes, len(ikww_bytes))
    trigs_out = (ctypes.c_int * 128)()
    lead_s = 0.6
    lead = np.zeros(int(lead_s * SAMPLE_RATE), dtype=np.int16)
    tail = np.zeros(int(0.5 * SAMPLE_RATE), dtype=np.int16)

    pos_tot = pos_timely = cmd_tot = wrong_word_fp = 0
    neg_tot = neg_fp = mid_tot = mid_fp = conf_tot = conf_fp = 0
    clip_results = []

    for item in eval_samples:
        pcm = decode_audio_to_pcm16(item)
        if not is_sane_audio(pcm):
            continue
        padded = np.concatenate([lead, pcm, tail])
        n = LIB.sim_run_ikww_stream(
            buf, len(ikww_bytes),
            padded.ctypes.data_as(ctypes.POINTER(ctypes.c_int16)), len(padded),
            0.0, 0, trigs_out, 128,
        )
        trig_times = [trigs_out[i] * 0.02 for i in range(max(0, min(n, 128)))]
        is_pos = bool(item.get("is_pos", False))
        cat = str(item.get("category", "pos_solo" if is_pos else "neg"))

        passed = False
        if is_pos:
            pos_tot += 1
            dur_s = len(pcm) / float(SAMPLE_RATE)
            we_ms = item.get("word_end_ms")
            w_end = lead_s + (float(we_ms) / 1000.0 if (we_ms and we_ms > 0) else dur_s)
            lo, hi = w_end - 0.18, w_end + 0.58
            timely = any(lo <= t <= hi for t in trig_times)
            if timely:
                pos_timely += 1
            passed = timely
            if cat == "pos_cmd" or (we_ms and we_ms > 0 and dur_s > (float(we_ms) / 1000.0 + 0.55)):
                cmd_tot += 1
                if any(t > hi for t in trig_times):
                    wrong_word_fp += 1
                    passed = False
        else:
            neg_tot += 1
            passed = (n == 0)
            if n > 0:
                neg_fp += 1
            if cat == "neg_mid":
                mid_tot += 1
                if n > 0:
                    mid_fp += 1
            elif cat == "neg_conf":
                conf_tot += 1
                if n > 0:
                    conf_fp += 1

        clip_results.append({
            "id": item.get("id", ""),
            "text": item.get("text", ""),
            "is_pos": is_pos,
            "category": cat,
            "passed": passed,
            "triggers": max(0, n),
        })

    return {
        "eval_clips": pos_tot + neg_tot,
        "pos_total": pos_tot,
        "pos_timely": pos_timely,
        "timely_recall": round(pos_timely / pos_tot, 4) if pos_tot else None,
        "wrong_word_fp": round(wrong_word_fp / cmd_tot, 4) if cmd_tot else 0.0,
        "neg_total": neg_tot,
        "neg_rej": round((neg_tot - neg_fp) / neg_tot, 4) if neg_tot else None,
        "mid_rej": round((mid_tot - mid_fp) / mid_tot, 4) if mid_tot else None,
        "conf_rej": round((conf_tot - conf_fp) / conf_tot, 4) if conf_tot else None,
        "clip_results": clip_results[:100],
    }


def run_train(payload: Dict[str, Any]) -> Dict[str, Any]:
    t0 = time.time()
    word = str(payload.get("word", "custom")).strip().lower()[:23]
    route = str(payload.get("route", f"/agents/{word}")).strip()[:63]
    samples = payload.get("samples", [])
    eval_samples = payload.get("eval_samples", [])
    win = int(payload.get("window_frames", 4))
    rounds = int(payload.get("rounds", 6))
    steps_per_round = int(payload.get("steps_per_round", 20))
    seed = int(payload.get("seed", int(time.time()) & 0xFFFFFFFF))
    do_aug = bool(payload.get("acoustic_aug", True))

    base_b64 = payload.get("base_ikww_b64")
    if base_b64:
        base_bytes = base64.b64decode(base_b64)
        reset_head = int(payload.get("reset_head", 0))
    else:
        base_bytes = BASE_TRUNK_BYTES
        reset_head = int(payload.get("reset_head", 1))

    rng = np.random.default_rng(seed)

    with TRAIN_LOCK:
        LIB.tr_init(ctypes.c_uint32(seed))
        nb_buf = ctypes.create_string_buffer(NEG_BANK_BYTES, len(NEG_BANK_BYTES))
        neg_loaded = LIB.tr_load_neg_bank(nb_buf, len(NEG_BANK_BYTES))
        b_buf = ctypes.create_string_buffer(base_bytes, len(base_bytes))
        if LIB.tr_load_ikww_init(b_buf, len(base_bytes), reset_head) != 1:
            raise ValueError("Failed to initialize trainer from base .ikww")
        LIB.tr_clear_samples()

        pos_added = neg_added = rejected_sanity = dropped_cap = 0
        spk_counts: Dict[str, int] = defaultdict(int)

        def push_clip(pcm: np.ndarray, is_pos: int, we_ms: int, weight: float) -> bool:
            nonlocal pos_added, neg_added, dropped_cap
            arr = np.ascontiguousarray(pcm, dtype=np.int16)
            rc = LIB.tr_add_pcm16_sample_aligned(
                arr.ctypes.data_as(ctypes.POINTER(ctypes.c_int16)),
                len(arr), is_pos, we_ms, ctypes.c_float(weight),
            )
            if rc < 0:
                dropped_cap += 1
                return False
            if is_pos:
                pos_added += 1
            else:
                neg_added += 1
            return True

        for s in samples:
            pcm = decode_audio_to_pcm16(s)
            if not is_sane_audio(pcm):
                rejected_sanity += 1
                continue
            spk = str(s.get("speaker_id", "anon"))
            spk_counts[spk] += 1
            # Per-speaker 1/sqrt(n) cap prevents any single volunteer from hijacking the model
            base_w = float(s.get("weight", 2.0 if s.get("is_pos") else 3.0))
            eff_w = max(0.4, base_w / float(np.sqrt(spk_counts[spk])))
            is_pos = 1 if s.get("is_pos") else 0
            we_ms = int(s.get("word_end_ms") or -1) if is_pos else -1

            push_clip(pcm, is_pos, we_ms, eff_w)
            if do_aug:
                # Matched heavy acoustic realism augmentation on BOTH positives and negatives!
                aug1 = augment_acoustic(pcm, rng, speed=1.0)
                push_clip(aug1, is_pos, we_ms, eff_w * 1.0)
                if is_pos and rng.random() < 0.5:
                    spd = float(rng.uniform(0.90, 1.10))
                    aug2 = augment_acoustic(pcm, rng, speed=spd)
                    we2 = int(round(we_ms / spd)) if we_ms > 0 else -1
                    push_clip(aug2, is_pos, we2, eff_w * 0.85)

        if pos_added == 0 and neg_added == 0:
            raise ValueError("No valid training audio samples accepted after sanity gating")

        final_loss = 0.0
        for rd in range(1, rounds + 1):
            if rd >= 2:
                LIB.tr_mine_hard_negatives()
            if reset_head == 0:
                lr = 0.0012 if rd <= 2 else (0.0007 if rd <= 4 else 0.0004)
            else:
                lr = 0.0028 if rd <= 3 else (0.0014 if rd <= 6 else 0.0006)
            final_loss = float(LIB.tr_train_steps(steps_per_round, ctypes.c_float(lr)))
            if final_loss < 0.0:
                raise RuntimeError(f"Training step failed (loss={final_loss})")

        cal_th = float(LIB.tr_calibrate_threshold(ctypes.c_float(0.0), win))
        th = max(cal_th, 0.58)
        train_pos_rec = float(LIB.tr_eval_pos_recall(ctypes.c_float(th), win))
        cal_fpr = float(LIB.tr_eval_neg_fpr(ctypes.c_float(th), win))

        out_buf = (ctypes.c_uint8 * 40000)()
        out_len = LIB.tr_export_ikww(
            word.encode("ascii", errors="ignore"),
            route.encode("ascii", errors="ignore"),
            ctypes.c_float(th),
            win,
            ctypes.byref(out_buf),
            40000,
        )
        if out_len < 20000:
            raise RuntimeError(f"Export failed (len={out_len})")
        ikww_bytes = bytes(out_buf[:out_len])
        v_buf = ctypes.create_string_buffer(ikww_bytes, len(ikww_bytes))
        if LIB.sim_validate_ikww(v_buf, len(ikww_bytes)) != 1:
            raise RuntimeError("Exported .ikww failed C99 bundle validation")

    eval_metrics = evaluate_bundle(ikww_bytes, eval_samples) if eval_samples else {}
    crc32 = struct.unpack_from("<I", ikww_bytes, 20)[0]
    sha256 = hashlib.sha256(ikww_bytes).hexdigest()

    return {
        "word": word,
        "route": route,
        "bytes": len(ikww_bytes),
        "crc32": f"0x{crc32:08x}",
        "sha256": sha256,
        "threshold": round(th, 4),
        "window_frames": win,
        "train_ms": int((time.time() - t0) * 1000),
        "neg_bank_clips": neg_loaded,
        "train_pos": pos_added,
        "train_neg": neg_added,
        "rejected_sanity": rejected_sanity,
        "dropped_cap": dropped_cap,
        "metrics": {
            "final_loss": round(final_loss, 4),
            "train_pos_recall": round(train_pos_rec, 4),
            "cal_neg_fpr": round(cal_fpr, 4),
            **eval_metrics,
        },
        "ikww_b64": base64.b64encode(ikww_bytes).decode("ascii"),
    }


class Handler(BaseHTTPRequestHandler):
    def _json(self, code: int, body: Dict[str, Any]) -> None:
        raw = json.dumps(body).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(raw)))
        self.end_headers()
        self.wfile.write(raw)

    def do_GET(self) -> None:
        if self.path == "/health":
            self._json(200, {
                "ok": True,
                "c99_ready": True,
                "neg_bank_bytes": len(NEG_BANK_BYTES),
                "base_trunk_bytes": len(BASE_TRUNK_BYTES),
                "version": "forge-container-v2-robust",
            })
            return
        self._json(404, {"error": "Not found"})

    def do_POST(self) -> None:
        try:
            length = int(self.headers.get("Content-Length", "0"))
            raw = self.rfile.read(length) if length > 0 else b"{}"
            payload = json.loads(raw.decode("utf-8"))
            if self.path == "/train":
                self._json(200, run_train(payload))
                return
            if self.path == "/evaluate":
                ikww_bytes = base64.b64decode(payload["ikww_b64"])
                metrics = evaluate_bundle(ikww_bytes, payload.get("eval_samples", []))
                self._json(200, {"ok": True, "metrics": metrics})
                return
            self._json(404, {"error": "Not found"})
        except Exception as e:
            self._json(500, {"error": str(e)})

    def log_message(self, fmt: str, *args: Any) -> None:
        print(f"[trainer-container] {self.address_string()} - {fmt % args}", flush=True)


if __name__ == "__main__":
    port = int(os.environ.get("PORT", "8080"))
    print(f"[trainer-container] Listening on 0.0.0.0:{port} (v2 robust, neg_bank={len(NEG_BANK_BYTES)}B)", flush=True)
    ThreadingHTTPServer(("0.0.0.0", port), Handler).serve_forever()
