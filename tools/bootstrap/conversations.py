"""Paired game replay on development voices. No contributed audio or fitting."""
from argparse import ArgumentParser
from collections import Counter, defaultdict
from hashlib import sha256
import json
import os
from pathlib import Path
import random
import subprocess
import sys

import numpy as np

parser = ArgumentParser(description=__doc__)
source = parser.add_mutually_exclusive_group()
for name in ["levels", "pauses", "background", "continuous", "negatives", "boundary"]:
    source.add_argument("--" + name, dest="mode", action="store_const", const="--" + name)
source.add_argument("--greetings", choices=["iterate", "all"], help="Direct calls and mentions after optional lead-ins")
source.add_argument("--situations", choices=["build","replay"], help="Freeze or replay the degraded address pairs")
parser.add_argument("--voice-index", type=int, choices=range(8), help="Run one development voice")
parser.add_argument("--substitute", action="append", default=[], metavar="GROUP=FILE",
                    help="Replay with a different bundle for originals, names, friends or tuckle")
parser.add_argument("--other-voices", action="store_true", help="Replay eight different development voices")
parser.add_argument("--room", action="store_true", help="Add the same development room and noise to all four gaps")
parser.add_argument("--strict", action="store_true", help="Compare higher thresholds immediately after each reset")
parser.add_argument("--no-onset", action="store_true", help="Replay with only the pause penalty removed")
args = parser.parse_args()
mode = args.mode
if (args.room or args.other_voices) and mode in ("--background", "--continuous"):
    parser.error("--room and --other-voices are only for paired examples")
if args.voice_index is not None and not args.situations:
    parser.error("--voice-index requires --situations")
if args.situations and args.room:
    parser.error("--situations already includes all acoustic conditions")
if args.strict and mode not in ("--pauses", "--background"):
    parser.error("--strict requires --pauses or --background")
if args.no_onset and args.situations != "replay" and mode not in ("--continuous", "--boundary"):
    parser.error("Use --no-onset with --situations replay, --continuous or --boundary")
here = Path(__file__).resolve().parent
root = here.parents[1]
work = Path(os.environ["WAKE_WORK"]).resolve() / "conversation"
sys.path.insert(0, os.environ["WAKE_LAB"])
import corpus
import tables

tables.RUNTIME = root / "runtime"
corpus.RUNS = work
work.mkdir(exist_ok=True, parents=True)
from corpus import BASE, HOP, RATE, seed_for, split_for
from synthesize import load, render
from play import Game

# Reuse the browser selection and its real paired prompts. Exclude suggested
# lines, which change with the next agent run.
subprocess.run(["node", "tools/bootstrap/companion.mjs", work / "original.ikww"],
               cwd=root, check=True, stdout=sys.stderr)
lines, negatives = json.loads(subprocess.check_output(["node", "--input-type=module", "-e", """
import {plainWords, playableLine} from "./web/public/js/links.js";
import {greeting, inSentence, opening, seeds} from "./web/public/js/phrases.js";
const deck=plainWords.flatMap(seeds).filter(playableLine);
const lines=deck.filter(p=>opening(p.text)).map(p=>({...p,lead:opening(p.text).trim()}));
const negative=deck.filter(p=>p.kind==="negative" && !opening(p.text) && !greeting(p.text) && !inSentence(p.text) &&
  !/^(I see |I said |They found |What about )/i.test(p.text)).map(p=>p.text);
console.log(JSON.stringify([lines,[...new Set([...negative,...lines.map(p=>p.lead)])].sort()]));
"""], cwd=root))
packs = [(work / "original.ikww").read_bytes()]
for group in ["names", "friends", "tuckle"]:
    for word, spec in json.loads((here / f"{group}.json").read_text()).items():
        BASE[word] = dict(spec, text=word.title())
    packs.append((root / f"packs/{group}.ikww").read_bytes())
groups = ["originals", "names", "friends", "tuckle"]
changed = set()
for item in args.substitute:
    group, _, path = item.partition("=")
    if group not in groups or group in changed or not path or args.situations == "build":
        parser.error("Use one GROUP=FILE per group during replay")
    packs[groups.index(group)] = Path(path).read_bytes()
    changed.add(group)
if args.no_onset:
    from restarts import without_onset
    packs = [without_onset(b) for b in packs]
game = Game(packs)
for group, (_, models) in zip(groups, game.engines, strict=True):
    if set(models) != set(json.loads((here / f"{group}.json").read_text())):
        raise ValueError(f"Wrong names in {group} bundle")
if mode in ("--pauses", "--background", "--continuous"):
    from restarts import compare, background
    if mode != "--pauses":
        print(json.dumps(dict(packs=[sha256(b).hexdigest() for b in packs],
                              results=background(game, os.environ["WAKE_LAB"], args.strict,
                                                 continuous=mode == "--continuous")), indent=2))
        raise SystemExit(0)
pairs = Counter((p["word"], p["lead"], p["kind"]) for p in lines)
if set(game.names) != {p["word"] for p in lines} or any(
        pairs[w, lead, k] != 1 for w, lead, _ in pairs for k in ["positive", "negative"]):
    raise ValueError("Unpaired seed lines or inconsistent game packs")

# Use the same speaker and the exact same second utterance, on the same
# detector frame, with either silence or the corresponding first sentence.
def trials(lead, follow):
    x, first = lead
    y, second = follow
    # Align gaps to active speech, retaining 40 ms of soft consonants on
    # each side. No DSP reset between sentences.
    start = max(0, second["start"] - RATE // 25)
    stop = min(len(x), first["stop"] + RATE // 25)
    onset = ((first["stop"] + 2 * RATE) // HOP) * HOP
    at = onset - second["start"]
    clip = np.zeros(at + len(y) + RATE // 2, dtype="<i2")
    clip[at + start:at + len(y)] = y[start:]
    for condition, gap in [("alone", None), ("200ms", 200), ("600ms", 600), ("1200ms", 1200)]:
        trial = clip.copy()
        if gap is not None:
            offset = onset - gap * (RATE // 1000) - first["stop"]
            trial[offset:offset + stop] = x[:stop]
        yield condition, trial, onset, at + second["end"]


if args.room:
    from corpus import records, Reader, pcm
    from mix import as_float, active_rms, rms, decibels
    from scipy.signal import fftconvolve

    read = Reader()
    dev = list(records("acoustics", "dev"))
    rooms = [r for r in dev if r["kind"] == "rir"]
    noises = [r for r in dev if r["kind"] == "noise" and r["length"] >= 10 * RATE]
    if not rooms or not noises:
        raise ValueError("Need the development room and background bank")

    def listen(examples, key):
        # Fix room, gain and background before moving the first utterance.
        # Only the tail of the first sentence can bleed into the second one.
        rng = random.Random(seed_for(key))
        h = as_float(read(rng.choice(rooms))).astype(float)
        h /= np.linalg.norm(h)
        track = as_float(read(rng.choice(noises)))
        start = rng.randrange(len(track) - 10 * RATE + 1)
        scale = None
        for condition, audio, onset, end in examples:
            x = as_float(audio).astype(float)
            wet = fftconvolve(x, h)[:len(x)] + 0.25 * x
            if scale is None:
                assert condition == "alone" and len(x) <= 10 * RATE
                scale = decibels(-23) / active_rms(wet[:len(wet) // HOP * HOP])
                noise = track[start:start + len(x)]
                if rms(noise) < 1e-5:
                    raise ValueError("Silent noise window")
                noise = noise * (decibels(-41) / rms(noise))
            yield condition, pcm(wet * scale + noise), onset, end


voices = {"en_GB-vctk": [5, 16], "en_GB-aru": [3], "en_GB-northern_english_male": [0],
          "en_US-libritts_r": [16, 18, 22], "en_US-l2arctic": [7]}
if args.other_voices:
    voices = {"en_GB-vctk": [27, 44, 48, 53], "en_US-libritts_r": [27, 40, 47, 50]}
if args.situations:
    from situations import exercise, CASES, OPINIONS
    results = dict(exercise(game, work / "situations", voices, args.voice_index, args.situations))
    print(json.dumps(dict(packs={g: sha256(b).hexdigest() for g, b in zip(groups, packs)},
                          prompts={**CASES, "opinion": OPINIONS}, results=results)))
    raise SystemExit(0)
summary = defaultdict(lambda: defaultdict(Counter))
fingerprint = sha256()
early = set()
hits = []
if args.greetings:
    names = ["iterate"] if args.greetings == "iterate" else sorted(game.names)
    greetings = ["", "Yo", "Hey", "OK", "Hi"]
    if args.greetings == "iterate":
        greetings.extend(["Hello", "Um", "Uh", "Oh", "Well", "So", "Right", "Listen", "Psst", "Excuse me",
                          "Alright", "Oi", "Hey there", "Erm", "Hiya", "Yoo-hoo"])
    observations = []
for name, ids in voices.items():
    voice = load(name)
    for sid in ids:
        speaker = f"piper/{name}/{sid}"
        if split_for(speaker) != "dev":
            raise ValueError("Only development speakers are eligible")
        print(speaker, file=sys.stderr, flush=True)
        def speak(text, word="computer", kind="near"):
            rng = random.Random(seed_for(speaker + "/" + text))
            # Very short names such as Oi can fail the lab's minimum of
            # 120 ms of aligned speech. Retry before observing any score.
            for _ in range(32):
                item = render(voice, sid, rng, word, kind, rng.choice([True, False]), text=text)
                if item is not None:
                    return item
            raise ValueError("Could not render " + text)

        if mode == "--boundary":
            from boundary import probe
            hits.extend(probe(game, voice, sid, speaker, listen if args.room else None))
            continue
        if args.greetings:
            # Natural joined speech. No phone substitution, forced keyword alignment
            # or reset between the greeting and the name. Score the entire utterance.
            for word in names:
                for greeting in greetings:
                    prefix = greeting + ", " if greeting else ""
                    for call in (True, False):
                        body = word.title() + ", what time is it?" if call else "did you try " + word.title() + "?"
                        text = prefix + (body if prefix else body[0].upper()+body[1:])
                        samples, _ = speak(text)
                        audio = np.pad(samples, (40 * HOP, 25 * HOP))
                        conditions = [("quiet", audio)]
                        if args.room:
                            _, wet, _, _ = next(listen([("alone", audio, 0, 0)], speaker + "/" + word + "/" + str(call)))
                            conditions.append(("room", wet))
                        for condition, clip in conditions:
                            fingerprint.update(sha256(clip).digest())
                            wakes = [w for _, w in game.events(clip)]
                            observations.append([speaker, word, greeting, call, condition, wakes])
            continue
        if mode == "--negatives":
            # One reading per unique line. Listen with every name loaded,
            # including names unrelated to the line's original invitation.
            for text in negatives:
                samples, _ = speak(text)
                audio = np.pad(samples, (40 * HOP, 25 * HOP))
                conditions = [("quiet", audio)]
                if args.room:
                    _, wet, _, _ = next(listen([("alone", audio, 0, 0)], speaker + "/" + text))
                    conditions.append(("room", wet))
                for condition, audio in conditions:
                    fingerprint.update(sha256(audio).digest())
                    fired = sorted({w for _, w in game.events(audio)})
                    if fired:
                        hits.append([speaker, text, condition, fired])
            continue
        leads = {text: speak(text) for text in dict.fromkeys(p["lead"] for p in lines)}
        for row in lines:
            word, lead = row["word"], row["lead"]
            call = row["kind"] == "positive"
            tail = row["text"][len(lead):].strip()
            negative = "near" if lead in {"Listen.", "Try again."} else "mid"
            follow = speak(tail, word, "cmd" if call else negative)
            alone = {}
            examples = trials(leads[lead], follow)
            if args.room:
                examples = listen(examples, speaker + "/" + word + "/" + lead)
            for condition, audio, onset, end in examples:
                fingerprint.update(sha256(audio).digest())
                if mode == "--levels":
                    if condition != "alone":
                        # The browser's crop logic sees only 20 ms energy and
                        # sample time. Never send it a detector score or label.
                        finish = onset + follow[1]["stop"] - follow[1]["start"]
                        frames = audio[:len(audio) // HOP * HOP].astype(float).reshape(-1, HOP)
                        levels = np.sqrt(np.mean((frames / 32768) ** 2, axis=1))
                        print(json.dumps(dict(gap=condition, prompt=row, onset=onset / 16,
                                              end=(end if call else finish) / 16,
                                              finish=finish / 16, rms=levels.tolist())))
                    continue
                if mode == "--pauses":
                    runs = compare(game, audio, strict=args.strict)
                else:
                    runs = [("", [(round(t * RATE), w) for t, w in game.events(audio)])]
                for kind, events in runs:
                    suffix = "/" + kind if kind else ""
                    r = summary[word + suffix][condition]
                    r["calls" if call else "contrasts"] += 1
                    r["early"] += int(any(t < onset for t, _ in events))
                    for t, w in events:
                        if t < onset:
                            early.add((speaker, lead, w, condition + suffix))
                    if call:
                        calls = [t for t, w in events if t >= onset and w == word]
                        r["miss"] += int(not calls)
                        r["extra"] += int(len(events) > int(bool(calls)))
                        # Same -140 to +150 ms timeliness interval as the release tests.
                        ok = len(events) == 1 and bool(calls) and -2240 <= calls[0] - end <= 2400
                        r["timingError"] += int(not ok)
                    else:
                        ok = not events
                        r["falseWake"] += int(not ok)
                        r["named"] += int(any(w == word for _, w in events))
                        r["otherWord"] += int(any(w != word for _, w in events))
                    if condition == "alone":
                        alone[suffix] = ok
                    elif alone[suffix] != ok:
                        key = "lost" if alone[suffix] else "recovered"
                        r[key + ("Call" if call else "Quiet")] += 1

if args.greetings:
    print(json.dumps(dict(packs=[sha256(b).hexdigest() for b in packs], voices=voices, audio=fingerprint.hexdigest(),
                          greetings=greetings, observations=observations), indent=1))
    raise SystemExit(0)

if mode == "--boundary":
    print(json.dumps(dict(pack=sha256(packs[0]).hexdigest(), voices=voices, observations=hits), indent=1))
    raise SystemExit(0)
if mode == "--negatives":
    print(json.dumps(dict(packs=[sha256(b).hexdigest() for b in packs], voices=voices, room=args.room,
                          lines=negatives, audio=fingerprint.hexdigest(), hits=hits), indent=2))
    raise SystemExit(0)
if mode == "--levels":
    print("Audio SHA-256:", fingerprint.hexdigest(), file=sys.stderr)
    raise SystemExit(0)
print(json.dumps(dict(packs=[sha256(b).hexdigest() for b in packs], voices=voices,
                      **({"acoustics": "dev-room-v1"} if args.room else {}),
                      lines=len(lines), audio=fingerprint.hexdigest(), early=sorted(early), results=summary), indent=2))
