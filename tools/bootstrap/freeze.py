"""Choose by development audio alone and record the exact bytes before final tests."""
from argparse import ArgumentParser
from datetime import datetime, timezone
from hashlib import sha256
import json
from pathlib import Path
from statistics import mean


def results(path, published=None):
    if published:
        key = published["sha256"]
        if len(key) != 64 or any(c not in "0123456789abcdef" for c in key):
            raise ValueError("Invalid candidate hash")
        name, pack, prefix = published["name"], key + ".ikww", key + "-"
    else:
        name, pack, prefix = path.name, "candidate.ikww", ""
    digest = sha256((path / pack).read_bytes()).hexdigest()
    base = json.loads((path / (prefix + "dev.json")).read_text())
    probe = json.loads((path / (prefix + "stress.json")).read_text())
    for row in [base, probe]:
        if row["name"] != name or row["split"] != "dev" or row["sha256"] != digest:
            raise ValueError("Missing or mismatched development report")
    standard, noisy = [], []
    for word, n in base["tests"].items():
        hits = base["counts"][word]
        standard.append(((hits[0] + hits[3]) / (n[0] + n[3]) +
                         (hits[1] + hits[2] + hits[4] + hits[5]) / (n[1] + n[2] + n[4] + n[5])) / 2)
        mic = probe["microphones"]["snr_6"][word]
        negatives = mic.get("false", 0) + mic.get("reject", 0)
        noisy.append((mic.get("hit", 0) / (sum(mic.values()) - negatives) + mic.get("reject", 0) / negatives) / 2)
    streams = base["streams"]
    count = sum(x["events"] for x in streams.values())
    hours = {k: v["hours"] for k, v in streams.items()}
    return dict(name=name, sha256=digest, cohort=base["cohort"], stressCohort=probe["cohort"],
                streams=hours, falseWakes=count, backgroundPerHour=count / sum(hours.values()),
                balanced=mean(standard), noisy=mean(noisy), objective=(3*mean(standard) + mean(noisy)) / 4)


def select(rows, limit=.25):
    for key in ("cohort", "stressCohort", "streams"):
        if any(r[key] != rows[0][key] for r in rows):
            raise ValueError(f"Different development inputs for {key}")
    eligible = [r for r in rows if r["backgroundPerHour"] <= limit]
    if not eligible:
        raise ValueError("No candidate met the background budget")
    return max(eligible, key=lambda r: (r["objective"], -r["backgroundPerHour"]))


if __name__ == "__main__":
    p = ArgumentParser(description=__doc__)
    source = p.add_mutually_exclusive_group(required=True)
    source.add_argument("--runs", type=Path)
    source.add_argument("--verify", type=Path, help="Recompute a public selection using its adjacent reports")
    p.add_argument("--out", type=Path)
    p.add_argument("models", nargs="*")
    args = p.parse_args()
    if args.verify:
        if args.out or args.models:
            p.error("--verify only takes a selection file")
        choice = json.loads(args.verify.read_text())
        rows = [results(args.verify.parent, entry) for entry in choice["models"]]
    else:
        if not args.models or len(set(args.models)) != len(args.models):
            p.error("Provide distinct candidate names")
        rows = [results(args.runs / name) for name in args.models]
    winner = select(rows)
    if args.verify and (rows != choice["models"] or winner["sha256"] != choice["release"]):
        p.error("Public reports do not reproduce this selection")
    for r in rows:
        print(r["name"], *(round(r[k], 5) for k in ("balanced", "noisy", "backgroundPerHour", "objective")))
    print("Selected", winner["name"], winner["sha256"])
    if args.out:
        with args.out.open("x") as fp:
            json.dump(dict(frozenAt=datetime.now(timezone.utc).isoformat(timespec="seconds"),
                           release=winner["sha256"], models=rows), fp, allow_nan=False, indent=2)
            fp.write("\n")
