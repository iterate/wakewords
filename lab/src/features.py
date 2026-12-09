"""Bit-exact streaming audio DSP frontend for 16 kHz wake-word detection.

Mirrored 1-for-1 in c_runtime/wake_word_dsp.c for ESP32-S3 (HAVPE / Satellite1).
- 16 kHz mono PCM16 -> float [-1, 1]
- Pre-emphasis: y[n] = x[n] - 0.97 * x[n-1]
- Window: 512 samples (32 ms) periodic Hann, stride: 320 samples (20 ms = 50 Hz)
- 40 triangular HTK mel filters (125 Hz .. 7500 Hz) on power spectrum
- Log compression: log(max(mel_energy, 1e-6))
- Causal EMA background/gain normalization:
    ema_t = (1 - 0.012) * ema_{t-1} + 0.012 * log_mel_t   (ema_0 = -10.0)
    feat_t = clip((log_mel_t - ema_t) * 0.25, -3.0, 3.0)
"""

from __future__ import annotations

import math
import numpy as np

SAMPLE_RATE = 16000
WIN_LEN = 512
HOP_LEN = 320
N_FFT = 512
N_BINS = N_FFT // 2 + 1  # 257
N_MELS = 40
F_MIN = 125.0
F_MAX = 7500.0
PRE_EMPH = 0.97
EMA_ALPHA = 0.012
EMA_INIT = -10.0
FEAT_SCALE = 0.25
FEAT_CLIP = 3.0


def hz_to_mel(hz: float) -> float:
    return 2595.0 * math.log10(1.0 + hz / 700.0)


def mel_to_hz(mel: float) -> float:
    return 700.0 * (10.0 ** (mel / 2595.0) - 1.0)


def build_hann_window() -> np.ndarray:
    n = np.arange(WIN_LEN, dtype=np.float64)
    return (0.5 * (1.0 - np.cos(2.0 * math.pi * n / WIN_LEN))).astype(np.float32)


def build_mel_filterbank() -> np.ndarray:
    """Return (N_MELS, N_BINS) float32 triangular filterbank matrix."""
    mel_min = hz_to_mel(F_MIN)
    mel_max = hz_to_mel(F_MAX)
    mel_pts = np.linspace(mel_min, mel_max, N_MELS + 2)
    hz_pts = np.array([mel_to_hz(m) for m in mel_pts], dtype=np.float64)
    bin_freqs = np.arange(N_BINS, dtype=np.float64) * (SAMPLE_RATE / N_FFT)

    fb = np.zeros((N_MELS, N_BINS), dtype=np.float32)
    for m in range(N_MELS):
        f_left, f_center, f_right = hz_pts[m], hz_pts[m + 1], hz_pts[m + 2]
        for k in range(N_BINS):
            f = bin_freqs[k]
            if f_left < f <= f_center:
                fb[m, k] = (f - f_left) / (f_center - f_left)
            elif f_center < f < f_right:
                fb[m, k] = (f_right - f) / (f_right - f_center)
    return fb


HANN_WINDOW = build_hann_window()
MEL_FB = build_mel_filterbank()


def extract_features_pcm16(pcm16: np.ndarray) -> np.ndarray:
    """Streaming-exact feature extraction on int16 PCM array.

    Processes complete 320-sample (20 ms) frames, matching hardware capture.
    Returns float32 array of shape (T, N_MELS).
    """
    pcm16 = np.asarray(pcm16, dtype=np.int16)
    n_frames = len(pcm16) // HOP_LEN
    if n_frames == 0:
        return np.zeros((0, N_MELS), dtype=np.float32)

    # Pre-emphasis across the stream (streaming state = prev_sample = 0.0)
    x = pcm16[: n_frames * HOP_LEN].astype(np.float32) / 32768.0
    prev = np.concatenate(([np.float32(0.0)], x[:-1]))
    y = x - np.float32(PRE_EMPH) * prev

    # Prepend 192 zeros (WIN_LEN - HOP_LEN) to match streaming ring buffer at t=0
    pad = WIN_LEN - HOP_LEN
    y_padded = np.concatenate((np.zeros(pad, dtype=np.float32), y))

    # Frame into (n_frames, 512)
    strides = (y_padded.strides[0] * HOP_LEN, y_padded.strides[0])
    frames = np.lib.stride_tricks.as_strided(
        y_padded, shape=(n_frames, WIN_LEN), strides=strides
    )
    windowed = frames * HANN_WINDOW[None, :]
    spec = np.fft.rfft(windowed, n=N_FFT, axis=1)
    power = (spec.real * spec.real + spec.imag * spec.imag).astype(np.float32)
    mel = power @ MEL_FB.T
    log_mel = np.log(np.maximum(mel, np.float32(1e-6)))

    # Causal EMA normalization
    ema = np.full(N_MELS, EMA_INIT, dtype=np.float32)
    out = np.empty((n_frames, N_MELS), dtype=np.float32)
    one_minus_alpha = np.float32(1.0 - EMA_ALPHA)
    alpha = np.float32(EMA_ALPHA)
    scale = np.float32(FEAT_SCALE)
    clip_val = np.float32(FEAT_CLIP)
    for t in range(n_frames):
        ema = one_minus_alpha * ema + alpha * log_mel[t]
        out[t] = np.clip((log_mel[t] - ema) * scale, -clip_val, clip_val)
    return out


def extract_features_float(audio: np.ndarray) -> np.ndarray:
    """Convenience wrapper for float32 audio in [-1, 1]."""
    pcm16 = np.clip(np.round(audio * 32768.0), -32768, 32767).astype(np.int16)
    return extract_features_pcm16(pcm16)
