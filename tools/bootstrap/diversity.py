"""Optional additional synthetic voices. Only the public prompts leave the machine."""
from collections import Counter

from corpus import BASE
from prompts import COMMAND, CONTEXT

SAY = {"bimpse": "Bimps", "nooles": "Noolz"}


def templates(split):
    counts = Counter()

    def line(rng, word, kind):
        spec = BASE[word]
        n = counts[word, kind]
        counts[word, kind] += 1
        title = spec["text"]
        name = SAY.get(word, title) if n % 2 else title
        if kind == "solo":
            return name + rng.choice(".!?")
        if kind == "cmd":
            return name + (", " if n else " ") + rng.choice(COMMAND[split])
        if kind == "mid":
            return rng.choice(CONTEXT[split]).format(name)
        if kind == "near":
            near = spec["near"] if split == "train" else spec["probe"][int(split == "test")::2]
            return rng.choice(near) + rng.choice(".!?")
        raise ValueError(kind)

    return line


def edge():
    import voices
    for voice, split, jobs in voices.prompts("edge"):
        # Reuse the lab's timing, provider-specific cache and fixed voice assignments.
        voices.example = templates(split)
        voices.collect(("edge", voice, split, jobs))


def independent():
    import variety
    # This entire family is a separate diagnostic. No Kokoro audio is used to
    # update weights, tune thresholds, choose between runs or compute headline scores.
    variety.example = templates("test")
    variety.generate()
