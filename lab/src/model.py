"""Streaming Causal Dilated TCN for ESP32-S3 (HAVPE / Satellite1) wake-word detection.

Architecture:
- Input: (B, 40, T) at 50 Hz (20 ms/frame)
- Stem: Conv1d(40 -> 48, k=1) + BN + ReLU6
- 5 Causal Dilated Depthwise-Separable Residual Blocks:
    dilations = [1, 2, 4, 8, 8], kernel_size = 5
    Receptive field = 1 + 4*(1 + 2 + 4 + 8 + 8) = 93 frames = 1.86 seconds!
- Head: Conv1d(48 -> 1, k=1) -> logit

Budget on ESP32-S3:
- ~14.7K INT8 weights (~15 KB flash)
- ~4.5 KB streaming ring-buffer RAM
- < 1 ms per 20 ms frame on 240 MHz ESP32-S3
"""

from __future__ import annotations

import json
import math
from pathlib import Path
from typing import Dict, List, Tuple

import numpy as np
import torch
import torch.nn as nn
import torch.nn.functional as F

N_MELS = 40
CHANNELS = 64
KERNEL_SIZE = 5
DILATIONS = (1, 2, 4, 8, 8)
RECEPTIVE_FIELD = 1 + (KERNEL_SIZE - 1) * sum(DILATIONS)  # 93 frames = 1.86s


class CausalDSBlock(nn.Module):
    """Causal dilated depthwise-separable conv block with residual connection."""

    def __init__(self, channels: int, kernel_size: int, dilation: int, dropout: float = 0.1):
        super().__init__()
        self.pad = (kernel_size - 1) * dilation
        self.dilation = dilation
        self.kernel_size = kernel_size
        self.dw = nn.Conv1d(
            channels,
            channels,
            kernel_size=kernel_size,
            dilation=dilation,
            groups=channels,
            bias=False,
        )
        self.dw_bn = nn.BatchNorm1d(channels)
        self.pw = nn.Conv1d(channels, channels, kernel_size=1, bias=False)
        self.pw_bn = nn.BatchNorm1d(channels)
        self.drop = nn.Dropout(dropout)

    def forward(self, x: torch.Tensor) -> torch.Tensor:
        residual = x
        h = F.pad(x, (self.pad, 0))
        h = F.relu6(self.dw_bn(self.dw(h)))
        h = self.pw_bn(self.pw(h))
        h = self.drop(h)
        return F.relu6(residual + h)


class StreamingWakeWordTCN(nn.Module):
    """Streaming causal TCN producing frame-level wake-word logits."""

    def __init__(
        self,
        in_channels: int = N_MELS,
        channels: int = CHANNELS,
        kernel_size: int = KERNEL_SIZE,
        dilations: Tuple[int, ...] = DILATIONS,
        dropout: float = 0.12,
    ):
        super().__init__()
        self.in_channels = in_channels
        self.channels = channels
        self.kernel_size = kernel_size
        self.dilations = tuple(dilations)

        self.stem_conv = nn.Conv1d(in_channels, channels, kernel_size=1, bias=False)
        self.stem_bn = nn.BatchNorm1d(channels)
        self.blocks = nn.ModuleList(
            [CausalDSBlock(channels, kernel_size, d, dropout=dropout) for d in dilations]
        )
        self.head = nn.Conv1d(channels, 1, kernel_size=1, bias=True)

    def forward(self, x: torch.Tensor) -> torch.Tensor:
        """x: (B, 40, T) -> logits: (B, T)."""
        h = F.relu6(self.stem_bn(self.stem_conv(x)))
        for blk in self.blocks:
            h = blk(h)
        return self.head(h).squeeze(1)


def fold_conv_bn(conv: nn.Conv1d, bn: nn.BatchNorm1d) -> Tuple[np.ndarray, np.ndarray]:
    """Fold BatchNorm1d into Conv1d weights and bias."""
    w = conv.weight.detach().cpu().numpy().astype(np.float64)
    b = (
        conv.bias.detach().cpu().numpy().astype(np.float64)
        if conv.bias is not None
        else np.zeros(w.shape[0], dtype=np.float64)
    )
    mean = bn.running_mean.detach().cpu().numpy().astype(np.float64)
    var = bn.running_var.detach().cpu().numpy().astype(np.float64)
    gamma = bn.weight.detach().cpu().numpy().astype(np.float64)
    beta = bn.bias.detach().cpu().numpy().astype(np.float64)
    eps = bn.eps

    scale = gamma / np.sqrt(var + eps)
    w_folded = w * scale[:, None, None]
    b_folded = (b - mean) * scale + beta
    return w_folded.astype(np.float32), b_folded.astype(np.float32)


def quantize_per_channel_int8(w: np.ndarray) -> Tuple[np.ndarray, np.ndarray]:
    """Symmetric per-output-channel INT8 quantization: w ≈ q * scale."""
    flat = w.reshape(w.shape[0], -1)
    max_abs = np.max(np.abs(flat), axis=1)
    scales = np.where(max_abs > 1e-8, max_abs / 127.0, 1.0).astype(np.float32)
    q = np.clip(np.round(w / scales[:, None, None]), -127, 127).astype(np.int8)
    return q, scales


def export_quantized_dict(model: StreamingWakeWordTCN) -> Dict:
    """Fold BN and quantize all conv weights to per-channel INT8."""
    model.eval()
    stem_w, stem_b = fold_conv_bn(model.stem_conv, model.stem_bn)
    stem_q, stem_s = quantize_per_channel_int8(stem_w)

    blocks = []
    for blk in model.blocks:
        dw_w, dw_b = fold_conv_bn(blk.dw, blk.dw_bn)
        dw_q, dw_s = quantize_per_channel_int8(dw_w)
        pw_w, pw_b = fold_conv_bn(blk.pw, blk.pw_bn)
        pw_q, pw_s = quantize_per_channel_int8(pw_w)
        blocks.append(
            {
                "dilation": blk.dilation,
                "kernel_size": blk.kernel_size,
                "dw_q": dw_q[:, 0, :],  # (C, K)
                "dw_s": dw_s,
                "dw_b": dw_b,
                "pw_q": pw_q[:, :, 0],  # (C, C)
                "pw_s": pw_s,
                "pw_b": pw_b,
            }
        )

    head_w = model.head.weight.detach().cpu().numpy().astype(np.float32)[:, :, 0]  # (1, C)
    head_b = model.head.bias.detach().cpu().numpy().astype(np.float32)  # (1,)
    head_q, head_s = quantize_per_channel_int8(head_w[:, :, None])

    return {
        "in_channels": model.in_channels,
        "channels": model.channels,
        "kernel_size": model.kernel_size,
        "dilations": list(model.dilations),
        "stem_q": stem_q[:, :, 0],  # (C, 40)
        "stem_s": stem_s,
        "stem_b": stem_b,
        "blocks": blocks,
        "head_q": head_q[0, :, 0],  # (C,)
        "head_s": float(head_s[0]),
        "head_b": float(head_b[0]),
    }


def streaming_forward_int8_ref(qmodel: Dict, feats: np.ndarray) -> np.ndarray:
    """Bit-exact Python reference matching c_runtime/wake_word_tcn.c.

    feats: (T, 40) float32 -> probs: (T,) float32 in [0, 1].
    Activations are quantized to int8/uint8 [0..127] after ReLU6 (scale = 6/127),
    matching the C99 integer dot-product loops.
    """
    T = feats.shape[0]
    C = qmodel["channels"]
    K = qmodel["kernel_size"]
    probs = np.empty(T, dtype=np.float32)

    # Ring buffers for each block's depthwise input (uint8/int8 in [0..127], scale 6/127)
    ACT_SCALE = np.float32(6.0 / 127.0)
    ACT_INV_SCALE = np.float32(127.0 / 6.0)
    IN_SCALE = np.float32(3.0 / 127.0)
    IN_INV_SCALE = np.float32(127.0 / 3.0)

    rings = []
    ring_pos = []
    for blk in qmodel["blocks"]:
        ring_len = (K - 1) * blk["dilation"] + 1
        rings.append(np.zeros((ring_len, C), dtype=np.int8))
        ring_pos.append(0)

    stem_q = qmodel["stem_q"].astype(np.int32)
    stem_s = qmodel["stem_s"]
    stem_b = qmodel["stem_b"]

    head_q = qmodel["head_q"].astype(np.int32)
    head_s = np.float32(qmodel["head_s"])
    head_b = np.float32(qmodel["head_b"])

    for t in range(T):
        # Quantize input feature frame [-3, 3] -> int8 [-127, 127]
        x_q = np.clip(np.round(feats[t] * IN_INV_SCALE), -127, 127).astype(np.int32)
        # Stem: (C, 40) @ (40,) -> float -> ReLU6 -> int8 [0..127]
        acc = stem_q @ x_q
        h = np.clip(acc.astype(np.float32) * (stem_s * IN_SCALE) + stem_b, 0.0, 6.0)
        h_q = np.clip(np.round(h * ACT_INV_SCALE), 0, 127).astype(np.int8)

        for bi, blk in enumerate(qmodel["blocks"]):
            ring = rings[bi]
            pos = ring_pos[bi]
            ring_len = ring.shape[0]
            ring[pos] = h_q
            d = blk["dilation"]
            dw_q = blk["dw_q"].astype(np.int32)
            # Causal depthwise conv: tap k=0 is oldest, tap k=K-1 is current (pos)
            dw_acc = np.zeros(C, dtype=np.int32)
            for k in range(K):
                idx = (pos - (K - 1 - k) * d) % ring_len
                dw_acc += dw_q[:, k] * ring[idx].astype(np.int32)
            ring_pos[bi] = (pos + 1) % ring_len

            dw_out = np.clip(
                dw_acc.astype(np.float32) * (blk["dw_s"] * ACT_SCALE) + blk["dw_b"],
                0.0,
                6.0,
            )
            dw_out_q = np.clip(np.round(dw_out * ACT_INV_SCALE), 0, 127).astype(np.int32)

            pw_acc = blk["pw_q"].astype(np.int32) @ dw_out_q
            pw_out = pw_acc.astype(np.float32) * (blk["pw_s"] * ACT_SCALE) + blk["pw_b"]
            res = h_q.astype(np.float32) * ACT_SCALE
            h = np.clip(res + pw_out, 0.0, 6.0)
            h_q = np.clip(np.round(h * ACT_INV_SCALE), 0, 127).astype(np.int8)

        logit = float(np.dot(head_q, h_q.astype(np.int32))) * float(head_s * ACT_SCALE) + float(head_b)
        probs[t] = 1.0 / (1.0 + math.exp(-max(-30.0, min(30.0, logit))))

    return probs


def write_c_header(
    qmodel: Dict,
    out_path: Path,
    symbol_prefix: str,
    wake_word_label: str,
    threshold: float,
    window_frames: int,
) -> None:
    """Emit a self-contained C99 const weight header for ESP32-S3 / host runtime."""

    def fmt_i8(arr: np.ndarray) -> str:
        flat = arr.reshape(-1).astype(np.int8)
        return ", ".join(str(int(v)) for v in flat)

    def fmt_f32(arr: np.ndarray) -> str:
        flat = arr.reshape(-1).astype(np.float32)
        return ", ".join(f"{float(v):.8e}f" for v in flat)

    lines: List[str] = [
        f"/* Auto-generated quantized INT8 wake-word model: {wake_word_label} */",
        f"#ifndef ITERATE_KIT_WW_MODEL_{symbol_prefix.upper()}_H",
        f"#define ITERATE_KIT_WW_MODEL_{symbol_prefix.upper()}_H",
        '#include "wake_word_tcn.h"',
        "",
        f"static const int8_t {symbol_prefix}_stem_q[{qmodel['channels'] * qmodel['in_channels']}] = {{",
        f"  {fmt_i8(qmodel['stem_q'])}",
        "};",
        f"static const float {symbol_prefix}_stem_s[{qmodel['channels']}] = {{",
        f"  {fmt_f32(qmodel['stem_s'])}",
        "};",
        f"static const float {symbol_prefix}_stem_b[{qmodel['channels']}] = {{",
        f"  {fmt_f32(qmodel['stem_b'])}",
        "};",
        "",
    ]

    for i, blk in enumerate(qmodel["blocks"]):
        lines.extend(
            [
                f"static const int8_t {symbol_prefix}_b{i}_dw_q[{qmodel['channels'] * qmodel['kernel_size']}] = {{",
                f"  {fmt_i8(blk['dw_q'])}",
                "};",
                f"static const float {symbol_prefix}_b{i}_dw_s[{qmodel['channels']}] = {{",
                f"  {fmt_f32(blk['dw_s'])}",
                "};",
                f"static const float {symbol_prefix}_b{i}_dw_b[{qmodel['channels']}] = {{",
                f"  {fmt_f32(blk['dw_b'])}",
                "};",
                f"static const int8_t {symbol_prefix}_b{i}_pw_q[{qmodel['channels'] * qmodel['channels']}] = {{",
                f"  {fmt_i8(blk['pw_q'])}",
                "};",
                f"static const float {symbol_prefix}_b{i}_pw_s[{qmodel['channels']}] = {{",
                f"  {fmt_f32(blk['pw_s'])}",
                "};",
                f"static const float {symbol_prefix}_b{i}_pw_b[{qmodel['channels']}] = {{",
                f"  {fmt_f32(blk['pw_b'])}",
                "};",
                "",
            ]
        )

    lines.extend(
        [
            f"static const int8_t {symbol_prefix}_head_q[{qmodel['channels']}] = {{",
            f"  {fmt_i8(qmodel['head_q'])}",
            "};",
            "",
            f"static const struct iterate_kit_tcn_model {symbol_prefix}_model = {{",
            f'  .name = "{wake_word_label}",',
            f"  .default_threshold = {threshold:.4f}f,",
            f"  .default_window_frames = {int(window_frames)}U,",
            f"  .stem_q = {symbol_prefix}_stem_q,",
            f"  .stem_s = {symbol_prefix}_stem_s,",
            f"  .stem_b = {symbol_prefix}_stem_b,",
            "  .blocks = {",
        ]
    )
    for i, blk in enumerate(qmodel["blocks"]):
        lines.append(
            f"    {{ .dilation = {blk['dilation']}U, "
            f".dw_q = {symbol_prefix}_b{i}_dw_q, .dw_s = {symbol_prefix}_b{i}_dw_s, .dw_b = {symbol_prefix}_b{i}_dw_b, "
            f".pw_q = {symbol_prefix}_b{i}_pw_q, .pw_s = {symbol_prefix}_b{i}_pw_s, .pw_b = {symbol_prefix}_b{i}_pw_b }},"
        )
    lines.extend(
        [
            "  },",
            f"  .head_q = {symbol_prefix}_head_q,",
            f"  .head_s = {qmodel['head_s']:.8e}f,",
            f"  .head_b = {qmodel['head_b']:.8e}f,",
            "};",
            "",
            "#endif",
            "",
        ]
    )
    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_text("\n".join(lines), encoding="utf-8")


def save_quantized_npz(qmodel: Dict, out_path: Path, meta: Dict) -> None:
    """Save quantized model + metadata for Python/webapp loading."""
    arrays = {
        "stem_q": qmodel["stem_q"],
        "stem_s": qmodel["stem_s"],
        "stem_b": qmodel["stem_b"],
        "head_q": qmodel["head_q"],
        "head_s": np.array([qmodel["head_s"]], dtype=np.float32),
        "head_b": np.array([qmodel["head_b"]], dtype=np.float32),
    }
    for i, blk in enumerate(qmodel["blocks"]):
        arrays[f"b{i}_dw_q"] = blk["dw_q"]
        arrays[f"b{i}_dw_s"] = blk["dw_s"]
        arrays[f"b{i}_dw_b"] = blk["dw_b"]
        arrays[f"b{i}_pw_q"] = blk["pw_q"]
        arrays[f"b{i}_pw_s"] = blk["pw_s"]
        arrays[f"b{i}_pw_b"] = blk["pw_b"]
    out_path.parent.mkdir(parents=True, exist_ok=True)
    np.savez(out_path, **arrays)
    out_path.with_suffix(".json").write_text(json.dumps(meta, indent=2), encoding="utf-8")


def load_quantized_npz(npz_path: Path) -> Tuple[Dict, Dict]:
    data = np.load(npz_path)
    meta = json.loads(npz_path.with_suffix(".json").read_text(encoding="utf-8"))
    blocks = []
    for i, d in enumerate(DILATIONS):
        blocks.append(
            {
                "dilation": d,
                "kernel_size": KERNEL_SIZE,
                "dw_q": data[f"b{i}_dw_q"],
                "dw_s": data[f"b{i}_dw_s"],
                "dw_b": data[f"b{i}_dw_b"],
                "pw_q": data[f"b{i}_pw_q"],
                "pw_s": data[f"b{i}_pw_s"],
                "pw_b": data[f"b{i}_pw_b"],
            }
        )
    qmodel = {
        "in_channels": N_MELS,
        "channels": CHANNELS,
        "kernel_size": KERNEL_SIZE,
        "dilations": list(DILATIONS),
        "stem_q": data["stem_q"],
        "stem_s": data["stem_s"],
        "stem_b": data["stem_b"],
        "blocks": blocks,
        "head_q": data["head_q"],
        "head_s": float(data["head_s"][0]),
        "head_b": float(data["head_b"][0]),
    }
    return qmodel, meta
