"""Add speaker-matched pronunciations to one detector without regenerating the base set."""
from collections import Counter
import hashlib
import json
import os
from pathlib import Path
import random

from corpus import BASE, DATA, Writer, seed_for, split_for
from prompts import COMMAND, CONTEXT
from synthesize import VOICES, load, render


def generate(spec, part, parts, limit):
    # This overlay is independent of the base shards. Record its content
    # identity separately so an interrupted pass cannot mix versions.
    variants = json.loads(spec.read_text())
    if not variants or set(variants) - set(BASE):
        raise ValueError("Specify variants for words in this recipe")
    fingerprint = hashlib.sha256(spec.read_bytes() + Path(__file__).read_bytes()).hexdigest()
    lock = DATA.parent / "variants.sha256"
    tmp = lock.with_suffix(f".{os.getpid()}")
    tmp.write_text(fingerprint + "\n")
    try:
        os.link(tmp, lock)
    except FileExistsError:
        if lock.read_text().strip() != fingerprint:
            raise ValueError("Variant recipe changed. Use a fresh data directory.")
    finally:
        tmp.unlink()
    print("Variant overlay", fingerprint, flush=True)
    jobs = 0
    for word, forms in variants.items():
        if len(forms) < 2 or not all(isinstance(v, list) and v and all(v) for v in forms.values()):
            raise ValueError("Expected a list of phones for at least two pronunciations")
        title = BASE[word]["text"]
        for name in [VOICES[1], VOICES[0], *VOICES[2:]]:
            voice = load(name)
            n = voice.config.num_speakers
            for first in range(0, n, 16):
                jobs += 1
                if (jobs - 1) % parts != part:
                    continue
                writer = Writer(f"synth/variants-{word}-{name}-{first:04d}")
                if writer.done.exists():
                    continue
                counts = Counter()
                with writer as out:
                    for sid in range(first, min(n, first+16)):
                        speaker = f"piper/{name}/{sid}"
                        split = "test" if name == "en_GB-cori" else split_for(speaker)
                        key = f"{speaker}/{word}/variants"
                        phrasing = random.Random(seed_for(key))
                        examples = [
                            ("solo", title + phrasing.choice(".?!")),
                            ("cmd", title + phrasing.choice([" ", ", "]) + phrasing.choice(COMMAND[split])),
                            ("mid", phrasing.choice(CONTEXT[split]).format(title)),
                        ]
                        for kind, text in examples:
                            pair = []
                            for label, pronunciations in forms.items():
                                rng = random.Random(seed_for(key + "/" + kind))
                                BASE[word]["phones"] = pronunciations
                                result = render(voice, sid, rng, word, kind, True, text=text)
                                if result is None:
                                    break
                                x, meta = result
                                if kind != "mid" and meta["phones"] not in pronunciations:
                                    raise ValueError("Pronunciation was not applied")
                                pair.append((label, x, meta))
                            if len(pair) != len(forms):
                                counts["invalidPairs"] += 1
                                continue
                            for label, x, meta in pair:
                                out.add(x, split=split, speaker=speaker, engine="piper", accent=name.split("-")[0],
                                        pronunciation=label, **meta)
                                counts[split] += 1
                print(writer.path.name, dict(counts), flush=True)
                if limit is not None:
                    limit -= 1
                    if limit <= 0:
                        return
