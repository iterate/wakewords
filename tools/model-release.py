"""Export only checked IKWW2 packs and numeric tensors from the training lab.

Run from wakewords with the lab's Python: tools/model-release.py RUNS OUTPUT
where RUNS is a collection of public model runs, never a data directory.
"""
import hashlib
import io
import json
from pathlib import Path
import re
import struct
import subprocess
import sys
from zipfile import ZipFile, ZipInfo, ZIP_DEFLATED
import zlib

import numpy as np
import torch


def sha(data):
    return hashlib.sha256(data).hexdigest()


def export(runs, out):
    torch.set_num_threads(1)
    out.mkdir(parents=True, exist_ok=True)
    # Runs may be symlinked into a second worktree. Attribute the recipe to
    # the checked-out training code, never to the data volume.
    source = subprocess.check_output(["git", "-C", runs.absolute().parent.parent,
                                      "rev-parse", "HEAD"], text=True).strip()
    history = json.loads(Path("web/public/packs/history.json").read_text())
    live = Path("packs/iterate-pack.ikww").read_bytes()
    tag = "wakewords-ikww2-" + sha(live)[:12]
    url = "https://wakewords.iterate.com/api/open/networks"
    files = {}

    def add(name, contents):
        if name in files:
            raise ValueError(name)
        files[name] = contents

    for run in sorted(runs.iterdir()):
        if not run.is_dir() or run.is_symlink() or not re.fullmatch("[a-z][a-z0-9-]{1,52}", run.name):
            continue
        pack = run / "candidate.ikww"
        if pack.is_file() and not pack.is_symlink():
            data = pack.read_bytes()
            if (struct.unpack("<8sIIII8x", data[:32]) !=
                    (b"IKWW2\0\0\0", 2, 6, len(data), zlib.crc32(data[32:])) or
                    len(data) not in (110768, 220928, 253408)):
                raise ValueError(pack)
            add("packs/" + run.name + ".ikww", data)
        for net in ("net", "fp", "verifier"):
            path = run / (net + ".pt")
            if not path.is_file() or path.is_symlink():
                continue
            state = torch.load(path, weights_only=True, map_location="cpu")
            tensors = {}
            for key, value in state.items():
                if not re.fullmatch("[a-zA-Z0-9._]+", key) or not torch.is_tensor(value):
                    raise ValueError(path)
                array = value.detach().numpy()
                if array.dtype.kind not in "fiu" or not np.isfinite(array).all():
                    raise ValueError(key)
                tensors[key] = array
            stream = io.BytesIO()
            np.savez(stream, **tensors)
            with np.load(io.BytesIO(stream.getvalue()), allow_pickle=False) as check:
                assert all(np.array_equal(tensors[k], check[k]) for k in tensors)
            add(f"weights/{run.name}/{net}.npz", stream.getvalue())

    for entry in history["runs"]:
        assert sha(files[f"packs/{entry['name']}.ikww"]) == entry["sha256"]
    winner = history["runs"][-1]["name"]
    assert live == files[f"packs/{winner}.ikww"]
    verifier = json.loads((runs / winner / "verification.json").read_text())
    assert verifier["sha256"] == sha(live)
    pair = json.loads((runs / verifier["base"] / "pair.json").read_text())
    live_weights = [f"weights/{name}/net.npz" for name in pair] + [f"weights/{winner}/verifier.npz"]
    assert all(path in files for path in live_weights)
    inventory = {name: {"sha256": sha(b), "bytes": len(b)} for name, b in sorted(files.items())}
    manifest = dict(release=sha(live), source=source, tag=tag, download=url, license="MIT",
                    current=winner, weights=live_weights, files=inventory,
                    measured=[run["name"] for run in history["runs"]])
    add("LICENSE", Path("LICENSE").read_bytes())
    add("models.json", (json.dumps(manifest, indent=2) + "\n").encode())
    add("README.md", f"""# Wake word networks

The active detector is `packs/{winner}.ikww`. It combines {', '.join(live_weights)}.
Every other pack is an experiment. A pack includes quantized weights and decision settings.
See models.json for SHA-256 checksums and https://git.iterate.com/repos/kit/commit/{source} for the source revision.
The lab at https://git.iterate.com/repos/kit/tree/main/wakeword-lab
includes training code, the dataset recipes and the evaluation protocol.

Load the original numerical parameters without unpickling executable Python objects.

```python
import numpy as np
import torch
with np.load("{live_weights[0]}", allow_pickle=False) as tensors:
    state = {{name: torch.from_numpy(tensors[name]) for name in tensors.files}}
```

Each directory keeps the trained network (net), earlier floating point fit (fp) or second-stage
classifier (verifier) when available. Experiments can share a network and differ in calibration.
The public community data and later checkpoints are at https://wakewords.iterate.com/open
""".encode())
    archive = out / "wakewords-networks.zip"
    with ZipFile(archive, "w") as package:
        for name, data in sorted(files.items()):
            package.writestr(ZipInfo(name), data, compress_type=ZIP_DEFLATED, compresslevel=6)
    with ZipFile(archive) as package:
        assert package.testzip() is None
        assert all(sha(package.read(name)) == rec["sha256"] for name, rec in inventory.items())
    (out / "iterate-pack.ikww").write_bytes(live)
    manifest["archive"] = dict(name=archive.name, bytes=archive.stat().st_size, sha256=sha(archive.read_bytes()))
    # Only these content-addressed files are eligible for public distribution.
    destination = out / "networks"
    destination.mkdir(exist_ok=True)
    for name, asset in {**inventory, archive.name: manifest["archive"]}.items():
        payload = archive.read_bytes() if name == archive.name else files[name]
        (destination / (asset["sha256"] + Path(name).suffix)).write_bytes(payload)
    (out / "models.json").write_text(json.dumps(manifest, indent=2) + "\n")
    print(tag, len(inventory), "files", manifest["archive"])


if __name__ == "__main__":
    export(*map(Path, sys.argv[1:]))
