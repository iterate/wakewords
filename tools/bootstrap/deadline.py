"""Recount and compare the events from conversations.py --boundary --room."""
from argparse import ArgumentParser
from hashlib import sha256
import json
from pathlib import Path
from statistics import median

from paired import digest

CALL = "Let's get Iterate on the case."
SLIDE = "Let's get Iterate on the slide."
MATCH = "Matched slide"


def timely(end, events):
    return end is not None and len(events) == 1 and -2240 <= events[0] - end <= 2400


def read(files):
    """Store cues once. Retain absolute 16 kHz event positions including early and late wakes."""
    pack, cuts, texts, clips, events = None, [], [], {}, {}
    for path in files:
        data = json.loads(Path(path).read_text())
        pack = pack or digest(data["pack"])
        if pack != data["pack"]:
            raise ValueError("Mixed detector files")
        rows = data["observations"]
        texts = texts or [r["text"] for r in rows[:13]]
        if len(set(texts)) != 13 or texts[4:6] != [CALL, SLIDE] or texts[-1] != MATCH:
            raise ValueError("Unexpected prompts")
        cuts = cuts or [r["threshold"] for r in rows[:52:13]]
        if len(cuts) != 4 or cuts[1:] != [.3, .1, .02]:
            raise ValueError("Unexpected operating points")
        for i, row in enumerate(rows):
            j, k = i % 13, i // 13 % 4
            key = row["speaker"], row["condition"], j
            cue = [digest(row["digest"]), row["end"], row["noun"], row["elapsed"]]
            times = row["frames"]
            if (row["text"] != texts[j] or row["threshold"] != cuts[k] or
                    cue != clips.setdefault(key, cue) or (*key, k) in events or
                    any(type(t) is not int or t <= 0 or t % 320 for t in times) or
                    times != sorted(set(times)) or row["timely"] is not timely(cue[1], times)):
                raise ValueError(f"Inconsistent observation at {key}")
            events[(*key, k)] = times
    voices = sorted({key[0] for key in clips})
    order = [(s, c, j) for s in voices for c in ("quiet", "room") for j in range(13)]
    if not voices or set(order) != set(clips) or len(events) != len(order) * 4:
        raise ValueError("Missing readings")
    # Fingerprinting the ordered PCM hashes also detects a changed voice or sentence.
    audio = sha256("".join(clips[key][0] for key in order).encode()).hexdigest()
    inputs = dict(voices=voices, prompts=texts, audio=audio,
                  cues=[clips[key][1:3] for key in order], elapsed=[clips[key][3] for key in order])
    trials = [{str(i): times for i, key in enumerate(order) if (times := events[(*key, k)])}
              for k in range(4)]
    return inputs, dict(pack=pack, thresholds=cuts, events=trials)


def summarize(cues, events):
    rows = [events.get(str(i), []) for i in range(len(cues))]
    for i in range(4, len(cues), 13):
        end, gap = cues[i]
        if cues[i+8] != cues[i] or gap <= 150:
            raise ValueError("Expected the same name and a later splice")
        shared = [[t for t in times if t <= end + gap * 16] for times in (rows[i], rows[i+8])]
        if shared[0] != shared[1]:
            raise ValueError("Detector used future audio")
    good = [timely(end, times) for (end, _), times in zip(cues, rows, strict=True)]
    calls = [sum(good[i::13]) for i in (0, 1, 2, 3, 4, 12)]
    false = [sum(bool(times) for times in rows[i::13]) for i in range(5, 12)]
    return [*calls, false[0], false[1], sum(false[2:]), sum(false)]


def main():
    parser = ArgumentParser(description=__doc__)
    parser.add_argument("report", type=Path)
    parser.add_argument("--add", action="append", nargs=3, metavar=("LABEL", "FIRST", "SECOND"))
    parser.add_argument("--sweep", action="store_true")
    args = parser.parse_args()
    if args.add:
        report = dict(models={})
        for label, *files in args.add:
            inputs, model = read(files)
            if inputs != report.setdefault("inputs", inputs) or label in report["models"]:
                raise ValueError("Changed audio, timing or duplicate label")
            report["models"][label] = model
    else:
        report = json.loads(args.report.read_text())
    cues = report["inputs"]["cues"]
    n = len(cues) // 13
    spans = report["inputs"]["elapsed"][4::13]
    print(f"{n} takes per line. Start through name in ms (min, median, max)", min(spans), median(spans), max(spans))
    gaps = [t for _, t in cues[4::13]]
    print("After name until splice in ms (min, median, max)", min(gaps), median(gaps), max(gaps))
    print("Model\tCut\tBare\tYo\tHey\tOK\tCase\tMatched\tSlide\tSpell\tOther\tAll controls")
    for label, model in report["models"].items():
        for i, (cut, events) in enumerate(zip(model["thresholds"], model["events"], strict=True)):
            result = summarize(cues, events)
            if i == 0 or args.sweep:
                print(label, cut, *result, sep="\t")
    if args.add:
        with args.report.open("x") as out:
            json.dump(report, out, separators=(",", ":"))
            out.write("\n")


if __name__ == "__main__":
    main()
