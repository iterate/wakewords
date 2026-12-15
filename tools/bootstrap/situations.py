"""Hard development pairs for a fixed browser game. Never used to fit weights."""
from hashlib import sha256
import json
from pathlib import Path
import random

# Keep the test questions independent of the training generator. In particular,
# evaluate both new language and familiar language read by different people.
CASES = {
    "bare": ("#, dim the lights.", "Did he say #?"),
    "yo": ("Yo, #, say something.", "Yo, did he say #?"),
    "hey": ("Hey #, dim the lights.", "Hey did he say #?"),
    "ok": ("OK #, change the time.", "OK to call #?"),
    "hesitation": ("Um, #, speak up.", "Um, she said #."),
    "address": ("Can you hear me, #?", "Can you hear #?"),
    "novel": ("Ready to go, #?", "Ready to meet #?"),
    "middle": ("Your turn, #, join in.", "My turn to ask #."),
    "second": ("#, who won?", "He mentioned #."),
    "secondHey": ("Hey, #, who won?", "Hey, he said #."),
}
OPINIONS = ("Let's get # on the case.", "Let's get # on the slide.")
CONDITIONS = ("clean", "room", "noise", "speech")


def prompts(word):
    for label, pair in [*CASES.items(), ("opinion", OPINIONS)]:
        for i, line in enumerate(pair):
            yield label, line.replace("#", word.title()), None if label == "opinion" else not i


def assess(word, end, events):
    hits = [t for t, name in events if name == word]
    return dict(fired=bool(hits), any=bool(events),
                timely=len(events) == 1 and len(hits) == 1 and end is not None
                and -2240 <= hits[0] - end <= 2400,
                other=any(name != word for _, name in events))


def variants(mixer, samples, start, end, seed):
    """Use only development noises, rooms and voices. No training mixer preset."""
    import numpy as np
    from corpus import RATE, pcm
    from mix import as_float, decibels, rms
    from scipy.signal import butter, fftconvolve, sosfilt

    yield "clean", samples
    rng = random.Random(seed)
    h = as_float(mixer.read(rng.choice(mixer.bank["rir"])))
    x = as_float(samples)
    y = fftconvolve(x, h / max(np.linalg.norm(h), 1e-6))[:len(x)] + .3*x
    filt = butter(4, [290, 2800], fs=RATE, btype="bandpass", output="sos")
    cue = slice(start, end)
    for kind, bank, snr in (("room", mixer.bank["noise"], 16),
                            ("noise", mixer.bank["noise"], 0), ("speech", mixer.speech, -3)):
        for _ in range(48):
            other = mixer.segment(bank, len(x), rng)
            if kind != "room":
                other = sosfilt(filt, other)
            floor = rms(other[cue])
            if floor > 1e-4 and np.max(abs(other)) < floor * 32:
                break
        else:
            raise ValueError("Silent background")
        signal = y if kind == "room" else sosfilt(filt, y)
        level = rms(signal[cue])
        if level < 1e-5:
            raise ValueError("Missing test cue")
        z = signal / level + other / floor * decibels(-snr)
        # Soft saturation and 8-bit audio differ from hard clipping during training.
        out = z * .075 if kind == "room" else np.round(127*np.tanh(z*.36)) / 127
        yield kind, pcm(out)


def takes(name, sid, words):
    import numpy as np
    from boundary import Timing
    from corpus import HOP, RATE, seed_for, split_for
    from mix import Mixer
    from synthesize import load, render

    speaker = f"piper/{name}/{sid}"
    if split_for(speaker) != "dev":
        raise ValueError("Development speakers only")
    voice = Timing(load(name))
    mixer = Mixer("dev")
    lead, info = render(voice, sid, random.Random(seed_for(speaker)), "computer", "near", False,
                        text="I'm on my way.")
    for word in words:
        for key, text, call in prompts(word):
            rng = random.Random(seed_for(f"scene/{speaker}/{text}"))
            for attempt in range(40):
                # Natural pronunciation. Anchor to this reading's phoneme durations,
                # never to a fixed fraction of its length or to the first word.
                take = render(voice, sid, rng, word, "near", False, text=text)
                if take is None:
                    continue
                x, row = take
                end, _ = voice.marks(text, word)
                if text.rstrip(".?!").lower().endswith(" " + word):
                    end = min(row["stop"] + 480, max(row["stop"] - 800, end))
                start = max(0, row["start"] - 640)
                if 0 < end-start <= 96*HOP:
                    break
            else:
                raise ValueError(f"No usable alignment for {speaker} / {text}")
            if key.startswith("second"):
                # Reuse the exact same preceding turn and intervening silence.
                gap = (240 if key == "second" else 640) * RATE // 1000
                prefix = np.pad(lead[:info["stop"]+640], (0, gap-1280))
                x = np.concatenate((prefix, x[start:]))
                end, start = len(prefix) + end-start, len(prefix)
            x = np.pad(x, (30*HOP, 25*HOP))
            start, end = start + 30*HOP, end + 30*HOP
            seed = seed_for(f"audio/{speaker}/{word}/{key}")
            for condition, clip in variants(mixer, x, start, end, seed):
                yield dict(word=word, key=key, text=text, call=call, condition=condition, start=start,
                           end=end, length=len(clip), attempts=1+attempt), clip


def build(path, name, sid, words):
    from mix import check_space
    index = path.with_suffix(".json")
    if index.exists():
        raise FileExistsError(f"Already built {index.name}")
    rows, digest = [], sha256()
    check_space(400 * 1024 * 1024)
    with path.with_suffix(".pcm.part").open("wb") as f:
        for row, clip in takes(name, sid, words):
            rows.append(row)
            payload = clip.astype("<i2", copy=False).tobytes()
            digest.update(payload)
            f.write(payload)
    path.with_suffix(".pcm.part").replace(path.with_suffix(".pcm"))
    data = dict(speaker=f"piper/{name}/{sid}", rows=rows, audio=digest.hexdigest(),
                generator=sha256(Path(__file__).read_bytes()).hexdigest())
    index.write_text(json.dumps(data, separators=(",", ":")) + "\n")
    return dict(rows=len(rows), maxCueMs=max(row["end"]-row["start"] for row in rows)/16,
                retries=sum(row["attempts"]-1 for row in rows)//len(CONDITIONS), audio=digest.hexdigest())


def replay(game, path, speaker, words):
    import numpy as np
    from corpus import HOP, RATE, split_for

    data = json.loads(path.with_suffix(".json").read_text())
    if data["speaker"] != speaker or split_for(speaker) != "dev":
        raise ValueError("Wrong speaker")
    expected = [(w, key, text, call, c) for w in words for key, text, call in prompts(w) for c in CONDITIONS]
    digest, results = sha256(), []
    with path.with_suffix(".pcm").open("rb") as f:
        for row, prompt in zip(data["rows"], expected, strict=True):
            word, key, text, call, condition = prompt
            if (row["word"], row["key"], row["text"], row["call"], row["condition"]) != prompt:
                raise ValueError("Unexpected prompt or condition")
            if not 0 <= row["start"] < row["end"] <= row["length"] or row["end"]-row["start"] > 96*HOP:
                raise ValueError("Missing cue")
            clip = f.read(2*row["length"])
            digest.update(clip)
            events = [(round(t*RATE), w) for t, w in game.events(np.frombuffer(clip, dtype="<i2"))]
            results.append(dict(word=word, key=key, call=call, condition=condition,
                                index=int(text.endswith("slide.")) if call is None else int(not call),
                                events=[(t-row["end"], name) for t, name in events],
                                **assess(word, row["end"], events)))
        if f.read(1) or digest.hexdigest() != data["audio"]:
            raise ValueError("Changed audio")
    return dict(audio=data["audio"], generator=data["generator"], rows=results)


def exercise(game, folder, voices, single, action):
    speakers = [(name, sid) for name, ids in voices.items() for sid in ids]
    if single is not None:
        speakers = [speakers[single]]
    words = sorted(game.names)
    folder.mkdir(exist_ok=True)
    for name, sid in speakers:
        path = folder / f"{name}-{sid}"
        speaker = f"piper/{name}/{sid}"
        result = build(path, name, sid, words) if action == "build" else replay(game, path, speaker, words)
        yield speaker, result
