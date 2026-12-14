"""Replay each active browser network with per-name gates."""
import ctypes as ct
from pathlib import Path
import numpy as np
from corpus import HOP
from frontend import RUNTIME, compile_c


class Game:
    def __init__(self, packs):
        self.engines = []
        self.names = []
        for i, data in enumerate(packs):
            # Each loaded module has its own signal history, just as in WASM.
            lib = compile_c(f"game{i}", [Path(__file__).with_suffix(".c"), RUNTIME/"wasm_bridge.c"] +
                            [RUNTIME/f"wake_word_{k}.c" for k in ("bundle", "dsp", "net", "tcn")])
            lib.ww_load_bundle.argtypes = [ct.c_char_p, ct.c_int]
            lib.ww_model_name.restype = ct.c_char_p
            lib.ww_set_independent.restype = None
            lib.play.argtypes = [ct.c_void_p, ct.c_int, ct.c_int, ct.c_void_p]
            count = lib.ww_load_bundle(data, len(data))
            if not 0 < count <= 32:
                raise ValueError("Invalid bundle")
            lib.ww_set_independent(1)
            names = [lib.ww_model_name(j).decode() for j in range(count)]
            if set(self.names) & set(names):
                raise ValueError("Overlapping game packs")
            self.names.extend(names)
            self.engines.append((lib, names))

    def events(self, audio, reset=True):
        x = np.ascontiguousarray(audio, dtype="<i2")
        mask = np.empty(len(x)//HOP, dtype=np.uint32)
        events = []
        for lib, names in self.engines:
            if not lib.play(x.ctypes.data, len(mask), int(reset), mask.ctypes.data):
                raise RuntimeError("Browser replay failed")
            for i in np.flatnonzero(mask):
                for j, name in enumerate(names):
                    if int(mask[i]) & (1 << j):
                        events.append(((int(i)+1)*0.02, name))
        return sorted(events, key=lambda item: item[0])
