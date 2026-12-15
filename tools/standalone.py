"""Replay the single-name releases. See COMMUNITY.md for the pinned inputs.

Read the report on stdin, recompute every count, write the report to stdout.
Only synthetic tests and hashed public model weights are read.
"""
import argparse
import ctypes as ct
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import sys

import numpy as np

root = Path(__file__).resolve().parents[1]
archive = root / "web/public/packs"
pins = json.load(sys.stdin)
parser = argparse.ArgumentParser()
parser.add_argument("--spec", type=Path, help="Bootstrap bank, omitted for the original lab")
args = parser.parse_args()
if args.spec:
    sys.path.insert(0, str(root / "tools/bootstrap"))
    from bootstrap import prepare
    prepare(args.spec)
else:
    sys.path.insert(0, os.environ["WAKE_LAB"])
    import tables
    tables.RUNTIME = root / "runtime"

from corpus import HOP, ROOT, WORDS
from frontend import RUNTIME, compile_c
from replay import Replay
from trials import trials, verdict


def digest(data):
    return hashlib.sha256(data).hexdigest()


def read(name):
    return json.loads((archive / name).read_text())


catalog = read("index.json")
reference = pins["reference"]
assert re.fullmatch("[0-9a-f]{64}", reference)
if args.spec:
    benchmark = read(f"bootstrap/{reference}.json")
    assert benchmark["sha256"] == reference and benchmark["split"] == "test"
    assert pins["cohort"] == benchmark["cohort"]
else:
    benchmark = read("history.json")
    original = read("replay.json")
    assert reference == original["reference"] == benchmark["runs"][-1]["sha256"]
    assert pins["cohort"] == original["pcm"]

# Reset on each trial. Use the two production runtimes, loading just one
# detector at a time so another name cannot cause or suppress a wake.
legacy = compile_c("legacy", [ROOT / "legacy.c"] + [
    RUNTIME / f"wake_word_{name}.c" for name in ("bundle", "dsp", "tcn")])
legacy.legacy_load.argtypes = ct.c_char_p, ct.c_size_t
legacy.legacy_replay.argtypes = ct.c_void_p, ct.c_int, ct.c_void_p, ct.c_int
legacy.legacy_replay.restype = None


def frames(net, x):
    if isinstance(net, Replay):
        return np.flatnonzero(net.run(x)[1] >= 0)
    if legacy.legacy_load(net, len(net)) != 1:
        raise ValueError("Expected one IKWW1 detector")
    hits = np.empty(len(x) // HOP, dtype="u1")
    legacy.legacy_replay(x.ctypes.data, len(hits), hits.ctypes.data, 1)
    return np.flatnonzero(hits)


models, results = {}, {}
for word, ids in pins["words"].items():
    assert word in WORDS and re.fullmatch("[a-z]{2,23}", word)
    assert ids and len(set(ids)) == len(ids)
    entry = next(r for r in catalog["models"] if r["name"] == word)
    if args.spec:
        assert next(p for p in catalog["packs"] if p["id"] == entry["pack"])["sha256"] == reference
    data = (archive / Path(entry["pack_url"]).name).read_bytes()
    live = digest(data)
    assert live == entry["pack_sha256"]
    models[word] = {live: Replay(data)}
    assert models[word][live].n == 1
    for key in ids:
        assert re.fullmatch("[a-f0-9]{64}", key)
        url = f"https://wakewords.iterate.com/api/open/releases/{word}/{key}.ikww"
        blob = subprocess.check_output(["curl", "-fsS", "--max-time", "15", "--retry", "2", url])
        assert digest(blob) == key and blob[:5] == b"IKWW1"
        assert blob[32:56].split(b"\0")[0].decode() == word
        models[word][key] = blob
    results[word] = dict(live=live, tests=[0]*6, counts={key: [0]*6 for key in models[word]})

# Bind the report to the complete original trial order, including the
# unscored words. The two existing benchmarks encode this differently.
fingerprint = hashlib.sha256()
for key, example, condition, audio, end in trials("test"):
    word, kind = example["word"], example["kind"]
    x = np.ascontiguousarray(audio, dtype="<i2")
    if args.spec:
        fingerprint.update(json.dumps([key, word, kind, condition, end], separators=(",", ":")).encode())
        fingerprint.update(hashlib.sha256(memoryview(x)).digest())
    else:
        fingerprint.update(memoryview(x))
    if word not in results:
        continue
    result = results[word]
    cell = 3 * int(condition == "room") + (0 if end is not None else {"near": 1, "mid": 2}[kind])
    result["tests"][cell] += 1
    expected = "hit" if end is not None else "reject"
    for model, net in models[word].items():
        events = [((int(frame)+1)*.02, word) for frame in frames(net, x)]
        result["counts"][model][cell] += int(verdict(events, word, end)[0] == expected)

assert fingerprint.hexdigest() == pins["cohort"]
for word, r in results.items():
    assert r["tests"] == benchmark["tests"][word]
    if not args.spec:
        # The first IKWW1 release had a separate cooldown for each word.
        # Its isolated results must match the earlier independent replay.
        first = original["words"][word]
        assert r["counts"][first["network"]] == first["alone"]
# When extending a published comparison, old trials must be identical.
for word, old in pins.get("results", {}).items():
    fresh = results[word]
    assert fresh["live"] == old["live"] and fresh["tests"] == old["tests"], word
    for key, counts in old["counts"].items():
        assert fresh["counts"][key] == counts, (word, key)
print(json.dumps(dict(protocol="one-detector-v1", reference=reference, cohort=pins["cohort"],
                      words=pins["words"], results=results), sort_keys=True))
