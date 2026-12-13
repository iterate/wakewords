"""Replay one set of public experiments. See COMMUNITY.md for the lab environment.

Read model hashes from stdin. Write aggregate counts to stdout. No volunteer
audio is needed. Both networks see the same waveforms on every trial.
"""
import hashlib
import json
import random
import re
import struct
import subprocess
import sys
import zlib
from collections import Counter
from pathlib import Path

import numpy as np

from corpus import HOP, WORDS, seed_for
from evaluate import Legacy
from replay import Replay
from trials import TEST, continuous, events, pico, trials, verdict

root = Path(__file__).resolve().parents[1]
history = json.loads((root / "web/public/packs/history.json").read_text())
pins = json.load(sys.stdin)
pack = (root / "packs/iterate-pack.ikww").read_bytes()
reference = hashlib.sha256(pack).hexdigest()
assert pins["reference"] == reference == history["runs"][-1]["sha256"]
live = Replay(pack)
rows, blocks, weights = {}, [], {}


def fetch(word, tag, suffix):
    assert re.fullmatch("[a-f0-9]{64}", tag)
    url = f"https://wakewords.iterate.com/api/open/releases/{word}/{tag}.{suffix}"
    data = subprocess.check_output(["curl", "-fsS", "--max-time", "20", "--retry", "2", url])
    assert hashlib.sha256(data).hexdigest() == tag
    return data


def refit(rows, recipe):
    """Independent check of the public logistic fit. Never use test features here."""
    x = np.asarray([r["x"] for r in rows])
    y = np.array([r["label"] in ("tp", "fn") for r in rows])
    if not y.any() or y.all():
        return None
    assert recipe["id"] == "six-head-logistic-v1" and 1 <= recipe["epochs"] <= 128
    weights = np.zeros(5)
    mass = 2 * np.where(y, y.sum(), (~y).sum())
    for _ in range(recipe["epochs"]):
        delta = (1/(1+np.exp(-(x @ weights))) - y) / mass
        gradient = delta @ x
        gradient[1:] += recipe["ridge"] * weights[1:]
        weights -= recipe["step"] * gradient
    return [round(float(v), 10) for v in weights]


def control(rule):
    # A sensitivity check on the same public inputs. Dropping all misses
    # is deliberately stricter than the app's listener review.
    assert rule["train"] == len(rule["examples"])
    assert np.allclose(refit(rule["examples"], rule["recipe"]), rule["weights"], rtol=0, atol=1e-9)
    kept = [r for r in rule["examples"] if r["label"] != "fn"]
    weights = refit(kept, rule["recipe"])
    if weights:
        return dict(train=len(kept), weights=weights, correct=[0, 0])


for word in WORDS:
    item = pins["words"][word]
    blob = fetch(word, item["network"], "ikww")
    assert blob[:5] == b"IKWW1" and blob[32:56].split(b"\0")[0].decode() == word
    assert struct.unpack_from("<IIII", blob, 8) == (1, 1, len(blob), zlib.crc32(blob[32:]))
    blocks.append(blob[32:])
    rule = json.loads(fetch(word, item["calibration"], "json"))
    assert rule["base"] == reference and rule["word"] == word
    assert rule["features"] == ["bias", "peak", "instant", "area", "late"]
    weights[word] = rule["weights"]
    rows[word] = dict(network=item["network"], calibration=item["calibration"],
                      counts=[0]*6, alone=[0]*6, clips=[[0, 0], [0, 0]], control=control(rule))

# IKWW1 shares a frontend. Each word has its own cooldown and can fire independently.
detector = Legacy(root)
body = b"".join(blocks)
detector.words = WORDS
detector.bundle = struct.pack("<8sIIII8x", b"IKWW1", 1, len(WORDS), 32+len(body), zlib.crc32(body)) + body
assert detector.lib.legacy_load(detector.bundle, len(detector.bundle)) == len(WORDS)

pcm = hashlib.sha256()
for word in WORDS:
    rows[word]["sizes"] = [0]*6
    rows[word]["reference"] = [0]*6
for key, example, condition, x, end in trials("test"):
    pcm.update(x.tobytes())
    word = example["word"]
    row, k = rows[word], WORDS.index(word)
    pos = end is not None
    i = 3 * int(condition == "room") + (0 if pos else {"near": 1, "mid": 2}[example["kind"]])
    row["sizes"][i] += 1
    scores, hits = live.run(x)
    wakes = detector(x)
    for field, seq in [("reference", events(hits)), ("counts", wakes),
                       ("alone", [event for event in wakes if event[1] == word])]:
        row[field][i] += int(verdict(seq, word, end)[0] == ("hit" if pos else "reject"))

    # Clip classification is a separate task. Neither the expected class nor
    # the end-time label is used to pick the window or compute the features.
    lead = random.Random(seed_for(key)).randint(800, 47200)
    start = max(0, (lead + example["start"]) // HOP - 20)
    window = slice(start, start+125)
    p, s = scores[window, k, :].astype(float).T / 65536
    features = [1, max(s), max(p), min(1, sum(s)/10), max(s[-35:])]
    decision = sum(a*b for a, b in zip(weights[word], features, strict=True)) >= 0
    for totals, prediction in zip(row["clips"], [(hits[window] == k).any(), decision]):
        totals[int(not pos)] += int(prediction == pos)
    if check := row["control"]:
        answer = sum(a*b for a, b in zip(check["weights"], features, strict=True)) >= 0
        check["correct"][int(not pos)] += int(answer == pos)

for word, row in rows.items():
    assert row.pop("sizes") == history["tests"][word]
    assert row.pop("reference") == history["runs"][-1]["counts"][word]
assert pins["pcm"] == pcm.hexdigest()
print("Matched all reference cells and PCM digest.", file=sys.stderr)

recorded, streams = {}, {}
for _, condition, x, end in pico():
    expected = "reject" if end is None else "hit"
    recorded.setdefault(condition, [0, 0])
    recorded[condition][0] += int(verdict(detector(x), "computer", end)[0] == expected)
    recorded[condition][1] += 1
for source in TEST:
    counts = Counter()
    frames = 0
    for offset, x in continuous(source):
        counts.update(w for _, w in detector(x, offset == 0))
        frames += len(x) // HOP
    streams[source] = dict(frames=frames, hits=counts)
    print(source, frames, "hops", sum(counts.values()), "activations", file=sys.stderr)

print(json.dumps(dict(protocol=history["protocol"], reference=reference, pcm=pcm.hexdigest(),
                      words=rows, recorded=recorded, streams=streams), sort_keys=True))
