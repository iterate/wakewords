"""Paired direct calls and ordinary mentions spoken after a short greeting."""
from argparse import ArgumentParser
from collections import Counter
from hashlib import sha256
import json
from pathlib import Path
import random

from exchanges import pool

# Oi is a detector in its own right. Keep two rarer starters out of the
# synthetic bank so the game can also collect genuinely unfamiliar calls.
STARTS = ("Hey", "Yo", "OK", "Okay", "Hi", "Hello", "Um", "Uh", "Oh", "Well",
          "So", "Right", "Listen", "Excuse me", "Alright", "Hey there", "Erm", "Hiya")


def schedule(rows, words, repeats, rng, split_for):
    # Every rendered pair uses one speaker and one starter. Only draw from
    # existing training rows so the same held-out probes remain untouched.
    groups = pool(r for r in rows if r["engine"] == "piper")
    jobs = []
    for word in words:
        voices = groups.get(word, [])
        if not voices:
            raise ValueError(f"No paired Piper rows for {word}")
        for calls, quiet in voices:
            speaker = calls[0]["speaker"]
            if split_for(speaker) != "train" or speaker.startswith("piper/en_GB-cori/"):
                raise ValueError(f"Held-out voice {speaker}")
        for starter in STARTS:
            for i in range(repeats):
                if i % len(voices) == 0:
                    rng.shuffle(voices)
                calls, quiet = voices[i % len(voices)]
                prefix = starter + (", " if i % 2 else " ")
                jobs.append((calls[0]["speaker"], word, prefix, calls, quiet))
    return sorted(jobs, key=lambda job: job[0])


def aligned(voice, text, name):
    # The lab falls back to aligning the *first* word on a phone mismatch.
    # Never assign that label to a greeting. Require an exact keyword span.
    src = "".join(voice.phonemize(text)[0])
    phones = "".join(voice.phonemize(name + ".")[0]).rstrip(".!?")
    at = src.find(phones)
    end = at + len(phones)
    return bool(phones and at > 0 and src[at-1] in ", " and
                (end == len(src) or src[end] in ",.!? "))


def main(argv):
    import numpy as np
    from corpus import BASE, HOP, RATE, RUNS, WORDS, records, split_for
    from frontend import FEATURES, features
    from mix import FRAMES, SIZE, Mixer, as_float, check_space, paste, stretch
    from synthesize import load, render

    parser = ArgumentParser(description=__doc__)
    parser.add_argument("name")
    parser.add_argument("--repeats", type=int, default=64, help="Pairs per starter per name")
    parser.add_argument("--copies", type=int, default=8, help="Room and noise mixes per reading")
    parser.add_argument("--seed", type=int, default=121505)
    args = parser.parse_args(argv)
    if min(args.repeats, args.copies) < 1 or not args.name.isalnum():
        parser.error("Use positive counts and an alphanumeric run name")
    rng, gen = random.Random(args.seed), np.random.default_rng(args.seed)
    audio = Mixer("train", music=True, conversations=True)
    jobs = schedule(records("synth", "train"), WORDS, args.repeats, rng, split_for)
    count = 2 * len(jobs) * args.copies
    check_space(count * (FRAMES * FEATURES + 4) + 1048576)
    folder = RUNS / args.name
    folder.mkdir()
    x = np.lib.format.open_memmap(folder / "x2.npy", "w+", np.int8, (count, FRAMES, FEATURES))
    y = np.full((count, 2), -1, np.int16)
    stats, fingerprint, loaded = Counter(), sha256(), None
    for i, (speaker, word, prefix, calls, quiet) in enumerate(jobs):
        _, name, sid = speaker.split("/")
        if loaded != name:
            voice, loaded = load(name), name
        for j, rows in enumerate((calls, quiet)):
            for _ in range(32):
                row = rng.choice(rows)
                kind, body = row["kind"], row["text"]
                text = prefix + (body if not j or body.startswith("I ") else body[0].lower()+body[1:])
                if not j and not aligned(voice, text, BASE[word]["text"]):
                    continue
                # Render a single fluent phrase. No splice or artificial
                # silence between the greeting and the rest of the sentence.
                item = render(voice, int(sid), rng, word, kind, rng.choice((True, False)), text=text)
                if item is None:
                    continue
                pcm, meta = item
                start = max(0, meta["start"] - 640)
                last = meta["stop"] if j else meta["end"]
                if 0 < last - start <= (SIZE - 4800) * .9:
                    break
            else:
                raise ValueError(f"No reliable alignment for {prefix}{word} with {speaker}")
            stats[kind] += 1
            for k in range(args.copies):
                speed = rng.randint(72, 90) / 80
                at = rng.randint(1600, min(RATE, SIZE - round((last-start) / speed) - 3200))
                scene = np.zeros(SIZE, dtype="f")
                paste(scene, at, stretch(as_float(pcm[start:]), speed))
                wet = audio.acoustic(scene, rng, gen)
                index = 2 * (i * args.copies + k) + j
                x[index] = features(wet, 2)
                if not j:
                    y[index] = WORDS.index(word), (at + round((last-start) / speed)) // HOP
                fingerprint.update(sha256(wet).digest())
        if (i+1) % 128 == 0:
            check_space(0)
            print(i+1, "pairs", flush=True)
    x.flush()
    np.save(folder / "y.npy", y)
    settings = dict(count=count, seed=args.seed, words=WORDS, frontends=[2], paired=False,
                    music=True, conversations=True, focus=[], synth=audio.shards,
                    starters=STARTS, repeats=args.repeats, copies=args.copies, pairs=len(jobs),
                    speakers=len({job[0] for job in jobs}), labels=stats,
                    pcmSHA256=fingerprint.hexdigest(), mixerSHA256=sha256(Path(__file__).read_bytes()).hexdigest())
    (folder / "samples.json").write_text(json.dumps(settings, indent=2) + "\n")
    print(settings["pcmSHA256"], settings["speakers"], dict(stats))
