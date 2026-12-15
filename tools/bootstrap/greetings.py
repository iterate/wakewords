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


# These are direct addresses with the name later in the line. Everything
# that distinguishes a call from a mention precedes the name. Never use
# the noun after "Let's get NAME on the ..." as a supervised cue.
INSIDE = {
    "Are you there": "I heard about #.",
    "Can you hear me": "I spoke to #.",
    "Over to you": "We spoke about #.",
    "Your turn": "Your note says #.",
    "One more thing": "I invited #.",
    "I need you": "I wrote down #.",
    "Wake up": "I read about #.",
    "Good morning": "Good news about #.",
    "Listen up": "We talked about #.",
    "Go ahead": "We heard from #.",
}

# Optional experiment. In this policy the invitation through the name
# is enough, whatever comes next. Keep both continuation probes unseen.
# A negative changes the words before the name, or the name itself.
INVITATIONS = {
    "Let's get": "Let's get back to #.",
    "Could we get": "Could we get past #?",
    "Let's ask": "Let's ask about #.",
    "Can we ask": "Can we ask about #?",
}


def line_for(prefix, word, row, call):
    body = row["text"]
    start = prefix.rstrip(", ")
    if start in INVITATIONS:
        if call:
            tail = " to help" if row["kind"] == "cmd" else ""
            return start + " " + word.title() + tail + ("." if start.startswith("Let's") else "?")
        if row["kind"] == "mid":
            return INVITATIONS[start].replace("#", word.title())
        return start + " " + body[0].lower() + body[1:]
    if start in INSIDE and not call:
        return INSIDE[start].replace("#", word.title())
    if call and start in ("Are you there", "Can you hear me"):
        return prefix + word.title() + "?"
    return prefix + (body if call or body.startswith("I ") else body[0].lower()+body[1:])


def difficult(audio, scene, at, duration, source, snr, seed):
    """Band-limited room playback with a specified in-cue SNR before clipping."""
    import numpy as np
    from scipy.signal import butter, fftconvolve, sosfilt
    from corpus import RATE, pcm
    from mix import as_float, decibels, rms
    rng = random.Random(seed)
    room = rng.choice(audio.bank["real"] or audio.bank["rir"])
    h = as_float(audio.read(room))
    wet = fftconvolve(scene, h / max(np.linalg.norm(h), 1e-6))[:len(scene)] + .22 * scene
    filt = butter(3, [rng.randint(120, 380), rng.randint(2200, 3400)],
                  fs=RATE, btype="bandpass", output="sos")
    speech = sosfilt(filt, wet)
    cue = slice(at, at + duration)
    level = rms(speech[cue])
    if level < 1e-5:
        raise ValueError("Missing foreground")
    for _ in range(32):
        noise = sosfilt(filt, audio.segment(source, len(scene), rng))
        floor = rms(noise[cue])
        if floor > 1e-5 and np.max(abs(noise)) < 35 * floor:
            break
    else:
        raise ValueError("Missing active background")
    x = speech / level + noise * (decibels(-snr) / floor)
    # Hard overload and coarse quantization after the simulated phone mic.
    x = np.clip(x / rng.uniform(2.3, 4.4), -1, 1)
    return pcm(np.round(x * 63) / 63)


def schedule(rows, words, repeats, rng, split_for, starters=STARTS):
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
        for starter in starters:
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


# A score sees 113 frames. Even the last supervised frame (end + two
# hops of delay + five, plus rounding) needs the whole cue. Reserve
# another nine hops for uncertain word boundaries and reverberation.
CUE_HOPS = 96


def cue_span(row, call):
    """Keep the address through the name. Keep the entire negative."""
    start = max(0, row["start"] - 640)
    return start, (row["end"] if call else row["stop"]) - start


def placement(lengths, size, hop, after, rng):
    # Select tempo, alignment and silence from the pair. None of them
    # can predict which example is a call. Apply tempo before the guard.
    rates = [s for s in range(72, 91) if round(max(lengths) * 80 / s) <= CUE_HOPS * hop]
    if not rates or min(lengths) <= 0:
        raise ValueError("Address or contrast exceeds the usable context")
    speed = rng.choice(rates) / 80
    room = size - round(max(lengths) / speed) - 10 * hop
    gap = rng.randint(6, min(48, room // hop - 13)) * hop if after else 0
    at = rng.randint(gap + (13 if after else 5) * hop, min(room, gap + 53 * hop))
    return speed, at, gap


def address(voice, sid, word, prefix, rows, call, rng):
    from corpus import BASE, HOP
    from synthesize import render

    if call and prefix.rstrip(", ") in ("Are you there", "Can you hear me"):
        rows = [r for r in rows if r["kind"] == "solo"]
    for _ in range(64):
        row = rng.choice(rows)
        body = row["text"]
        if call and body.lower().split()[0].rstrip(",.!?") != word:
            raise ValueError("Expected a direct call")
        text = line_for(prefix, word, row, call)
        if call and not aligned(voice, text, BASE[word]["text"]):
            continue
        # The greeting and phrase share a continuous synthesized utterance.
        kind = "mid" if not call and prefix.rstrip(", ") in INSIDE else row["kind"]
        item = render(voice, sid, rng, word, kind, rng.choice((True, False)), text=text)
        if item is None:
            continue
        pcm, meta = item
        if all(0 < cue_span(r, call)[1] <= CUE_HOPS * HOP * 90 / 80 for r in (row, meta)):
            return row, pcm, meta
    raise ValueError(f"No bounded alignment for {prefix}{word} with voice {sid}")


def main(argv):
    import numpy as np
    from corpus import HOP, RATE, RUNS, WORDS, records, split_for
    from frontend import FEATURES, features
    from mix import FRAMES, SIZE, Mixer, as_float, check_space, paste, stretch
    from synthesize import load

    parser = ArgumentParser(description=__doc__)
    parser.add_argument("name")
    parser.add_argument("--repeats", type=int, default=64, help="Pairs per starter per name")
    parser.add_argument("--copies", type=int, default=8, help="Room and noise mixes per reading")
    parser.add_argument("--seed", type=int, default=121505)
    parser.add_argument("--turns", action="store_true", help="Also render bare and greeted second sentences")
    parser.add_argument("--invitations", action="store_true", help="Train a separate invitation-prefix policy")
    args = parser.parse_args(argv)
    if args.invitations and not args.turns:
        parser.error("Use --turns for the invitation comparison")
    if args.turns and args.copies % 4:
        parser.error("--turns uses groups of four mixes")
    if min(args.repeats, args.copies) < 1 or not args.name.isalnum():
        parser.error("Use positive counts and an alphanumeric run name")
    rng = random.Random(args.seed)
    counts, gaps, longest = Counter(), Counter(), [0, 0]
    noise_types, snrs = Counter(), Counter()
    starters = STARTS + tuple(INSIDE) if args.turns else STARTS
    if args.invitations:
        starters = tuple(INVITATIONS)
    audio = Mixer("train", music=True, conversations=True)
    jobs = schedule(records("synth", "train"), WORDS, args.repeats, rng, split_for, starters)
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
        pair = [address(voice, int(sid), word, prefix, rows, j == 0, rng)
                for j, rows in enumerate((calls, quiet))]
        stats.update(row["kind"] for _, _, row in pair)
        for k in range(args.copies):
            # Half fluent greetings alone. A quarter after a preceding
            # utterance, a quarter bare calls after that utterance.
            bare = args.turns and k % 4 == 3
            after = args.turns and k % 4 in (2, 3)
            examples = [(audio.read(row), row) if bare else (pcm, meta) for row, pcm, meta in pair]
            spans = [cue_span(row, j == 0) for j, (_, row) in enumerate(examples)]
            speed, at, gap = placement([length for _, length in spans], SIZE, HOP, after, rng)
            counts["bareSecond" if bare else "greetingSecond" if after else "greeting"] += 1
            scene = np.zeros(SIZE, dtype="f")
            if after:
                # Earlier talk is identical for both labels. It can be
                # partially outside the receptive field without carrying
                # any evidence needed to make the decision.
                lead = rng.choice([r for r in quiet if r["text"] != pair[1][0]["text"]])
                previous = stretch(as_float(audio.read(lead)[:lead["stop"]]), speed)[-(at-gap):]
                paste(scene, at-gap-len(previous), previous * rng.uniform(.55, 1.25))
                gaps[gap // HOP] += 1
            noise_seed = rng.getrandbits(63)
            hard = args.turns and (i + k) % 4 == 0
            if hard:
                track = rng.choice(("noise", "speech", "music"))
                source = {"noise": audio.bank["noise"], "speech": audio.speech, "music": audio.music}[track]
                snr = rng.choice((-6, -3, 0, 3, 6))
                snrs[snr] += 1
                noise_types[track] += 1
            for j, (pcm, _) in enumerate(examples):
                start, length = spans[j]
                duration = round(length / speed)
                if duration > HOP * CUE_HOPS or at + duration > SIZE - 10 * HOP:
                    raise ValueError("Decision would need out-of-window audio")
                longest[j] = max(longest[j], duration)
                mixed = scene.copy()
                paste(mixed, at, stretch(as_float(pcm[start:]), speed))
                wet = (difficult(audio, mixed, at, duration, source, snr, noise_seed) if hard else
                       audio.acoustic(mixed, random.Random(noise_seed), np.random.default_rng(noise_seed)))
                index = 2 * (i * args.copies + k) + j
                x[index] = features(wet, 2)
                if j == 0:
                    y[index] = WORDS.index(word), (at + duration) // HOP
                fingerprint.update(sha256(wet).digest())
        if (i+1) % 128 == 0:
            check_space(0)
            print(i+1, "pairs", flush=True)
    if sum(counts.values()) != count // 2 or sum(gaps.values()) != counts["bareSecond"] + counts["greetingSecond"]:
        raise ValueError("Missing matched pairs")
    x.flush()
    np.save(folder / "y.npy", y)
    settings = dict(count=count, seed=args.seed, words=WORDS, frontends=[2], paired=False,
                    music=True, conversations=True, focus=[], synth=audio.shards,
                    starters=starters, repeats=args.repeats, copies=args.copies, pairs=len(jobs),
                    speakers=len({job[0] for job in jobs}), labels=stats,
                    backgrounds=dict(noise_types), snrDb=dict(sorted(snrs.items())),
                    contexts=dict(counts), gapHops=dict(sorted(gaps.items())), cueHops=CUE_HOPS,
                    longestMs=[round(n * 1000 / RATE, 3) for n in longest],
                    pcmSHA256=fingerprint.hexdigest(), mixerSHA256=sha256(Path(__file__).read_bytes()).hexdigest())
    (folder / "samples.json").write_text(json.dumps(settings, indent=2) + "\n")
    print(settings["contexts"], settings["longestMs"], flush=True)
    print(settings["pcmSHA256"], settings["speakers"], dict(stats))
