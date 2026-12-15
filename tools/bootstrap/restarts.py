"""Offline counterfactual. The production detectors keep their history."""
from collections import Counter
import ctypes as ct
from hashlib import sha256
from pathlib import Path
import numpy as np
from corpus import HOP, RATE


def without_onset(data):
    """Set the post-network onset gain to one. Never rewrite a source file."""
    from bundle import HEAD, HEADER, layout
    from zlib import crc32
    _, stride = layout(data)
    magic, version, count, length, crc = HEADER.unpack_from(data)
    if (magic.rstrip(b"\0") != b"IKWW2" or version != 2 or length != len(data)
            or crc32(data[HEADER.size:]) != crc):
        raise ValueError("Expected an intact IKWW2 pack")
    result = bytearray(data)
    for start in range(length - count * stride, length, stride):
        result[start + HEAD.size - 3] = 0
    result[20:24] = crc32(result[HEADER.size:]).to_bytes(4, "little")
    return bytes(result)


def boundaries(x):
    # Causal, speech-dependent cuts. Never consult the prompt or its timing.
    floor, quiet, voiced = 0.002, 0, 0
    yield 0
    for base in range(0, len(x), 60 * RATE):
        block = x[base:base + 60 * RATE].astype(float).reshape(-1, HOP) / 32768
        for i, level in enumerate(np.sqrt(np.mean(block**2, axis=1)), start=1):
            floor += (level - floor) * (0.16 if level < floor else 0.003)
            if level > max(0.003, floor * 2.4):
                voiced += 1
                quiet = 0
            else:
                quiet += 1
            if quiet == 7:
                if voiced >= 12:
                    yield base + i * HOP
                voiced = 0
    yield len(x)


def strict_start(game, x, cuts):
    """Apply ten times the threshold odds only for the first 1.52 s after a cut."""
    limits = []
    for lib, names in game.engines:
        lib.ww_model_threshold.restype = ct.c_float
        lib.ww_set_params.argtypes = ct.c_int, ct.c_float, ct.c_int
        lib.ww_set_params.restype = None
        for j in range(len(names)):
            p = lib.ww_model_threshold(j)
            q = ct.c_float(10 * p / (1 + 9 * p)).value
            if not 0.01 < p < q < 0.999:
                raise ValueError("Unsupported threshold")
            limits.append((lib, j, p, q))

    def apply(higher):
        for lib, j, p, q in limits:
            threshold = q if higher else p
            lib.ww_set_params(j, threshold, 0)  # preserve each averaging window
            if lib.ww_model_threshold(j) != threshold:
                raise ValueError("Threshold was not applied")

    events = []
    for lo, hi in zip(cuts, cuts[1:]):
        if lo == hi:
            continue
        # Before the first pause, leave the live detector alone. After a
        # pause, change just its threshold and keep counting real frames.
        mid = min(hi, lo + 76 * HOP) if lo else lo
        if mid > lo:
            try:
                apply(True)
                for t, w in game.events(x[lo:mid]):
                    events.append((lo + round(t * RATE), w))
            finally:
                apply(False)
        if hi > mid:
            for t, w in game.events(x[mid:hi], reset=mid == lo):
                events.append((mid + round(t * RATE), w))
    return events


def compare(game, audio, original=False, strict=False):
    x = audio[:len(audio) // HOP * HOP]
    cuts = list(boundaries(x))
    if strict:
        yield "strict", strict_start(game, x, cuts)
        return
    if original:
        yield "original", [(round(t * RATE), w) for t, w in game.events(x)]
    for kind, warm in [("reset", 0), ("prefill", 76 * HOP)]:
        events = []
        for lo, hi in zip(cuts, cuts[1:]):
            if lo == hi:
                continue
            lead = warm if lo else 0
            data = np.pad(x[lo:hi], (lead, 0)) if lead else x[lo:hi]
            for t, name in game.events(data):
                at = round(t * RATE) - lead
                if at > 0:
                    events.append((lo + at, name))
        yield kind, events


def background(game, lab, strict=False, continuous=False):
    result = {}
    for source in ["dev-clean", "dev-other"]:
        path = Path(lab) / "data" / "astra" / "speech" / (source + ".pcm")
        x = np.memmap(path, dtype="<i2", mode="r")
        x = x[:len(x) // HOP * HOP]
        row = dict(hours=len(x) / RATE / 3600, pcm=sha256(memoryview(x)).hexdigest())
        streams = [("continuous", game.events(x))] if continuous else compare(game, x, original=True, strict=strict)
        for kind, events in streams:
            row[kind] = dict(hits=len(events), byName=Counter(w for _, w in events))
        result[source] = row
    return result
