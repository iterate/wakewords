"""Offline counterfactual. The production detectors keep their history."""
from collections import Counter
from hashlib import sha256
from pathlib import Path
import numpy as np
from corpus import HOP, RATE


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


def compare(game, audio, original=False):
    x = audio[:len(audio) // HOP * HOP]
    cuts = list(boundaries(x))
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


def background(game, lab):
    result = {}
    for source in ["dev-clean", "dev-other"]:
        path = Path(lab) / "data" / "astra" / "speech" / (source + ".pcm")
        x = np.memmap(path, dtype="<i2", mode="r")
        x = x[:len(x) // HOP * HOP]
        row = dict(hours=len(x) / RATE / 3600, pcm=sha256(memoryview(x)).hexdigest())
        for kind, events in compare(game, x, original=True):
            row[kind] = dict(hits=len(events), byName=Counter(w for _, w in events))
        result[source] = row
    return result
