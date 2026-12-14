"""Compose disjoint collections of names without copying or regenerating audio."""
import argparse
import hashlib
import json
import os
from pathlib import Path

from corpus import BASE, DATA, RUNS, WORDS


def source(path):
    return json.loads((path / "spec.json").read_text())


def attach(path, dest):
    # Only complete, immutable shards on this volume. Never replace an
    # existing file silently, since the shard ID also seeds acoustic scenes.
    dest.parent.mkdir(parents=True, exist_ok=True)
    try:
        os.link(path, dest)
    except FileExistsError:
        if not dest.samefile(path):
            raise ValueError(f"Conflicting shard {dest.name}")


def join(args):
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("folders", type=Path, nargs="+")
    opts = p.parse_args(args)
    seen = set()
    for folder in opts.folders:
        spec = source(folder)
        if seen.intersection(spec) or any(name not in BASE or
            dict(item, text=name.title(), route="/agents/"+name) != BASE[name] for name, item in spec.items()):
            raise ValueError("Each name must occur once and use the same pronunciation and contrasts")
        seen.update(spec)
        for group in ("synth", "variety"):
            for meta in sorted((folder / "data" / group).glob("*.jsonl")):
                if any(json.loads(line)["word"] not in spec for line in meta.read_text().splitlines()):
                    raise ValueError("Unexpected name in source shard")
                prefix = "" if folder == opts.folders[0] else next(iter(spec)) + "-"
                target = DATA / group / (prefix + meta.name)
                attach(meta.with_suffix(".pcm"), target.with_suffix(".pcm"))
                attach(meta, target)
        if (folder / "variants.sha256").exists():
            attach(folder / "variants.sha256", DATA.parent / "variants.sha256")
    if seen != set(WORDS):
        raise ValueError("Missing a collection of names")
    print("Joined", sorted(seen), flush=True)


def extend(args):
    """Transfer a trunk and trained heads, leaving appended names untrained."""
    import torch
    from model import Network

    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("previous", type=Path)
    p.add_argument("dest")
    p.add_argument("--seed", type=int, default=731)
    opts = p.parse_args(args)
    base = source(opts.previous.parent.parent)
    if list(base) != WORDS[:len(base)] or any(
        dict(item, text=name.title(), route="/agents/"+name) != BASE[name] for name,item in base.items()
    ):
        raise ValueError("Extension must preserve the existing head indices and definitions")
    checkpoint = opts.previous / "net.pt"
    previous = torch.load(checkpoint, map_location="cpu", weights_only=True)
    torch.manual_seed(opts.seed)
    net = Network()
    weights = net.state_dict()
    if weights.keys() != previous.keys():
        raise ValueError("Incompatible network")
    for name, tensor in weights.items():
        old = previous[name]
        target = tensor[:len(base)] if name.startswith("head.") else tensor
        if target.shape != old.shape:
            raise ValueError("Incompatible tensor")
        target.copy_(old)
    net.load_state_dict(weights)
    folder = RUNS / opts.dest
    folder.mkdir(parents=True, exist_ok=False)
    torch.save(net.state_dict(), folder / "net.pt")
    info = dict(source=hashlib.sha256(checkpoint.read_bytes()).hexdigest(), seed=opts.seed,
                transferred=list(base), new=WORDS[len(base):])
    (folder / "transfer.json").write_text(json.dumps(info,indent=2)+"\n")
    print(info, flush=True)
