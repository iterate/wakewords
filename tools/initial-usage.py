"""Recover public aggregate quantities once from the original lab, without decoding speech.

Usage: python tools/initial-usage.py LAB LOGS > web/initial-usage.json
Uses the original Mac's file modification times to place completed work
before each benchmark. Do not reconstruct dates from a restored volume.
"""
import ast
from collections import Counter
from hashlib import sha256
import json
from pathlib import Path
import re
import struct
import sys
import zipfile

lab, logs = map(Path, sys.argv[1:])
history = json.loads(Path("web/public/packs/history.json").read_text())
data = lab / "data/astra"
runs = lab / "runs/astra"
words = list(history["tests"])
banks = {word: Counter() for word in words}
shared = Counter()
captures = []
for r in history["runs"]:
    f = runs / r["name"] / "candidate.ikww"
    assert sha256(f.read_bytes()).hexdigest() == r["sha256"]
    captures.append(dict(model=r["name"], at=int(f.stat().st_mtime*1000)))
assert all(a["at"] < b["at"] for a, b in zip(captures, captures[1:]))
last = captures[-1]["at"]

def frames(file):
    # These cached arrays hold the full response resampled to mono 16 kHz.
    with zipfile.ZipFile(file) as bundle, bundle.open("x.npy") as stream:
        assert stream.read(8) == b"\x93NUMPY\x01\x00"
        n, = struct.unpack("<H", stream.read(2))
        header = ast.literal_eval(stream.read(n).decode("ascii"))
        assert len(header["shape"]) == 1
        return header["shape"][0]

for provider in ("openai", "gemini", "edge"):
    for f in sorted((data / "tts" / provider).glob("*/*.npz")):
        word = f.name.split("-")[1]
        assert word in banks
        assert f.stat().st_mtime*1000 <= captures[0]["at"]
        banks[word][provider+"Calls"] += 1
        banks[word][provider+"Samples"] += frames(f)
    failures = sum(line.startswith(provider+" ") for line in (logs / (provider+".log")).read_text().splitlines())
    if failures:
        shared[provider+"RetriesOrErrors"] = failures

# Count the local banks once, regardless of how often a model trained on
# them. Online responses are already counted in full, before trimming.
for folder in ("synth","endings","variety","contrasts","speech","music","spoken","human","talks","acoustics"):
    for f in sorted((data / folder).glob("*.jsonl")):
        if f.stat().st_mtime*1000 > last:
            continue
        with f.open() as lines:
            for line in lines:
                row = json.loads(line)
                source = row.get("engine")
                if source in ("openai","gemini","edge"):
                    continue
                unit = source if source in ("piper","kokoro") else "extracted"
                bank = banks.get(row.get("word"), shared)
                bank[unit+"Clips"] += 1
                bank[unit+"Samples"] += row["length"]

fits = []
for f in logs.glob("*.log"):
    if f.stat().st_size>40000 or f.stat().st_mtime*1000 > last:
        continue
    text = f.read_text(errors="ignore").strip()
    job = re.match(r"(?:Namespace\(run=|\{'run': )'([a-z0-9-]+)'", text)
    elapsed = re.search(r"qat (\d+)/\1 .*train_peak_recall=\S+ elapsed=([\d.]+)s$", text)
    if not job or not elapsed or not (runs / job[1] / "net.pt").exists():
        continue
    assert not any(prev["fit"] == job[1] for prev in fits)
    fits.append(dict(fit=job[1],at=int(f.stat().st_mtime*1000),wallMs=round(float(elapsed[2])*1000)))
fits.sort(key=lambda fit:fit["at"])
assert len(fits) >= 10 and all(bank["openaiCalls"] > 0 for bank in banks.values())
print(json.dumps(dict(release=history["runs"][-1]["sha256"], captures=captures, fits=fits, banks=banks, shared=shared),
                 sort_keys=True, indent=2))
