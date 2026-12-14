"""Isolated, resumable bare-word experiments using the public Kit lab."""
import argparse
from datetime import datetime, timezone
import runpy
import hashlib
import json
import os
from pathlib import Path
import re
import sys
import time

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]


def prepare(spec):
    lab = Path(os.environ["WAKE_LAB"]).resolve()
    work = Path(os.environ["WAKE_WORK"]).resolve()
    if not (lab / "corpus.py").is_file() or work == lab or work.is_relative_to(lab / "data"):
        raise ValueError("Set WAKE_LAB to the lab checkout and WAKE_WORK to a separate directory")
    sys.path.insert(0, str(lab))
    import corpus as c
    import tables

    tables.RUNTIME = ROOT / "runtime"
    words = json.loads(spec.read_text())
    if not 1 <= len(words) <= 16:
        raise ValueError("Expected one to sixteen names")
    for name, item in words.items():
        if not re.fullmatch("[a-z]{2,23}", name):
            raise ValueError(f"Expected a lowercase single name, got {name!r}")
        clean = lambda text: re.sub("[^a-z]", "", text.lower())
        if not item["phones"] or not item["near"] or len(item["probe"]) < 2:
            raise ValueError(f"Incomplete pronunciations or contrasts for {name}")
        if set(map(clean, item["near"])) & set(map(clean, item["probe"])):
            raise ValueError(f"Repeated probe for {name}")
        item.update(text=name.title(), route="/agents/" + name)
    work.mkdir(parents=True, exist_ok=True)
    # Ordered JSON determines class indices. Never mix incompatible shards.
    identity = hashlib.sha256(json.dumps(words, ensure_ascii=False).encode()
                              + (HERE / "prompts.py").read_bytes()).hexdigest()
    lock = work / "recipe.sha256"
    temp = work / f".recipe-{os.getpid()}"
    temp.write_text(identity + "\n")
    try:
        os.link(temp, lock)
    except FileExistsError:
        if lock.read_text().strip() != identity:
            raise ValueError("Recipe changed. Use a new WAKE_WORK directory.")
    finally:
        temp.unlink()
    # Concurrent partitions may start at the same instant.
    temp = work / f".spec-{os.getpid()}"
    temp.write_text(spec.read_text())
    temp.replace(work / "spec.json")
    # A near miss for one word can be a blind probe for another. Filter
    # across the whole pack before any consumer can see a training row.
    held_out = {phrase.casefold() for word in words.values() for phrase in word["probe"]}
    overlap = {phrase.casefold() for word in words.values() for phrase in word["near"]} & held_out
    raw_records = c.records
    def records(folder, split=None):
        for row in raw_records(folder, split):
            if folder == "synth" and row["split"] == "train" and row["kind"] == "near":
                phrase = row["text"].casefold().split(", ")[0].rstrip(".!?").removesuffix(" please")
                if phrase in overlap:
                    continue
            yield row
    c.records = records
    c.BASE.clear()
    c.BASE.update(words)
    c.WORDS[:] = list(words)
    c.DATA = work / "data"
    c.RUNS = work / "runs"
    c.DATA.mkdir(exist_ok=True)
    c.RUNS.mkdir(exist_ok=True)
    for directory in ("acoustics", "speech", "music"):
        src = lab / "data" / "astra" / directory
        link = c.DATA / directory
        if src.is_dir() and not link.is_symlink():
            try:
                link.symlink_to(src, target_is_directory=True)
            except FileExistsError:
                if not link.is_symlink():
                    raise
        if link.is_symlink() and link.resolve() != src.resolve():
            raise ValueError(f"Unexpected data link {link}")
    return c


def stage(args, log):
    c = prepare(args.spec)
    if args.action in {"synth", "audit", "variants"}:
        import prompts
        if args.action == "audit":
            prompts.audit()
        else:
            p = argparse.ArgumentParser(description="Generate speaker-disjoint synthetic examples")
            p.add_argument("--reuse", type=Path, help="Previous trusted work directory with unchanged words")
            p.add_argument("--forms", type=Path, default=HERE / "pronunciations.json")
            p.add_argument("--parts", type=int, default=1)
            p.add_argument("--part", type=int, default=0)
            p.add_argument("--limit", type=int, help="Smoke test with up to N shards in this partition")
            opts = p.parse_args(args.rest)
            if not 0 <= opts.part < opts.parts:
                p.error("Expected 0 <= part < parts")
            if args.action == "variants":
                import variants
                variants.generate(opts.forms, opts.part, opts.parts, opts.limit)
            else:
                prompts.generate(opts.part, opts.parts, opts.limit, opts.reuse)
        return
    if args.action in {"join", "extend"}:
        import reuse
        (reuse.join if args.action == "join" else reuse.extend)(args.rest)
        return
    if args.action == "gemini":
        import gemini
        gemini.generate(args.rest, log)
        return
    if args.action in {"edge", "independent"}:
        import diversity
        (diversity.edge if args.action == "edge" else diversity.independent)()
        return
    if args.action == "report":
        import benchmark
        benchmark.main(args.rest)
        return
    # Use the pinned lab's command parsers and implementations unchanged.
    script = c.ROOT / (args.action + ".py")
    sys.argv = [str(script), *args.rest]
    runpy.run_path(str(script), run_name="__main__")


def main():
    p = argparse.ArgumentParser(description=__doc__, allow_abbrev=False)
    p.add_argument("action", choices=["synth", "variants", "audit", "edge", "gemini", "independent", "join", "extend", "mix", "train", "mine", "calibrate", "report"])
    p.add_argument("--spec", type=Path, default=HERE / "names.json")
    args, args.rest = p.parse_known_args()
    started = time.monotonic()
    def utc():
        return datetime.now(timezone.utc).isoformat(timespec="seconds")
    log = dict(start=utc(), action=args.action, args=args.rest, volunteerSeconds=0, apiCostUsd=0,
               electricityUsd=None, success=False)
    try:
        stage(args, log)
        log["success"] = True
    finally:
        elapsed = round(time.monotonic() - started, 2)
        log.update(end=utc(), seconds=elapsed)
        work = Path(os.environ["WAKE_WORK"])
        if (work / "recipe.sha256").is_file():
            log["recipe"] = (work / "recipe.sha256").read_text().strip()
            if (work / "variants.sha256").is_file():
                log["variants"] = (work / "variants.sha256").read_text().strip()
            with (work / "stages.jsonl").open("a") as out:
                out.write(json.dumps(log) + "\n")
        print(f"{args.action} took {elapsed}s")


if __name__ == "__main__":
    main()
