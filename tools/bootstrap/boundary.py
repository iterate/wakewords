"""Check the deadline for an indirect request using the actual browser head."""
import ctypes as ct
from hashlib import sha256
import random
import re

import numpy as np

from corpus import HOP, RATE, seed_for
from synthesize import render

CALL = "Let's get Iterate on the case."
MENTION = "Let's get Iterate on the slide."
LINES = ("Iterate, take the case.", "Yo, Iterate.", "Hey, Iterate.", "OK, Iterate.",
         CALL, MENTION, "Let's get Iterate spelled correctly.", "We should iterate on the design.",
         "Did you try Iterate?", "Let's get it right.", "Let's get a better rate.", "Let's get it ready.")


class Timing:
    """Read the durations of this exact take, never the end of its first word."""
    def __init__(self, voice):
        self.voice = voice

    def __getattr__(self, key):
        return getattr(self.voice, key)

    def phoneme_ids_to_audio(self, ids, *args, **kwargs):
        x, self.lengths = self.voice.phoneme_ids_to_audio(ids, *args, **kwargs)
        self.ids = ids
        return x, self.lengths

    def marks(self, text, word="iterate"):
        if word not in text.lower():
            return None, None
        phones = "".join(self.phonemize(text)[0])
        if list(self.phonemes_to_ids(list(phones))) != list(self.ids):
            raise ValueError("Phone stream changed")

        def strip(s):
            return re.sub("[ˌˈ.,?!]", "", s)

        name = strip("".join(self.phonemize(word.title() + ".")[0]))
        parts = list(re.finditer(r"[^ ,.!?]+", phones))
        # Before a vowel Piper may append a linking r or a palatal glide.
        # Include that phone in the measured boundary without changing the audio.
        forms = {name}
        if word in ("computer", "sir", "pibler"):
            forms.add(name + "ɹ")
        if word in ("itty", "clippy"):
            forms.add(name + "ʲ")
        positions = [p for p in parts if strip(p[0]) in forms]
        if len(positions) != 1:
            raise ValueError(f"Unaligned name in {phones!r}, expected {name}")

        def sample(index):
            n = len(self.phonemes_to_ids(list(phones[:index]))) - 1
            return round(int(sum(self.lengths[:n])) * RATE / self.config.sample_rate)
        return sample(positions[0].end()), sample(parts[-1].start()) if text in (CALL, MENTION) else None


def probe(game, voice, sid, speaker, listen):
    engine, names = game.engines[0]
    i = names.index("iterate")
    engine.ww_model_threshold.restype = ct.c_float
    engine.ww_set_params.argtypes = [ct.c_int, ct.c_float, ct.c_int]
    engine.ww_set_params.restype = None
    threshold, window = engine.ww_model_threshold(i), engine.ww_model_window(i)
    pad = 40 * HOP
    dry, bounds = {}, {}
    take = Timing(voice)
    for text in LINES:
        rng = random.Random(seed_for("boundary/" + speaker + "/" + text))
        # No pronunciation override and no fallback to first-word alignment.
        wave, row = render(take, sid, rng, "iterate", "near", False, text=text)
        end, join = take.marks(text)
        if text in ("Yo, Iterate.", "Hey, Iterate.", "OK, Iterate."):
            end = min(row["stop"] + 480, max(row["stop"] - 800, end))
        dry[text] = np.pad(wave, (pad, 25*HOP))
        bounds[text] = [end + pad if end else None, join + pad if join else None, row["start"] + pad]

    def replay(clip, value):
        frames = len(clip) // HOP
        fired = np.empty(frames, dtype=np.uint32)
        engine.ww_set_params(i, value, window)
        if not engine.play(clip.ctypes.data, frames, 1, fired.ctypes.data):
            raise RuntimeError("Replay failed")
        return ((1 + np.flatnonzero(fired & (1 << i))) * HOP).tolist()

    out = []
    for condition in (["quiet", "room"] if listen else ["quiet"]):
        audio = dry.copy()
        if condition == "room":
            for text, clip in dry.items():
                _, wet, _, _ = next(listen([("alone", clip, 0, 0)], "boundary/" + speaker + "/" + text))
                audio[text] = wet
        # Identical waveform up to the final noun, including prosody,
        # intervening silence, room response and any background noise.
        end, at, _ = bounds[CALL]
        other = bounds[MENTION][1]
        choice = "Matched slide"
        audio[choice] = np.concatenate((audio[CALL][:at], audio[MENTION][other:]))
        bounds[choice] = bounds[CALL]
        if at <= end or not np.array_equal(audio[choice][:at], audio[CALL][:at]):
            raise ValueError("No shared prefix")
        for cutoff in (threshold, .30, .10, .02):
            decisions = {key: replay(wave, cutoff) for key, wave in audio.items()}
            early = lambda key: [t for t in decisions[key] if t <= at]
            if early(CALL) != early(choice):
                raise ValueError("Identical streams had different decisions")
            for text, fired in decisions.items():
                finish, noun, onset = bounds[text]
                timely = finish is not None and len(fired) == 1 and -2240 <= fired[0]-finish <= 2400
                out.append(dict(speaker=speaker, condition=condition, text=text, threshold=round(cutoff, 5),
                                elapsed=None if not finish else (finish - onset) / 16,
                                noun=None if not noun else (noun - finish) / 16,
                                end=finish, frames=fired, timely=timely,
                                digest=sha256(audio[text]).hexdigest()))
    engine.ww_set_params(i, threshold, window)
    return out
