"""Realistic acoustic augmentation (room RIR, background noise, mic EQ, gain, speed)."""

from __future__ import annotations

import math
from typing import List, Optional

import numpy as np
from scipy.signal import fftconvolve, lfilter

SAMPLE_RATE = 16000


def detect_speech_bounds(audio: np.ndarray, sr: int = SAMPLE_RATE) -> tuple[float, float]:
    """Return (onset_s, offset_s) of active speech using short-time RMS energy."""
    if len(audio) < 320:
        return 0.0, len(audio) / float(sr)
    frame = 320  # 20 ms
    n = len(audio) // frame
    frames = audio[: n * frame].reshape(n, frame)
    rms = np.sqrt(np.mean(frames * frames, axis=1) + 1e-12)
    peak = float(np.max(rms))
    if peak < 1e-4:
        return 0.0, len(audio) / float(sr)
    thresh = max(peak * 0.08, 0.005)
    active = np.where(rms >= thresh)[0]
    if len(active) == 0:
        return 0.0, len(audio) / float(sr)
    onset_s = max(0.0, (int(active[0]) * frame) / float(sr))
    offset_s = min(len(audio) / float(sr), ((int(active[-1]) + 1) * frame) / float(sr))
    return onset_s, offset_s


def generate_synthetic_rir(rng: np.random.Generator, sr: int = SAMPLE_RATE) -> np.ndarray:
    """Fast synthetic room impulse response (RT60 = 0.12s .. 0.55s, direct + early + late tail)."""
    rt60 = float(rng.uniform(0.12, 0.55))
    length = int(sr * min(rt60, 0.45))
    t = np.arange(length, dtype=np.float32) / float(sr)
    decay = np.exp(-6.907755 * t / rt60).astype(np.float32)
    tail = rng.standard_normal(length).astype(np.float32) * decay
    # Low-pass late reflections (walls absorb highs)
    alpha = float(rng.uniform(0.3, 0.7))
    tail = lfilter([alpha], [1.0, -(1.0 - alpha)], tail).astype(np.float32)
    rir = tail * float(rng.uniform(0.15, 0.55))
    # Direct path + 2-4 early reflections
    rir[0] = 1.0
    for _ in range(int(rng.integers(2, 5))):
        idx = int(rng.integers(int(0.004 * sr), min(length - 1, int(0.045 * sr))))
        rir[idx] += float(rng.uniform(-0.45, 0.45))
    norm = float(np.sqrt(np.sum(rir * rir)) + 1e-8)
    return (rir / norm).astype(np.float32)


def generate_colored_noise(rng: np.random.Generator, length: int) -> np.ndarray:
    """White / pink / brown room ambient noise."""
    white = rng.standard_normal(length).astype(np.float32)
    kind = int(rng.integers(0, 3))
    if kind == 0:
        return white
    if kind == 1:
        # Approx pink noise via simple 1-pole filter
        return lfilter([0.25], [1.0, -0.75], white).astype(np.float32)
    # Brown / HVAC rumble
    return lfilter([0.10], [1.0, -0.90], white).astype(np.float32)


def apply_mic_eq(audio: np.ndarray, rng: np.random.Generator) -> np.ndarray:
    """Simulate MEMS microphone / XMOS spectral tilt & mild high-pass."""
    # Mild 1-pole tilt
    b1 = float(rng.uniform(-0.45, 0.45))
    out = lfilter([1.0, b1], [1.0], audio).astype(np.float32)
    return out


def speed_perturb(audio: np.ndarray, factor: float) -> np.ndarray:
    """Resample-based speed/pitch perturbation (factor in [0.90, 1.12])."""
    if abs(factor - 1.0) < 0.005 or len(audio) < 64:
        return audio
    new_len = max(64, int(round(len(audio) / factor)))
    xp = np.linspace(0.0, 1.0, len(audio), dtype=np.float32)
    xnew = np.linspace(0.0, 1.0, new_len, dtype=np.float32)
    return np.interp(xnew, xp, audio).astype(np.float32)


def augment_waveform(
    audio: np.ndarray,
    rng: np.random.Generator,
    bg_pool: Optional[List[np.ndarray]] = None,
    apply_rir_prob: float = 0.55,
    apply_noise_prob: float = 0.80,
) -> np.ndarray:
    """Apply room impulse response, mic EQ, background noise, and gain variation."""
    x = audio.astype(np.float32, copy=True)

    # 1. Room impulse response (far-field / reverberant room)
    if rng.random() < apply_rir_prob:
        rir = generate_synthetic_rir(rng)
        x = fftconvolve(x, rir, mode="full")[: len(x)].astype(np.float32)

    # 2. Mic spectral tilt
    if rng.random() < 0.5:
        x = apply_mic_eq(x, rng)

    # Normalize speech RMS to a known baseline before mixing noise
    rms = float(np.sqrt(np.mean(x * x) + 1e-10))
    if rms > 1e-4:
        x = x * (0.08 / rms)

    # 3. Background noise (real YouTube audio OR synthetic colored room noise)
    if rng.random() < apply_noise_prob:
        snr_db = float(rng.uniform(4.0, 28.0))
        if bg_pool and rng.random() < 0.55:
            bg_src = bg_pool[int(rng.integers(0, len(bg_pool)))]
            if len(bg_src) > len(x):
                start = int(rng.integers(0, len(bg_src) - len(x)))
                noise = bg_src[start : start + len(x)].copy()
            else:
                noise = generate_colored_noise(rng, len(x))
        else:
            noise = generate_colored_noise(rng, len(x))
        n_rms = float(np.sqrt(np.mean(noise * noise) + 1e-10))
        sig_rms = max(float(np.sqrt(np.mean(x * x) + 1e-10)), 0.02)
        if n_rms > 1e-6:
            target_n_rms = sig_rms / (10.0 ** (snr_db / 20.0))
            x = x + noise * (target_n_rms / n_rms)

    # 4. Random overall gain (-18 dB to +8 dB) + soft clip
    gain_db = float(rng.uniform(-18.0, 8.0))
    x = x * float(10.0 ** (gain_db / 20.0))
    return np.clip(x, -0.99, 0.99).astype(np.float32)


def spec_augment(feats: np.ndarray, rng: np.random.Generator) -> np.ndarray:
    """Apply SpecAugment (frequency and time masking) on (T, 40) feature array."""
    out = feats.copy()
    T, F = out.shape
    # 1-2 frequency masks
    for _ in range(int(rng.integers(1, 3))):
        w = int(rng.integers(1, 6))
        f0 = int(rng.integers(0, max(1, F - w)))
        out[:, f0 : f0 + w] = 0.0
    # 1-2 short time masks
    for _ in range(int(rng.integers(1, 3))):
        w = int(rng.integers(1, 6))
        t0 = int(rng.integers(0, max(1, T - w)))
        out[t0 : t0 + w, :] = 0.0
    return out
