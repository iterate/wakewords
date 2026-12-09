"""Run end-to-end HAVPE ESP32-S3 chip simulation suite in esp32sim.

Executes the compiled Xtensa LX7 INT8 firmware (havpe-wakeword-sim.bin)
on real held-out clips from OpenAI Realtime, Gemini 2.5, Cloudflare Aura-2,
and real human YouTube audio, verifying live triggers, rejections, and exact
ESP32-S3 microsecond latency.
"""

from __future__ import annotations

import json
import re
import subprocess
import tempfile
from pathlib import Path

import numpy as np
import soundfile as sf

ROOT = Path(__file__).resolve().parent.parent
DATA_DIR = ROOT / "data"
RUNS_DIR = ROOT / "runs"
SIM_BUILD = ROOT / "esp32s3_havpe_sim" / "build"
ESP32SIM_BIN = Path.home() / ".iterate" / "esp32sim" / "target" / "release" / "esp32sim"
ESP32SIM_ROM = Path.home() / ".iterate" / "esp32sim" / "web" / "wasm" / "fw" / "esp32s3_rev0_rom.elf"

SAMPLE_RATE = 16000


def run_one_clip(wav_path: Path, label: str, expect_model: str | None) -> dict:
    audio, sr = sf.read(str(wav_path), dtype="float32")
    if audio.ndim > 1:
        audio = audio[:, 0]
    padded = np.concatenate(
        [np.zeros(int(0.6 * SAMPLE_RATE), dtype=np.float32), audio, np.zeros(int(0.6 * SAMPLE_RATE), dtype=np.float32)]
    )
    dur_s = len(padded) / float(SAMPLE_RATE)
    with tempfile.NamedTemporaryFile(suffix=".wav", delete=False) as tf:
        tmp = Path(tf.name)
    sf.write(str(tmp), np.clip(padded, -1.0, 1.0), SAMPLE_RATE, subtype="PCM_16")
    try:
        cmd = [
            str(ESP32SIM_BIN),
            "--chip", "s3",
            "--boot", "rom",
            "--rom", str(ESP32SIM_ROM),
            "--bootloader", str(SIM_BUILD / "bootloader" / "bootloader.bin"),
            "--ptable", str(SIM_BUILD / "partition_table" / "partition-table.bin"),
            "--app", str(SIM_BUILD / "havpe-wakeword-sim.bin"),
            "--flash-mb", "16",
            "--psram-mb", "8",
            "--board", "none",
            "--mic-wav", str(tmp),
            "--console", "uart0",
            "--max-seconds", str(max(4, int(dur_s + 2.0))),
            "--timeout", "25s",
            "--no-dump",
        ]
        res = subprocess.run(cmd, capture_output=True, text=True, timeout=30)
        log = (res.stdout or "") + "\n" + (res.stderr or "")
        events = []
        stats = {}
        for ln in log.splitlines():
            if "WAKE_EVENT" in ln:
                m = re.search(r"model=(\S+)\s+frame=(\d+)\s+time_ms=(\d+)\s+prob=([0-9.]+)\s+smooth=([0-9.]+)", ln)
                if m:
                    events.append(
                        {
                            "model": m.group(1),
                            "frame": int(m.group(2)),
                            "time_ms": int(m.group(3)),
                            "prob": float(m.group(4)),
                            "smooth": float(m.group(5)),
                        }
                    )
            elif "SIM_STATS" in ln:
                m = re.search(r"avg_dsp_us=(\d+)\s+avg_nn\d*_us=(\d+)\s+max_us=(\d+)", ln)
                if m:
                    stats = {
                        "avg_dsp_us": int(m.group(1)),
                        "avg_nn_us": int(m.group(2)),
                        "max_us": int(m.group(3)),
                    }
        fired_models = sorted({e["model"] for e in events})
        if expect_model is None:
            passed = len(fired_models) == 0
        else:
            passed = expect_model in fired_models
        return {
            "label": label,
            "clip": str(wav_path.relative_to(DATA_DIR)),
            "expect": expect_model or "none",
            "fired": fired_models,
            "events": events,
            "stats": stats,
            "passed": passed,
        }
    finally:
        tmp.unlink(missing_ok=True)


def main() -> None:
    cases = [
        (
            "OpenAI Realtime: command-start 'Iterate, ...'",
            sorted((DATA_DIR / "audio/openai_realtime/pos_iterate_cmd").glob("*.wav"))[0],
            "iterate",
        ),
        (
            "Gemini 2.5 TTS: command-start 'Iterate, ...'",
            sorted((DATA_DIR / "audio/gemini_tts/pos_iterate_cmd").glob("Umbriel_*.wav"))[0],
            "iterate",
        ),
        (
            "OpenAI Realtime: 'Okay, iterate, ...'",
            sorted((DATA_DIR / "audio/openai_realtime/pos_ok_iterate_cmd").glob("*.wav"))[0],
            "ok_iterate",
        ),
        (
            "Gemini 2.5 TTS: 'Okay, iterate, ...'",
            sorted((DATA_DIR / "audio/gemini_tts/pos_ok_iterate_cmd").glob("Algieba_*.wav"))[0],
            "ok_iterate",
        ),
        (
            "OpenAI Realtime: mid-sentence 'iterate' (MUST REJECT)",
            sorted((DATA_DIR / "audio/openai_realtime/neg_mid_sentence_iterate").glob("*.wav"))[0],
            None,
        ),
        (
            "Real YouTube human: mid-sentence 'iterate' (MUST REJECT)",
            sorted((DATA_DIR / "audio/youtube/neg_mid_sentence_iterate").glob("*.wav"))[0],
            None,
        ),
        (
            "OpenAI Realtime: 'Jeeves, ...'",
            sorted((DATA_DIR / "audio/jeeves_realtime/pos_jeeves_cmd").glob("*.wav"))[0],
            "jeeves",
        ),
        (
            "OpenAI Realtime: 'Okay, Jeeves, ...'",
            sorted((DATA_DIR / "audio/jeeves_realtime/pos_ok_jeeves_cmd").glob("*.wav"))[0],
            "ok_jeeves",
        ),
    ]

    results = []
    for label, wav, expect in cases:
        r = run_one_clip(wav, label, expect)
        results.append(r)
        status = "PASS" if r["passed"] else "FAIL"
        print(f"[{status}] {label}: expect={r['expect']} fired={r['fired']} stats={r['stats']}", flush=True)

    dsp_vals = [r["stats"]["avg_dsp_us"] for r in results if r["stats"]]
    nn_vals = [r["stats"]["avg_nn_us"] for r in results if r["stats"]]
    max_vals = [r["stats"]["max_us"] for r in results if r["stats"]]
    bench = {
        "chip": "ESP32-S3 (HAVPE 240MHz / 8MB Octal PSRAM / 16MB Flash)",
        "avg_dsp_us": int(np.mean(dsp_vals)) if dsp_vals else 0,
        "avg_nn2_us": int(np.mean(nn_vals)) if nn_vals else 0,
        "max_us": max(max_vals) if max_vals else 0,
        "ram_bytes": 932 + 4 * 4732,
        "passed": sum(1 for r in results if r["passed"]),
        "total": len(results),
        "cases": results,
    }
    (RUNS_DIR / "esp32s3_sim_benchmark.json").write_text(json.dumps(bench, indent=2), encoding="utf-8")
    print(f"\nESP32-S3 HAVPE Simulation Suite: {bench['passed']}/{bench['total']} PASSED", flush=True)


if __name__ == "__main__":
    main()
