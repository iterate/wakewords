"""Prompt separation, speaker assignment and timed Piper examples."""
from collections import Counter, defaultdict
import random
import json
import numpy as np

from corpus import BASE, COMMANDS, WORDS, Writer, records, seed_for, split_for
from synthesize import VOICES, load, render

COMMAND = {"train": COMMANDS,
           "dev": ["start the music.", "where is my bag?", "take a picture.", "find the bus."],
           "test": ["switch on the fan.", "how cold is it?", "show my photos.", "what's next?"]}
CONTEXT = {
    "train": ["I called {}.", "Can {} help me?", "Is {} there?", "I met {} today.", "Say {} again.",
              "My dog is called {}.", "I told {} to wait.", "They both said {}.", "There's {}!"],
    "dev": ["She named it {}.", "We saw {} last night.", "Have you heard of {}?"],
    "test": ["Please ask {} to come.", "What does {} mean?", "He said {} twice."],
}


def utterances(word, split, rng):
    spec = BASE[word]
    name = spec["text"]
    near = spec["near"] if split == "train" else spec["probe"][int(split == "test")::2]
    for variant in (False, True):
        yield "solo", variant, name + rng.choice(".!?")
        sep = ", " if variant else " "
        yield "cmd", variant, name + sep + rng.choice(COMMAND[split])
        yield "mid", variant, rng.choice(CONTEXT[split]).format(name)
    for text in rng.sample(near, min(2, len(near))):
        yield "near", False, text + rng.choice([".", ".", "?", "!", " please.", ", " + rng.choice(COMMAND[split])])


def reusable(folder, shard):
    rows = defaultdict(list)
    if not folder:
        return rows
    source = folder / "data" / "synth" / shard
    if not source.with_suffix(".jsonl").is_file():
        return rows
    spec = json.loads((folder / "spec.json").read_text())
    valid = {w for w, v in spec.items() if w in BASE and dict(v, text=w.title(), route="/agents/"+w) == BASE[w]}
    audio = np.memmap(source.with_suffix(".pcm"), mode="r", dtype="<i2")
    for line in source.with_suffix(".jsonl").read_text().splitlines():
        r = json.loads(line)
        if r["word"] in valid:
            start, length = r.pop("offset"), r.pop("length")
            clip = audio[start:start+length]
            if len(clip) != length:
                raise ValueError("Truncated reusable shard")
            rows[r["speaker"], r["word"]].append((clip, r))
    return rows


def generate(part, parts, limit, reuse=None):
    # Put US and UK voices in the first few shards so a small smoke test works.
    jobs = 0
    for name in [VOICES[1], VOICES[0], *VOICES[2:]]:
        voice = load(name)
        n = voice.config.num_speakers
        for first in range(0, n, 16):
            jobs += 1
            if (jobs - 1) % parts != part:
                continue
            writer = Writer(f"synth/{name}-{first:04d}")
            if writer.done.exists():
                continue
            counts = Counter()
            saved = reusable(reuse, writer.path.name)
            with writer as out:
                for sid in range(first, min(first + 16, n)):
                    speaker = f"piper/{name}/{sid}"
                    split = "test" if name == "en_GB-cori" else split_for(speaker)
                    for word in WORDS:
                        if (speaker, word) in saved:
                            for x, meta in saved[speaker, word]:
                                if meta["split"] != split or meta["engine"] != "piper":
                                    raise ValueError("Reusable data has a different voice split")
                                out.add(x, **meta)
                                counts["reused"] += 1
                            continue
                        rng = random.Random(seed_for(speaker + "/" + word))
                        for kind, variant, text in utterances(word, split, rng):
                            result = render(voice, sid, rng, word, kind, variant, text=text)
                            if result is None:
                                counts["invalid"] += 1
                                continue
                            x, meta = result
                            out.add(x, split=split, speaker=speaker, engine="piper",
                                    accent=name.split("-")[0], **meta)
                            counts[split] += 1
            print(writer.path.name, dict(counts), flush=True)
            if limit is not None:
                limit -= 1
                if limit <= 0:
                    return


def audit():
    import trials
    trials.validate()
    speakers = defaultdict(set)
    counts = Counter()
    labels = {}
    for row in records("synth"):
        word, split, kind = row["word"], row["split"], row["kind"]
        if word not in WORDS or kind not in ("cmd", "solo", "mid", "near"):
            raise ValueError("Unknown class")
        if not ((0 <= row["start"] < row["end"] <= row["length"]) if kind in ("solo", "cmd")
                else row["end"] == -1):
            raise ValueError(f"Invalid label for {word}")
        if kind != "solo" and labels.setdefault(row["text"], split) != split:
            raise ValueError("Repeated sentence across splits")
        if row["speaker"].startswith("piper/en_GB-cori/"):
            continue
        speakers[split].add(row["speaker"])
        counts[split, word, kind] += 1
    for split in ("train", "dev", "test"):
        print(split, len(speakers[split]), "voices, excluding the browser fixture voice")
        for name in WORDS:
            print(name, *(f"{k}={counts[split, name, k]}" for k in ("solo", "cmd", "near", "mid")))
