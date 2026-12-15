"""Compare full-game detection events on the same synthetic development waveforms."""
from argparse import ArgumentParser
from collections import Counter
from hashlib import sha256
import json
from pathlib import Path
import re

from situations import CASES, CONDITIONS, OPINIONS, assess, prompts

HERE = Path(__file__).parent
GROUPS = {name: list(json.loads((HERE / f"{name}.json").read_text()))
          for name in ("originals", "names", "friends", "tuckle")}
WORDS = sorted(w for group in GROUPS.values() for w in group)
TURNS = [(word, key, call, c, i % 2)
         for word in WORDS
         for i, (key, _, call) in enumerate(prompts(word))
         for c in CONDITIONS]


def digest(value):
    if not isinstance(value, str) or not re.fullmatch("[a-f0-9]{64}", value):
        raise ValueError("Missing SHA-256")
    return value


def voice(rows):
    """Store only non-silent trials. Indices refer to TURNS, starting with zero."""
    events = {}
    for i, (row, turn) in enumerate(zip(rows, TURNS, strict=True)):
        word = turn[0]
        if tuple(row[k] for k in ("word", "key", "call", "condition", "index")) != turn:
            raise ValueError("Missing or reordered trial")
        hits = row["events"]
        if (any(name not in WORDS or type(t) is not int for t, name in hits) or
                hits != sorted(hits, key=lambda event: event[0])):
            raise ValueError("Unexpected detector event")
        if any(row.get(k) is not v for k, v in assess(word, 0, hits).items()):
            raise ValueError("The recorded verdict does not match the event times")
        if hits:
            events[str(i)] = hits
    return events


def compact(paths):
    audio, speakers, packs, generator = {}, {}, None, None
    for path in paths:
        data = json.loads(path.read_text())
        if data["prompts"] != {k: list(v) for k, v in [*CASES.items(), ("opinion", OPINIONS)]}:
            raise ValueError("Unexpected prompt bank")
        if not packs:
            packs = {k: digest(data["packs"][k]) for k in GROUPS}
        if packs != data["packs"]:
            raise ValueError("Different detectors between voices")
        for speaker, report in data["results"].items():
            if not re.fullmatch(r"piper/en_(US|GB)-[a-z0-9_]+/[0-9]+", speaker) or speaker in audio:
                raise ValueError("Unexpected or repeated development speaker")
            generator = generator or digest(report["generator"])
            if generator != report["generator"]:
                raise ValueError("Different waveform generators")
            audio[speaker] = digest(report["audio"])
            speakers[speaker] = voice(report["rows"])
    if not audio or len(set(audio.values())) != len(audio):
        raise ValueError("Missing or repeated speaker audio")
    cohort = sha256(json.dumps(audio, sort_keys=True).encode()).hexdigest()
    return dict(cohort=cohort, generator=generator, packs=packs, audio=audio, events=speakers)


def paired(left, right, *, words=WORDS, keys=CASES, conditions=CONDITIONS):
    """Count changed and unchanged outcomes per paired trial, including silent speakers."""
    if any(left[k] != right[k] for k in ("cohort", "generator", "audio")):
        raise ValueError("Replay exactly the same audio with both models")
    result = Counter()
    for i, (word, key, call, condition, tail) in enumerate(TURNS):
        if word not in words or key not in keys or condition not in conditions:
            continue
        for speaker in left["audio"]:
            pair = [assess(word, 0, model["events"][speaker].get(str(i), [])) for model in (left, right)]
            if call is None:
                # Do not turn the two preference questions into a test label.
                category, counted = ("case" if tail == 0 else "slide"), "fired"
            else:
                category, counted = ("calls", "timely") if call else ("mentions", "any")
            result[category] += 1
            for side, report in zip(("first", "second"), pair):
                result[side, category] += int(report[counted])
                result[side, category, "timely"] += int(report["timely"])
                result[side, category, "target"] += int(report["fired"])
                result[side, category, "other"] += int(report["other"])
            if pair[0][counted] != pair[1][counted]:
                result["gain" if pair[1][counted] else "loss", category] += 1
    return result


def show(label, row):
    def values(key):
        return [row[key], row["first", key], row["second", key],
                row["gain", key], row["loss", key]]

    prompt_times = [row[side, key, "timely"] for key in ("case", "slide") for side in ("first", "second")]
    print(label, *values("calls"), *values("mentions"), *values("case")[:3], *values("slide")[:3],
          *prompt_times, sep="\t")


def main():
    p = ArgumentParser(description=__doc__)
    p.add_argument("--save", type=Path, help="Write a compact event file from raw replay files")
    p.add_argument("--word", nargs="+", choices=WORDS)
    p.add_argument("--condition", nargs="+", choices=CONDITIONS)
    p.add_argument("files", nargs="+", type=Path)
    args = p.parse_args()
    if args.save:
        data = compact(args.files)
        with args.save.open("x") as out:
            json.dump(data, out, separators=(",", ":"))
            out.write("\n")
        return
    if len(args.files) != 2:
        p.error("Compare two compact event files or use --save")
    left, right = [json.loads(f.read_text()) for f in args.files]
    words, conditions = args.word or WORDS, args.condition or CONDITIONS
    print("Group\tCalls\tTimely A\tTimely B\tGained\tLost\tMentions\tWoke A\tWoke B\tNew\tAvoided"
          "\tCase\tA\tB\tSlide\tA\tB\tCase timely A\tCase timely B\tSlide timely A\tSlide timely B")
    keys = [*CASES, "opinion"]
    show("All", paired(left, right, words=words, keys=keys, conditions=conditions))
    for condition in conditions:
        show(condition, paired(left, right, words=words, keys=keys, conditions=[condition]))
    for key in CASES:
        show(key, paired(left, right, words=words, keys=[key], conditions=conditions))
    for word in words:
        show(word, paired(left, right, words=[word], keys=keys, conditions=conditions))


if __name__ == "__main__":
    main()
