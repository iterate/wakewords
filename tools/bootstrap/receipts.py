"""Build public training receipts from local logs and synthetic manifests only."""
from argparse import ArgumentParser
from collections import Counter, defaultdict
from datetime import datetime
from hashlib import sha256
import json
from pathlib import Path

from bootstrap import excluded_near
import re

ROOT = Path(__file__).resolve().parents[2]
PUBLIC = ROOT / "web/public/packs/bootstrap"


def read(path):
    return json.loads(path.read_text())


def rows(path):
    # The pilot writer used a literal newline escape between stage records.
    with path.open() as stream:
        for line in stream:
            for entry in line.rstrip().removesuffix("\\n").split("\\n{"):
                if entry:
                    yield json.loads(entry if entry.startswith("{") else "{" + entry)


def ms(iso):
    return round(datetime.fromisoformat(iso).timestamp() * 1000)


def save(path, value):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(value, ensure_ascii=False, indent=2, allow_nan=False) + "\n")


def archive(path, value):
    if not path.exists():
        save(path, value)
    elif read(path) != value:
        raise ValueError(f"Cannot rewrite published evidence in {path.name}")


def artifact(data, ext):
    digest = sha256(data).hexdigest()
    PUBLIC.mkdir(parents=True, exist_ok=True)
    (PUBLIC / f"{digest}.{ext}").write_bytes(data)
    return digest


def weights(folder):
    """Save plain numeric tensors only. No executable checkpoint objects."""
    import io
    import torch
    import numpy as np
    data = torch.load(folder / "net.pt", map_location="cpu", weights_only=True)
    layers = {k: v.numpy() for k, v in data.items()}
    if any(not re.fullmatch(r"[a-zA-Z0-9_.]+", key) or value.dtype.hasobject or not np.isfinite(value).all()
           for key, value in layers.items()):
        raise ValueError("Invalid parameter")
    stream = io.BytesIO()
    np.savez(stream, **layers)
    result = {"weights": artifact(stream.getvalue(), "npz")}
    if (folder / "candidate.ikww").exists():
        result["pack"] = artifact((folder / "candidate.ikww").read_bytes(), "ikww")
    return result


def contexts(spec, turns):
    from greetings import CUE_HOPS
    total = spec["pairs"] * spec["copies"]
    quarter = total // 4 if turns else 0
    expected = Counter(greeting=total-2*quarter, greetingSecond=quarter, bareSecond=quarter)
    if (spec["cueHops"] != CUE_HOPS or len(spec["longestMs"]) != 2 or
            not all(0 < n <= CUE_HOPS * 20 for n in spec["longestMs"]) or
            Counter(spec["contexts"]) != expected):
        raise ValueError("Invalid temporal context")
    for name, choices, count in [
        ("backgrounds", ["speech", "noise", "music"], quarter),
        ("snrDb", ["-6", "-3", "0", "3", "6"], quarter),
        ("gapHops", [str(n) for n in range(6, 49)], 2 * quarter)
    ]:
        values = spec[name]
        if sum(values.values()) != count or any(k not in choices or type(n) is not int or n < 0 for k, n in values.items()):
            raise ValueError("Invalid difficulty counts")
    return {key: spec[key] for key in ["cueHops", "longestMs", "contexts", "backgrounds", "snrDb", "gapHops"]}


def reservation(folder, entry):
    """Reconcile the shared clock with the actual start, logged to whole seconds."""
    args = entry["args"]
    slot = folder / (args[0] + ".slot.json")
    path = folder / (args[0] + ".manifest.json")
    if not slot.exists() and not path.exists():
        return {}
    r = read(slot)
    manifest = read(path)
    start = ms(entry["start"])
    if (r["recipe"] != sha256(path.read_bytes()).hexdigest() or
            manifest["spec"] != entry["recipe"] or manifest["command"][-len(args):] != args or
            not all(type(r[k]) is int for k in ("after","until","next")) or
            r["until"] - r["after"] != 90000 or r["next"] < r["until"] + 1800000 or
            start + 999 < r["after"] or start >= r["until"]):
        raise ValueError("Fit does not match its reserved training interval")
    return {"slot": {k: r[k] for k in ("recipe","after","until","next")}}


def stages(folders):
    """Allow-list event fields. Drop machine paths and keep failed attempts."""
    results = {}
    for folder in folders:
        names = list(read(folder / "spec.json"))
        for entry in rows(folder / "stages.jsonl"):
            task = entry["action"]
            args = entry["args"]
            switches = [Path(s).name for s in args]
            if any(not re.fullmatch(r"[-a-zA-Z0-9_.]+", s) for s in [task, *names, *switches]):
                raise ValueError("Unexpected argument in stage log")
            row = {k: entry[k] for k in ("start", "end", "action", "seconds", "success", "recipe")}
            if "variants" in entry:
                row["variants"] = entry["variants"]
            row.update(words=names, args=switches, wallMs=round(1000*entry["seconds"]))
            if task in ("train", "mix", "exchanges", "greetings", "calibrate", "mine", "report"):
                row["run"] = args[0]
            if task == "train" and switches[0] == args[0]:
                row.update(reservation(folder, entry))
            if task == "train" and entry["success"]:
                trained = folder / "runs" / row["run"]
                row.update(weights(trained))
                spec = read(trained / "train.json")
                row["settings"] = {k: spec[k] for k in ("samples", "init", "seed", "device", "epochs", "qat", "lr", "batch")}
            if task in ("mix", "exchanges", "greetings") and entry["success"]:
                spec = read(folder / "runs" / row["run"] / "samples.json")
                row["settings"] = {k: spec[k] for k in ("count", "seed", "conversations", "music", "paired", "focus")}
                # Parallel synthesis can add voices after a mixture was made.
                # Publish the exact source list so an earlier run stays reproducible.
                sources = spec.get("synth", [])
                if any(not re.fullmatch(r"[-a-zA-Z0-9_.]+\.jsonl", s) for s in sources):
                    raise ValueError("Unexpected synthetic manifest name")
                row["settings"]["synth"] = sources
                if task in ("exchanges", "greetings"):
                    pairs = spec["exchanges"] if task == "exchanges" else spec["pairs"]
                    copies = 1 if task == "exchanges" else spec["copies"]
                    if min(pairs, copies) < 1 or pairs*copies*2 != spec["count"] or any(
                            not re.fullmatch("[0-9a-f]{64}", spec[k]) for k in ("pcmSHA256", "mixerSHA256")):
                        raise ValueError("Invalid exchange receipt")
                    labels = Counter(spec["labels"])
                    if any(v < 0 for v in labels.values()) or any(
                            labels[a] + labels[b] != pairs for a, b in [("cmd", "solo"), ("near", "mid")]):
                        raise ValueError("Unbalanced exchange receipt")
                    settings = row["settings"]
                    settings["labels"] = {k: labels[k] for k in ("cmd", "solo", "near", "mid")}
                    for k in ("pcmSHA256", "mixerSHA256"):
                        settings[k] = spec[k]
                    if task == "exchanges":
                        settings["exchanges"] = pairs
                    else:
                        from greetings import INVITATIONS
                        invitations = "--invitations" in switches
                        if invitations and ("--turns" not in switches or spec["starters"] != list(INVITATIONS)):
                            raise ValueError("Invalid invitation receipt")
                        if (not 1 <= spec["speakers"] <= pairs or spec["words"] != names or
                                (not invitations and any(not re.fullmatch("[a-zA-Z ]{1,16}", s)
                                                         for s in spec["starters"])) or
                                len(set(spec["starters"]))*len(names)*spec["repeats"] != pairs):
                            raise ValueError("Invalid greeting receipt")
                        if "cueHops" in spec or "--turns" in switches:
                            settings.update(contexts(spec, "--turns" in switches))
                        for k in ("pairs", "copies", "speakers", "starters", "repeats"):
                            settings[k] = spec[k]
            if ms(row["end"]) < ms(row["start"]) or entry.get("volunteerSeconds") != 0:
                raise ValueError("Only synthetic runs supported")
            results[json.dumps(row, sort_keys=True)] = row
    return sorted(results.values(), key=lambda e: e["start"])


def identity(row):
    return tuple(row.get(k) for k in ("word", "voice", "split", "kind", "text", "style"))


def inventory(manifests, spec):
    exclude = excluded_near(spec)
    units = defaultdict(Counter)
    kept = Counter()
    speakers = defaultdict(set)
    for kind in ["synth", "variety"]:
        for path in sorted((manifests / kind).glob("*.jsonl")):
            for row in rows(path):
                if kind == "synth" and exclude(row):
                    units[row["word"]]["excludedNear"] += 1
                    continue
                engine = row["speaker"].split("/")[0]
                if engine not in ("piper", "edge", "gemini", "kokoro"):
                    raise ValueError("Unexpected speech source")
                group = "independent" if kind == "variety" else row["split"]
                if row["speaker"].startswith("piper/en_GB-cori/"):
                    group = "fixture"
                speakers[row["speaker"]].add(group)
                unit = units[row["word"]]
                unit[engine + "Clips"] += 1
                unit[engine + "Samples"] += row["length"]
                unit[group] += 1
                if engine == "gemini":
                    kept[identity(row)] += 1
    if any(len(groups) > 1 for groups in speakers.values()):
        raise ValueError("Speaker overlap between splits")
    return units, kept, Counter(next(iter(groups)) for groups in speakers.values())


def speech(folders, kept):
    receipts = []
    for path in sorted({p.resolve() for folder in folders for p in folder.glob("data/tts/gemini-*/usage.jsonl")}):
        for request in rows(path):
            row = {k: request.get(k) for k in ("word", "model", "version", "voice", "accent", "split", "kind",
                                                "start", "end", "status", "nanoUsd")}
            usage = request["usage"]
            row["inputTokens"] = usage.get("promptTokenCount")
            row["audioTokens"] = usage.get("candidatesTokenCount")
            key = identity(request)
            row["accepted"] = bool(kept[key] and request.get("sha256"))
            if not 100 <= row["status"] <= 599 and row["status"] != 0:
                raise ValueError("Invalid status")
            if row["inputTokens"] is not None and row["audioTokens"] is not None:
                if row["nanoUsd"] != 500*row["inputTokens"] + 9000*row["audioTokens"]:
                    raise ValueError("Update the rate schedule before combining different speech prices")
            if row["accepted"]:
                kept[key] -= 1
            receipts.append(row)
    if sum(kept.values()):
        raise ValueError("Missing paid speech receipt")
    return sorted(receipts, key=lambda r: r["start"])


def publish_choice(path, runs, release, tasks, previous=None):
    from freeze import results, select
    choice = read(path)
    expected = choice["models"]
    rows = [results(runs / r["name"]) for r in expected]
    if rows != expected or select(rows)["sha256"] != release or release != choice["release"]:
        raise ValueError("The frozen choice must match the development evidence and the release")
    # Keep a shipped model's original decision and its earlier test intact.
    # Only new candidates may enter a later, explicitly labelled comparison.
    prior = previous["models"] if previous else []
    if previous and (ms(previous["frozenAt"]) >= ms(choice["frozenAt"]) or rows[:len(prior)] != prior
                     or len(rows) == len(prior) or len({r["name"] for r in rows}) != len(rows)
                     or len({r["sha256"] for r in rows}) != len(rows)):
        raise ValueError("A comparison must extend the original frozen decision")
    new = {r["name"]: r["sha256"] for r in rows[len(prior):]}
    missing = {(model, stress) for model in new for stress in (False, True)}
    for task in tasks:
        if task["action"] != "report" or task.get("run") not in new:
            continue
        if set(task["args"]) & {"test", "independent"}:
            if ms(task["start"]) < ms(choice["frozenAt"]) or new[task["run"]] not in task["args"]:
                raise ValueError("Test evaluation must pin the export after its development decision")
        elif task["success"] and "--game" not in task["args"] and ms(task["end"]) <= ms(choice["frozenAt"]):
            missing.discard((task["run"], "--stress" in task["args"]))
    if missing:
        raise ValueError("Each development and noise check must finish before the decision")
    name = rows[-1]["sha256"] + "-comparison.json" if previous else release + "-selection.json"
    for row in rows[len(prior):]:
        folder = runs / row["name"]
        key = artifact((folder / "candidate.ikww").read_bytes(), "ikww")
        for tag in ("dev", "stress"):
            archive(PUBLIC / f"{key}-{tag}.json", read(folder / f"{tag}.json"))
    archive(PUBLIC / name, choice)
    return name


def comparison(paths, original, runs, words, tasks, snapshot):
    """Repeat the same benchmarks without changing the detector served to players."""
    # A replay must follow the decision that introduced its detector. Later
    # freezes keep that deadline, even when they select a different winner.
    choice = read(original)
    name = choice["release"] + "-selection.json"
    decisions = {row["sha256"]: name for row in choice["models"]}
    for path in paths:
        previous, choice = choice, read(path)
        name = publish_choice(path, runs, choice["release"], tasks, previous)
        for row in choice["models"][len(previous["models"]):]:
            decisions[row["sha256"]] = name
    models, references = [], {}
    for row in choice["models"]:
        model, key = row["name"], row["sha256"]
        folder = runs / model
        point = snapshot(model)
        if key in decisions and decisions[key] != name:
            point["selection"] = decisions[key]
        if (folder / "net.pt").exists():
            point["weights"] = weights(folder)["weights"]
            if not any(t.get("weights") == point["weights"] for t in tasks):
                raise ValueError("A recalibration must identify an original fit")
        scores = {word: {} for word in words}
        for tag in ("dev", "stress", "test", "game-test", "independent"):
            file = folder / (tag + ".json")
            if not file.exists():
                continue
            report = read(file)
            split = {"stress": "dev", "game-test": "test"}.get(tag, tag)
            if report["name"] != model or report["sha256"] != key or report["split"] != split:
                raise ValueError("Mismatched report for " + model)
            identity = (report["cohort"], report.get("tests"), report.get("listening"))
            # Some cohorts were first acquired after the first fit. Compare
            # only exports evaluated on them. Missing entries stay missing.
            if references.setdefault(tag, identity) != identity:
                raise ValueError("Cannot compare different " + tag + " slices")
            if split in ("test", "independent"):
                if not any(t.get("run") == model and t["action"] == "report" and t["success"]
                           and split in t["args"] and key in t["args"] and ("--game" in t["args"]) == (tag == "game-test")
                           for t in tasks):
                    raise ValueError("Missing benchmark receipt")
                target = PUBLIC / (key + ("" if tag == "test" else "-" + tag) + ".json")
                archive(target, report)
            for word in words:
                if tag == "stress":
                    mic = Counter(report["microphones"]["snr_6"][word])
                    hit, quiet = mic["hit"], mic["reject"]
                    negatives = quiet + mic["false"]
                    signals = sum(mic.values()) - negatives
                else:
                    n, c = report["tests"][word], report["counts"][word]
                    signals, hit = n[0]+n[3], c[0]+c[3]
                    negatives, quiet = sum(n)-signals, sum(c)-hit
                if not (signals and negatives and 0 <= hit <= signals and 0 <= quiet <= negatives):
                    raise ValueError("Invalid " + tag + " counts")
                scores[word][tag] = dict(signals=signals, negatives=negatives, correct=hit, quiet=quiet)
        models.append(dict(**point, scores=scores))
    return dict(selection=name, selected=choice["release"], models=models)


def main():
    parser = ArgumentParser(description=__doc__)
    parser.add_argument("--manifests", type=Path, required=True, help="Contains synth/ and variety/ metadata")
    parser.add_argument("--runs", type=Path, required=True)
    parser.add_argument("--choice", type=Path, required=True, help="Decision saved before any test replay")
    parser.add_argument("--comparison", type=Path, action="append",
                        help="Later development decision. Repeat in chronological order.")
    parser.add_argument("--log", type=Path, action="append", required=True, help="Work area. Repeat for distributed runs.")
    parser.add_argument("--pack", default="names", help="Identifier of the bootstrap specification and release")
    parser.add_argument("models", nargs="+")
    args = parser.parse_args()
    if not re.fullmatch(r"[a-z][a-z0-9-]{1,39}", args.pack):
        parser.error("Invalid pack identifier")
    spec = read(Path(__file__).with_name(args.pack + ".json"))
    words = list(spec)
    tasks = stages(args.log)
    units, kept, speakers = inventory(args.manifests, spec)
    calls = speech(args.log, kept)
    if set(units) != set(words) or any(not set(e["words"]) <= set(words) for e in tasks):
        raise ValueError("Wrong experiment")
    for r in calls:
        u = units[r["word"]]
        u["geminiCalls"] += 1
        u["inputTokens"] += r["inputTokens"] or 0
        u["audioTokens"] += r["audioTokens"] or 0
        u["missing"] += int(r["inputTokens"] is None or r["audioTokens"] is None)
        u["estimatedNanoUSD"] += r["nanoUsd"]
    # A fully local build has no cloud calls. Record measured zeroes,
    # distinct from unknown machine costs, even on its first checkpoint.
    for unit in units.values():
        for key in ("edgeClips", "geminiClips", "geminiCalls", "inputTokens",
                    "audioTokens", "missing", "estimatedNanoUSD"):
            unit.setdefault(key, 0)
    def snapshot(model):
        digest = sha256((args.runs / model / "candidate.ikww").read_bytes()).hexdigest()
        finished = max(ms(e["end"]) for e in tasks if e["action"] == "calibrate" and e["success"]
                       and e["words"] == words and e["run"] == model)
        # Costs accrued at export. Some test voices may arrive after a
        # checkpoint is frozen. The overall ledger also counts those calls.
        paid = {w: sum(c["nanoUsd"] for c in calls if c["word"] == w and ms(c["end"]) <= finished) for w in words}
        return dict(model=model, at=finished, sha256=digest, paid=paid)

    snapshots = [snapshot(model) for model in args.models]
    if snapshots != sorted(snapshots, key=lambda s: s["at"]):
        raise ValueError("Supply checkpoints in chronological order")
    release = snapshots[-1]["sha256"]
    choice = publish_choice(args.choice, args.runs, release, tasks)
    extra = {}
    if args.comparison or args.pack == "originals":
        extra["comparison"] = comparison(args.comparison or [], args.choice, args.runs, words, tasks, snapshot)
    fits = [dict(fit=t["run"], at=ms(t["end"]), wallMs=t["wallMs"], heads=len(t["words"]),
                 words=t["words"], success=t["success"], weights=t.get("weights"), pack=t.get("pack"),
                 settings=t.get("settings")) for t in tasks if t["action"] == "train"]
    ledger = ROOT / "web/bootstrap-usage.json"
    groups = read(ledger) if ledger.exists() else {}
    existing = groups.get(args.pack, {})
    if existing.get("release") == release and "comparison" in existing:
        before = existing["comparison"]
        after = extra.get("comparison", {})
        def links(record):
            return {m.get("selection", record.get("selection")) for m in record.get("models", [])}
        if not links(before) <= links(after):
            parser.error("Include all published decisions with --comparison, oldest first")
    groups[args.pack] = dict(release=release, banks=units, captures=snapshots, fits=fits, speakers=speakers, **extra)
    save(ledger, groups)
    save(PUBLIC / (release + "-log.json"), dict(release=release, selection=choice, captures=snapshots, events=tasks,
         speakers=speakers, units=units, speech=release+"-speech.json", volunteerSeconds=0, electricityUsd=None, **extra))
    save(PUBLIC / (release + "-speech.json"), calls)
    print(len(tasks), "stages,", len(calls), "requests,", sum(c["nanoUsd"] for c in calls), "nanoUSD", dict(speakers))


if __name__ == "__main__":
    main()
