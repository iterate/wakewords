"""Matched two-sentence supplements from an existing training voice bank."""
from argparse import ArgumentParser
from collections import Counter, defaultdict
from hashlib import sha256
import json
from pathlib import Path
import random


def pool(rows):
    by_voice = defaultdict(lambda: defaultdict(list))
    for r in rows:
        if r["split"] != "train":
            raise ValueError("Only training audio can enter an exchange")
        if r["kind"] in ("cmd", "solo"):
            if not 0 <= r["start"] < r["end"] <= r["length"]:
                raise ValueError("Missing wake word boundary")
        elif r["kind"] not in ("near", "mid") or r["end"] != -1:
            raise ValueError("Invalid contrast")
        by_voice[r["word"], r["speaker"]][r["kind"]].append(r)
    groups = defaultdict(list)
    for (word, _), kinds in by_voice.items():
        calls, quiet = kinds["solo"] + kinds["cmd"], kinds["near"] + kinds["mid"]
        if calls and quiet and len({r["text"] for r in quiet}) > 1:
            groups[word].append((calls, quiet))
    return groups


def exchange(group, rng):
    calls, quiet = rng.choice(group)
    other = rng.choice(quiet)
    lead = rng.choice([r for r in quiet if r["text"] != other["text"]])
    return lead, rng.choice(calls), other


def main(argv):
    import numpy as np
    from corpus import HOP, RATE, RUNS, WORDS, records
    from frontend import FEATURES, features
    from mix import FRAMES, SIZE, Mixer, as_float, check_space, paste, rms, stretch

    parser = ArgumentParser(description=__doc__)
    parser.add_argument("name")
    parser.add_argument("--pairs", type=int, default=12288)
    parser.add_argument("--seed", type=int, default=121504)
    args = parser.parse_args(argv)
    if args.pairs < 1 or not args.name.isalnum():
        parser.error("Expected a positive pair count and an alphanumeric run name")
    rng, gen = random.Random(args.seed), np.random.default_rng(args.seed)
    audio = Mixer("train", music=True, conversations=True)
    groups = pool(records("synth", "train"))
    if set(groups) != set(WORDS):
        raise ValueError("Need calls and distinct distractors from the same training voice for each word")
    count = 2 * args.pairs
    check_space(count * (FRAMES * FEATURES + 4) + 1048576)
    folder = RUNS / args.name
    folder.mkdir()
    x = np.lib.format.open_memmap(folder / "x2.npy", "w+", np.int8, (count, FRAMES, FEATURES))
    y = np.full((count, 2), -1, np.int16)
    stats, fingerprint = Counter(), sha256()
    for i in range(args.pairs):
        word = WORDS[i % len(WORDS)]
        # The same voice, preceding phrase, gap and target position occur
        # with both labels. Keep the entire contrast and the aligned call.
        for _ in range(100):
            lead, call, other = exchange(groups[word], rng)
            speed = rng.randint(72, 90) / 80
            gap = rng.randint(180, 980) * (RATE // 1000)
            end = round((call["end"] - call["start"]) / speed)
            room = SIZE - max(end, round((other["stop"] - other["start"]) / speed)) - 2400
            if gap + 4800 <= room:
                break
        else:
            raise ValueError("No exchange fits this training window")
        onset = rng.randint(gap + 4800, min(room, gap + 17600))
        previous = as_float(audio.read(lead)[:lead["stop"]])
        previous = stretch(previous, speed)[-(onset-gap):]
        gain = rng.uniform(.60, 1.4) / rms(previous)
        for j, row in enumerate((call, other)):
            past = max(0, row["start"] - 640)
            spoken = stretch(as_float(audio.read(row)[past:]), speed)
            scene = np.zeros(SIZE, dtype="f")
            paste(scene, onset - gap - len(previous), previous * (gain * rms(spoken)))
            paste(scene, onset - round((row["start"]-past) / speed), spoken)
            pcm = audio.acoustic(scene, rng, gen)
            index = 2*i + j
            x[index] = features(pcm, 2)
            if j == 0:
                y[index] = WORDS.index(word), (onset + end) // HOP
            stats[row["kind"]] += 1
            fingerprint.update(sha256(pcm).digest())
        if (i+1) % 2048 == 0:
            check_space(0)
            print(i+1, "pairs", flush=True)
    x.flush()
    np.save(folder / "y.npy", y)
    settings = dict(count=count, seed=args.seed, words=WORDS, frontends=[2], paired=False,
                    music=True, conversations=True, focus=[], synth=audio.shards,
                    exchanges=args.pairs, labels=stats, pcmSHA256=fingerprint.hexdigest(),
                    mixerSHA256=sha256(Path(__file__).read_bytes()).hexdigest())
    (folder / "samples.json").write_text(json.dumps(settings, indent=2) + "\n")
    print(settings["pcmSHA256"], dict(stats))
