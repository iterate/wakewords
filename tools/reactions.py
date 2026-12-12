"""Train a small *post-wake* Yay/Nay/other classifier with synthetic voices only.

Use a new working folder for each experiment. The model sources are pinned.
Only the fetch step uses the network. Synthesis and fitting cache their results.

    export REACTIONS="$PWD/lab/data/replies"
    python tools/reactions.py fetch
    python tools/reactions.py synth
    python tools/reactions.py fit

See README for package versions, evaluation and the browser model.
"""

import argparse
import hashlib
import json
import os
import random
from pathlib import Path

import numpy as np
from scipy.signal import resample_poly

data = Path(os.getenv("REACTIONS", "lab/data/replies"))
piper = Path(os.getenv("PIPER_DIR", data / "piper"))
kokoro = Path(os.getenv("KOKORO_DIR", data / "kokoro"))
voices = [
    "en_US-libritts_r",
    "en_GB-vctk",
    "en_US-l2arctic",
    "en_GB-aru",
    "en_GB-alba",
    "en_GB-cori",
    "en_GB-jenny_dioco",
    "en_GB-alan",
]
others = [
    "hey",
    "day",
    "say",
    "okay",
    "my",
    "play",
    "go",
    "I",
    "it",
    "may",
    "a",
    "wait",
    "hi",
    "we",
    "name",
    "night",
    "eight",
    "me",
    "nay say",
    "they",
    "know",
    "you",
    "when",
    "time",
    "see",
    "tea",
    "yes",
    "hello",
    "great",
    "way",
    "why",
    "by",
    "how",
    "news",
    "what",
    "five",
    "more",
    "late",
    "no",
    "one",
    "thanks",
    "neat",
    "lights",
    "please",
    "start",
    "off",
    "stop",
    "on",
    "minutes",
    "music",
    "right",
    "good",
    "ten",
    "now",
    "there",
    "my computer",
    "computer",
    "computer stop",
    "iterate",
    "iterates",
    "Jeeves",
    "what time is it",
    "what's next",
    "dim the lights",
    "tell me a joke",
    "set a timer",
    "what day is it",
    "play some music",
    "can you hear me",
    "we can iterate",
    "five minutes",
    "is it late",
    "how cold is it",
    "read the news",
    "can you see me",
]


# Supply an existing cache with PIPER_DIR and KOKORO_DIR or run fetch once.
def fetch():
    import requests

    for line in Path(__file__).with_suffix(".sha256").read_text().splitlines():
        digest, name, url = line.split()
        group, leaf = name.split("/")
        path = {"piper": piper, "kokoro": kokoro}[group] / leaf
        path.parent.mkdir(exist_ok=True, parents=True)
        file = path if path.is_file() else path.with_suffix(path.suffix + ".tmp")
        if file != path:
            print("Getting", name, flush=True)
            with requests.get(url, stream=True, timeout=120) as response, file.open("wb") as out:
                response.raise_for_status()
                for block in response.iter_content(1 << 20):
                    out.write(block)
        with file.open("rb") as source:
            if hashlib.file_digest(source, "sha256").hexdigest() != digest:
                raise ValueError(f"Unexpected file contents in {file}")
        if file != path:
            file.rename(path)


def session(graph, seed):
    import onnxruntime as ort

    opts = ort.SessionOptions()
    opts.intra_op_num_threads = opts.inter_op_num_threads = 1
    opts.add_session_config_entry("session.intra_op.allow_spinning", "0")
    opts.add_session_config_entry("session.inter_op.allow_spinning", "0")
    ort.set_seed(seed)
    return ort.InferenceSession(graph, opts, providers=["CPUExecutionProvider"])


def load(name):
    import onnx
    from piper_tts import PiperVoice
    from piper_tts.config import PiperConfig
    from piper_tts.patch_voice_with_alignment import add_alignment_output

    model = piper / f"{name}-medium.onnx"
    graph = onnx.load(str(model))
    add_alignment_output(graph)
    config = PiperConfig.from_dict(json.loads(model.with_suffix(".onnx.json").read_text()))
    return PiperVoice(config=config, session=session(graph.SerializeToString(), 127))


def render(voice, sid, rng, text):
    from piper_tts import SynthesisConfig

    ids = voice.phonemes_to_ids(list("".join(voice.phonemize(text)[0])))
    options = SynthesisConfig(
        speaker_id=sid,
        length_scale=rng.uniform(0.76, 1.27),
        noise_scale=rng.uniform(0.28, 0.67),
        noise_w_scale=rng.uniform(0.26, 0.78),
    )
    wave, spans = voice.phoneme_ids_to_audio(ids, options, include_alignments=True)
    if spans is None or len(spans) != len(ids) or sum(spans) != len(wave):
        raise ValueError("Mismatched phoneme lengths")
    x = resample_poly(wave, 16000, voice.config.sample_rate)
    if not np.isfinite(x).all() or max(abs(x)) < 1e-5:
        return None
    x = np.clip(np.rint(x * (0.94 / np.max(abs(x))) * 32768), -32768, 32767).astype("<i2")
    power = np.mean(x[: len(x) // 160 * 160].astype(np.float32).reshape(-1, 160) ** 2, axis=1)
    active = np.flatnonzero(power > power.max(initial=0) * 0.003)
    return x[max(0, active[0] - 10) * 160 : (active[-1] + 11) * 160]


def tokens(ipa, british):
    # eSpeak -> Kokoro 1.0, including multi-character phones.
    for a, b in zip(
        ["aɪ", "eɪ", "ɔɪ", "aʊ", "oʊ", "əʊ", "dʒ", "tʃ", "ɚɹ", "ɚ", "ɾ", "ɐ", "ʔ"],
        ["I", "A", "Y", "W", "O", "Q", "ʤ", "ʧ", "əɹ", "əɹ", "T", "ə", "t"],
        strict=True,
    ):
        ipa = ipa.replace(a, b)
    ipa = ipa.replace("̩", "").replace("̃", "")
    if british:
        return ipa.replace("eə", "ɛː").replace("iə", "ɪə")
    return ipa.replace("ɜːɹ", "ɜɹ").replace("ɜː", "ɜɹ").replace("ː", "")


def inputs(sequence, vocab, styles, speed):
    ids = [vocab[c] for c in sequence if c in vocab]
    return {
        "input_ids": np.array([[0, *ids, 0]], dtype=np.int64),
        "style": styles[len(ids)].reshape(1, 256),
        "speed": np.array([speed], np.float32),
    }


def other_engine():
    from piper_tts.phonemize_espeak import EspeakPhonemizer

    folder = kokoro
    voice = session(str(folder / "model_quantized.onnx"), 1533)
    vocab = json.loads((folder / "tokenizer.json").read_text())["model"]["vocab"]
    phonemize = EspeakPhonemizer().phonemize
    rows, samples = [], []
    rng = random.Random(9931)
    manifest = Path(__file__).with_suffix(".sha256").read_text().splitlines()
    for path in sorted(
        folder / Path(row.split()[1]).name for row in manifest if row.split()[1].endswith(".bin")
    ):
        name = path.stem
        split = (
            9
            if name in ("bf_isabella", "am_santa", "bm_daniel", "af_nicole")
            else 8
            if name in ("af_jessica", "bf_alice", "bm_george")
            else 0
        )
        style = np.fromfile(path, dtype="<f4").reshape(-1, 256)
        british = name.startswith("b")
        for label, text in [(1, "yay"), (2, "nay")] * 9 + [(0, s) for s in rng.sample(others, 27)]:
            ipa = "".join(phonemize("en" if british else "en-us", text + rng.choice(".!?"))[0])
            feed = inputs(tokens(ipa, british), vocab, style, rng.uniform(0.78, 1.3))
            wave = voice.run(["waveform"], feed)[0].ravel()
            x = resample_poly(wave, 2, 3)
            x = np.rint(30000 * x / max(abs(x))).astype(np.int16)
            rows.append((split, label, len(x)))
            samples.append(x)
        print(name, len(rows), flush=True)
    np.savez(data / "kokoro.npz", rows=np.array(rows, dtype=int), samples=np.concatenate(samples))


def synth():
    for vi, name in enumerate(voices):
        dst = data / (name + ".npz")
        if dst.exists():
            continue
        rng = random.Random(2081 + vi)
        voice = load(name)
        rows, samples = [], []
        n = min(256, voice.config.num_speakers)
        for sid in range(n):
            split = sid % 10 if n > 10 else 9 if "cori" in name else 8 if "jenny" in name else 0
            for rep in range(1 if n >= 50 else 3 if n > 1 else 9):
                items = [(1, "yay"), (2, "nay"), (1, "Yay"), (2, "Nay")]
                items.extend((0, s) for s in rng.sample(others, 9))
                for label, s in items:
                    x = render(voice, sid, rng, s + rng.choice([".", "!", "?"]))
                    if x is None:
                        continue
                    rows.append((split, label, len(x)))
                    samples.append(x)
        np.savez(dst, rows=np.array(rows, dtype=int), samples=np.concatenate(samples))
        print(name, n, len(rows), flush=True)
    if not (data / "kokoro.npz").exists():
        other_engine()


# Twenty-four frequency bands, thirty-two time steps. Trim relative to the speaker,
# so the model does not get the label from TTS leading/trailing silence.
edges = 700 * (np.geomspace(1 + 70 / 700, 1 + 7300 / 700, 26) - 1)
hz = np.arange(129) * 16000 / 256
filters = np.array(
    [
        np.maximum(0, np.minimum((hz - a) / (b - a), (c - hz) / (c - b)))
        for a, b, c in zip(edges, edges[1:], edges[2:])
    ]
).T
window = np.hanning(256)


def feature(x):
    blocks = np.lib.stride_tricks.sliding_window_view(x, 320)[::160]
    power = np.mean(blocks**2, axis=1)
    use = np.flatnonzero(power > power.max() * 0.009)
    if not len(use):
        return np.zeros((32, 24))
    a, b = max(use[0] - 2, 0), min(use[-1] + 2, len(blocks) - 1)
    blocks = blocks[np.floor(np.linspace(a, b, 32) + 0.5).astype(int)]
    f = (blocks[:, 32:288] - 0.96 * blocks[:, 31:287]) * window
    e = abs(np.fft.rfft(f)) ** 2 @ filters
    return np.log(e / (e.max() + 1e-18) + 1e-6) * 0.3 + 2


def features():
    rng = np.random.default_rng(8391)
    split, labels, features = [], [], []
    for name in voices + ["kokoro"]:
        archive = np.load(data / (name + ".npz"))
        samples = archive["samples"].astype(float) / 32768
        offset = 0
        for fold, label, length in archive["rows"]:
            original = samples[offset : offset + length]
            offset += length
            for i in range(2 if fold >= 8 else (13 if name == "kokoro" else 5)):
                x = original.copy()
                if i:
                    # Vary pitch, alignment, background level and room response.
                    x = np.interp(np.arange(0, length, rng.uniform(0.85, 1.14)), np.arange(length), x)
                    delay = int(rng.uniform(100, 1200))
                    x[delay:] += rng.uniform(-0.35, 0.5) * x[:-delay]
                    x[1:] -= rng.uniform(-0.8, 0.65) * x[:-1]
                    x += rng.normal(0, x.std() * rng.uniform(0.002, 0.056), len(x))
                x = np.pad(x, (rng.integers(0, 320), 320))
                features.append(feature(x))
                split.append(fold)
                labels.append(label)
        print(name, len(features), flush=True)
    np.savez(data / "features3.npz", split=split, labels=labels, x=np.asarray(features, dtype=np.float32))


def train():
    import torch
    from torch import nn

    torch.set_num_threads(1)
    torch.set_num_interop_threads(1)
    torch.manual_seed(982)
    f = np.load(data / "features3.npz")
    x = torch.from_numpy(f["x"]).transpose(1, 2).contiguous()
    y = torch.from_numpy(f["labels"])
    fold = torch.from_numpy(f["split"])
    model = nn.Sequential(
        nn.Conv1d(24, 32, 3, padding=1),
        nn.BatchNorm1d(32),
        nn.ReLU(),
        nn.MaxPool1d(2),
        nn.Conv1d(32, 32, 3, padding=1),
        nn.BatchNorm1d(32),
        nn.ReLU(),
        nn.MaxPool1d(2),
        nn.Conv1d(32, 32, 3, padding=1),
        nn.BatchNorm1d(32),
        nn.ReLU(),
        nn.MaxPool1d(2),
        nn.Flatten(),
        nn.Dropout(0.16),
        nn.Linear(128, 32),
        nn.ReLU(),
        nn.Linear(32, 3),
    )
    optimizer = torch.optim.AdamW(model.parameters(), lr=0.003, weight_decay=0.015)
    train = torch.where(fold < 8)[0]

    def report(group, threshold):
        mask = fold == group
        with torch.no_grad():
            p = model(x[mask]).softmax(1)
            score, guess = p.max(1)
            votes = torch.where(score >= threshold, guess, 0)
            m = torch.bincount(3 * y[mask] + votes, minlength=9).reshape(3, 3)
            return m.tolist()

    best = -1
    for epoch in range(28):
        if epoch in (14, 22):
            optimizer.param_groups[0]["lr"] *= 0.35
        model.train()
        for ix in train[torch.randperm(len(train))].split(128):
            batch = x[ix]
            batch = batch + torch.randn((len(ix), 24, 1)) * 0.22 + torch.randn_like(batch) * 0.13
            logits = model(batch)
            loss = nn.functional.cross_entropy(logits, y[ix])
            optimizer.zero_grad()
            loss.backward()
            optimizer.step()
        model.eval()
        m = report(8, 0.97)
        qual = m[1][1] + m[2][2] - 5 * (m[1][2] + m[2][1] + m[0][1] + m[0][2])
        if qual > best:
            best = qual
            torch.save(model.state_dict(), data / "best.pt")
        print("dev", epoch, m, flush=True)
    model.load_state_dict(torch.load(data / "best.pt", weights_only=True))
    import base64

    layers = []
    for i, layer in enumerate(model):
        if isinstance(layer, nn.Conv1d):
            layer = torch.nn.utils.fuse_conv_bn_eval(layer, model[i + 1])
            model[i], model[i + 1] = layer, nn.Identity()
        if not isinstance(layer, (nn.Conv1d, nn.Linear)):
            continue
        w = layer.weight.detach().numpy()
        scale = abs(w).max() / 127
        q = np.rint(w / scale).astype(np.int8)
        layer.weight.data.copy_(torch.from_numpy(q.astype(np.float32) * scale))
        layers.append([float(scale), layer.bias.detach().tolist(), base64.b64encode(q.tobytes()).decode()])
    (data / "votes.json").write_text(json.dumps(layers, separators=(",", ":")) + "\n")
    print("quantized model validation/test", report(8, 0.97), report(9, 0.97))


def fit():
    if not (data / "features3.npz").exists():
        features()
    train()


if __name__ == "__main__":
    steps = {"fetch": fetch, "synth": synth, "fit": fit}
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("step", choices=steps)
    data.mkdir(exist_ok=True, parents=True)
    steps[parser.parse_args().step]()
