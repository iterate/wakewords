"""Replay immutable export bytes, preserving raw counts and dataset identity."""
import argparse
from collections import Counter, defaultdict
import hashlib
import json
import statistics

import numpy as np
from bundle import HEAD, HEADER, layout
from corpus import DATA, HOP, RATE, RUNS, WORDS, Reader, records
from replay import Replay
from trials import DEV, TEST, continuous, events, trials, verdict


def diagnostic():
    read = Reader()
    for row in records("variety"):
        start = RATE
        audio = np.pad(read(row), (start, RATE // 2))
        end = (start + row["end"]) / RATE if row["end"] > 0 else None
        yield row["shard"] + ":" + str(row["offset"]), row, "independent", audio, end


def detect(net, audio, reset=True):
    if hasattr(net, "events"):
        return net.events(audio, reset)
    return events(net.run(audio, reset=reset)[1])


def evaluate(net, stream):
    totals = {w: [0] * 6 for w in WORDS}
    counts = {w: [0] * 6 for w in WORDS}
    failures = {w: dict.fromkeys(["miss", "wrong", "early", "late", "multiple"], 0) for w in WORDS}
    triggered = {w: Counter() for w in WORDS}
    engines = defaultdict(Counter)
    forms = defaultdict(lambda: defaultdict(lambda: defaultdict(Counter)))
    speakers = set()
    fingerprint = hashlib.sha256()
    latency = defaultdict(list)
    for key, row, env, audio, end in stream:
        word, kind = row["word"], row["kind"]
        fingerprint.update(json.dumps([key, word, kind, env, end], separators=(",", ":")).encode())
        fingerprint.update(hashlib.sha256(memoryview(np.ascontiguousarray(audio))).digest())
        speakers.add(row["speaker"])
        detected = detect(net, audio)
        status, delay = verdict(detected, word, end)
        index = (3 if env == "room" else 0) + (0 if end is not None else 1 if kind == "near" else 2)
        if end is not None and "pronunciation" in row:
            form = forms[word][row["pronunciation"]][env]
            form["calls"] += 1
            form["hits"] += int(status == "hit")
        totals[word][index] += 1
        counts[word][index] += int(status in ("hit", "reject"))
        if status == "hit":
            latency[word].append(delay)
        elif end is not None:
            failures[word][status] += 1
        else:
            triggered[word].update(w for t,w in detected)
        row_stats = engines[row["engine"] + "/" + word]
        row_stats[status] += 1
        row_stats[kind] += 1
    if not all(sum(t[:3]) and t[0] and t[1]+t[2] for t in totals.values()):
        raise ValueError("Need positive and negative examples for each word")
    return dict(tests=totals, counts=counts, failures=failures, falseTriggers=triggered,
                engines=engines, pronunciations=forms, speakers=len(speakers), cohort=fingerprint.hexdigest(),
                medianHitMs={w: round(statistics.median(values),1) for w,values in latency.items()})


def background(net, sources):
    results = {}
    for src in sources:
        frames = 0
        found = Counter()
        for offset, audio in continuous(src):
            found.update(word for _,word in detect(net, audio, reset=offset == 0))
            frames += len(audio) // HOP
        hours = frames * HOP / RATE / 3600
        if not hours:
            raise ValueError(f"Empty stream {src}")
        results[src] = dict(hours=hours, events=sum(found.values()), byWord=dict(found))
        print(src, round(hours,2), "hours", dict(found), flush=True)
    return results


def stress(net):
    """Repeat the same development calls and decoys under two microphone conditions."""
    from corpus import seed_for
    from trials import microphone_levels
    read = Reader()
    selected = {}
    for row in records("synth", "dev"):
        if row["speaker"].startswith("piper/en_GB-cori/") or row["kind"] not in ("solo", "near"):
            continue
        key = row["speaker"], row["word"], row["kind"], row.get("pronunciation", "")
        seed = seed_for(row["shard"] + ":" + str(row["offset"]))
        if key not in selected or seed < selected[key][0]:
            selected[key] = seed, row
    digest = hashlib.sha256()
    levels = {label: {w: Counter() for w in WORDS} for label in ("gain_36", "snr_6")}
    for key, (seed, row) in sorted(selected.items()):
        end = 2 + row["end"] / RATE if row["end"] > 0 else None
        audio = read(row)
        digest.update(json.dumps([key, seed, end]).encode())
        for label, wave in microphone_levels(audio, seed):
            if label in levels:
                digest.update(hashlib.sha256(memoryview(wave)).digest())
                status, _ = verdict(detect(net, wave), row["word"], end)
                levels[label][row["word"]][status] += 1
    if not all(c["hit"] + c["miss"] and c["reject"] + c["false"] for c in levels["snr_6"].values()):
        raise ValueError("Incomplete microphone check")
    return dict(microphones=levels, cohort=digest.hexdigest(), examples=len(selected))


def main(argv):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("run")
    parser.add_argument("--split", choices=["dev", "test", "independent"], default="dev")
    parser.add_argument("--streams", nargs="*")
    parser.add_argument("--stress", action="store_true", help="Development-only microphone checks")
    parser.add_argument("--game", action="append", help="Repeat for each companion IKWW2 file in game order")
    parser.add_argument("--sha256", help="Pin the chosen model before testing")
    args = parser.parse_args(argv)
    dest = RUNS / args.run
    data = (dest / "candidate.ikww").read_bytes()
    digest = hashlib.sha256(data).hexdigest()
    if (args.split != "dev" or args.sha256) and args.sha256 != digest:
        parser.error(f"Freeze the model first. Expected --sha256 {digest}")
    if args.game:
        from play import Game
        from pathlib import Path
        companions = [Path(path).read_bytes() for path in args.game]
        net = Game([*companions, data])
    else:
        net = Replay(data)
    _, stride = layout(data)
    count = HEADER.unpack_from(data)[2]
    names = [HEAD.unpack_from(data, len(data) - i*stride)[0].rstrip(b"\0").decode()
             for i in range(count, 0, -1)]
    if names != WORDS:
        raise ValueError("Mismatched word order")
    if args.stress:
        if args.split != "dev" or args.game or args.streams is not None:
            parser.error("The microphone check is for development, in isolation")
        result = dict(name=args.run, split="dev", sha256=digest, **stress(net))
        (dest / "stress.json").write_text(json.dumps(result, indent=2) + "\n")
        print("Repeated microphone test", args.run, result["examples"], result["cohort"])
        return
    if args.split == "independent":
        opts, extra, clips = [], [], diagnostic()
    elif args.split == "dev":
        opts, extra, clips = DEV, ["arguments"], trials(args.split)
    else:
        opts, extra, clips = TEST, ["world", "panels", "hpr", "floss", "community"], trials(args.split)
    sources = opts if args.streams is None else args.streams
    if len(sources) != len(set(sources)) or set(sources) - set(opts + extra):
        raise ValueError("Repeated or out-of-split stream")
    stats = evaluate(net, clips)
    for word in WORDS:
        actual, total = stats["counts"][word], stats["tests"][word]
        print(word, actual, "/", total, stats["failures"][word], flush=True)
    print("Matched calls", json.dumps(stats["pronunciations"]), flush=True)
    results = background(net, sources)
    report = dict(name=args.run, split=args.split, sha256=digest, bytes=len(data), **stats, streams=results)
    if args.game:
        report.update(companions=[hashlib.sha256(pack).hexdigest() for pack in companions], listening=net.names)
        if len(companions) == 1:
            report["companion"] = report["companions"][0]
    filename = ("game-" if args.game else "") + args.split + ".json"
    (dest / filename).write_text(json.dumps(report, indent=2) + "\n")
    print(args.split, digest, stats["speakers"], "synthetic voices")
