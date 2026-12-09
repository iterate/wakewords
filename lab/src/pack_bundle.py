"""Pack one or more trained INT8 wake-word models into a portable, OTA-updatable .ikww bundle.

Example:
  wakeword-lab/.venv/bin/python wakeword-lab/src/pack_bundle.py \
    --model iterate:/agents/main \
    --model ok_iterate:/agents/main \
    --model jeeves:/agents/butler \
    --model ok_jeeves:/agents/butler \
    --out wakeword-lab/runs/iterate-pack.ikww
"""

from __future__ import annotations

import argparse
import hashlib
import struct
import zlib
from pathlib import Path
from typing import List, Tuple

import numpy as np

from model import load_quantized_npz

ROOT = Path(__file__).resolve().parent.parent
RUNS_DIR = ROOT / "runs"


def _pad4(buf: bytearray) -> None:
    rem = len(buf) % 4
    if rem:
        buf.extend(b"\x00" * (4 - rem))


def _fixed_str(s: str, size: int) -> bytes:
    raw = s.encode("ascii")[: size - 1]
    return raw + b"\x00" * (size - len(raw))


def pack_bundle(specs: List[Tuple[str, str, float | None, int | None]]) -> bytes:
    payload = bytearray()
    for target, route, th_override, win_override in specs:
        npz_path = RUNS_DIR / target / "model_int8.npz"
        qmodel, meta = load_quantized_npz(npz_path)
        th = th_override if th_override is not None else float(meta["threshold"])
        win = win_override if win_override is not None else int(meta["window_frames"])
        dilations = list(qmodel["dilations"])
        dils8 = dilations + [0] * (8 - len(dilations))

        _pad4(payload)
        # Model header (108 bytes)
        payload.extend(_fixed_str(target, 24))
        payload.extend(_fixed_str(route, 64))
        payload.extend(struct.pack("<f", th))
        payload.extend(
            struct.pack(
                "<5B8B3B",
                win,
                int(qmodel["in_channels"]),
                int(qmodel["channels"]),
                int(qmodel["kernel_size"]),
                len(qmodel["blocks"]),
                *dils8,
                0,
                0,
                0,
            )
        )

        # Stem
        payload.extend(np.ascontiguousarray(qmodel["stem_q"], dtype="<i1").tobytes())
        _pad4(payload)
        payload.extend(np.ascontiguousarray(qmodel["stem_s"], dtype="<f4").tobytes())
        payload.extend(np.ascontiguousarray(qmodel["stem_b"], dtype="<f4").tobytes())

        # Blocks
        for blk in qmodel["blocks"]:
            payload.extend(np.ascontiguousarray(blk["dw_q"], dtype="<i1").tobytes())
            _pad4(payload)
            payload.extend(np.ascontiguousarray(blk["dw_s"], dtype="<f4").tobytes())
            payload.extend(np.ascontiguousarray(blk["dw_b"], dtype="<f4").tobytes())

            payload.extend(np.ascontiguousarray(blk["pw_q"], dtype="<i1").tobytes())
            _pad4(payload)
            payload.extend(np.ascontiguousarray(blk["pw_s"], dtype="<f4").tobytes())
            payload.extend(np.ascontiguousarray(blk["pw_b"], dtype="<f4").tobytes())

        # Head
        payload.extend(np.ascontiguousarray(qmodel["head_q"], dtype="<i1").tobytes())
        _pad4(payload)
        payload.extend(struct.pack("<ff", float(qmodel["head_s"]), float(qmodel["head_b"])))

    _pad4(payload)
    total_bytes = 32 + len(payload)
    crc = zlib.crc32(payload) & 0xFFFFFFFF
    header = struct.pack(
        "<8sIIIIII",
        b"IKWW1\x00\x00\x00",
        1,
        len(specs),
        total_bytes,
        crc,
        0,
        0,
    )
    return header + bytes(payload)


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument(
        "--model",
        action="append",
        default=[],
        help="Model spec as 'name[:route_context[:threshold[:window]]]'",
    )
    parser.add_argument("--out", type=Path, default=RUNS_DIR / "iterate-pack.ikww")
    args = parser.parse_args()

    raw_specs = args.model or [
        "iterate:/agents/main",
        "ok_iterate:/agents/main",
        "jeeves:/agents/butler",
        "ok_jeeves:/agents/butler",
        "ok_tldraw:/apps/tldraw",
    ]
    specs = []
    for item in raw_specs:
        parts = item.split(":")
        name = parts[0]
        route = parts[1] if len(parts) > 1 else ""
        th = float(parts[2]) if len(parts) > 2 and parts[2] else None
        win = int(parts[3]) if len(parts) > 3 and parts[3] else None
        specs.append((name, route, th, win))

    blob = pack_bundle(specs)
    args.out.parent.mkdir(parents=True, exist_ok=True)
    args.out.write_bytes(blob)
    sha256 = hashlib.sha256(blob).hexdigest()
    crc = zlib.crc32(blob[32:]) & 0xFFFFFFFF
    print(f"Packed {len(specs)} model(s) -> {args.out}")
    print(f"  bytes  : {len(blob):,} ({len(blob)/1024:.1f} KB)")
    print(f"  crc32  : 0x{crc:08x}")
    print(f"  sha256 : {sha256}")
    for name, route, th, win in specs:
        print(f"  - {name:12s} route={route or '(default)'}")


if __name__ == "__main__":
    main()
