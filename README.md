# iterate Wake Words

Open-source **INT8 streaming wake-word library**, zero-dependency **C99 runtime** (ESP32-S3 + WebAssembly), portable **`.ikww` (`IKWW1`)** OTA bundle format, and 100% client-side live browser tester at **[wakewords.iterate.com](https://wakewords.iterate.com)**.

## Architecture
- **Shared DSP frontend** (`runtime/wake_word_dsp.c`): 16 kHz mono PCM16, pre-emphasis (0.97), 512-pt Hann FFT, 320-sample (20 ms) stride, 40 HTK log-mel bins (125–7500 Hz), causal EMA normalization (`~406 µs` on ESP32-S3, runs once per frame across all wake words).
- **64-channel Causal INT8 Streaming TCN** (`runtime/wake_word_tcn.c`): 5 dilated depthwise-separable residual blocks (`dilations=[1,2,4,8,8]`, 1.86 s receptive field so command-start wake words ignore the same word used mid-sentence).
  - **26.1 KB flash** & **6.3 KB RAM** per wake word (~0.97 ms / 20 ms frame on ESP32-S3).
  - Run **5–10 wake words simultaneously** on Satellite1 / Home Assistant Voice PE, each with its own `route_context` (e.g. `/agents/main`, `/agents/butler`, `/apps/tldraw`).
- **Portable `IKWW1` (`.ikww`) bundle** (`runtime/wake_word_bundle.c`): IEEE 802.3 CRC32 verified, zero-copy memory-mapped from the ESP32-S3 `model` flash partition (`0xA20000`), hot-reloadable over HTTPS OTA without rebooting.

## Included Wake-Word Packs (`packs/`)
| Pack | Route | Size | Highlights |
| :--- | :--- | :---: | :--- |
| `iterate-pack.ikww` | multi-route | 148.7 KB | All 5 wake words running simultaneously |
| `iterate.ikww` | `/agents/main` | ~30 KB | US + British `/t/` (93.7% `en-GB`), 98.8% mid-sentence rejection, 0.00 FA/hr |
| `ok_iterate.ikww` | `/agents/main` | ~30 KB | High-precision 2-word fallback (95.3% recall, 0.00 FA/hr) |
| `jeeves.ikww` | `/agents/butler` | ~30 KB | Butler persona (97.6% mid-sentence rejection) |
| `ok_jeeves.ikww` | `/agents/butler` | ~30 KB | Two-word butler fallback (98.8% recall) |
| `ok_tldraw.ikww` | `/apps/tldraw` | ~30 KB | `"Okay, T-L-draw"` (tee-el-draw), 99.1% recall, 100% mid-sentence rejection, 0.00 FA/hr |

## Quick Usage
- **Live Browser Tester (100% client-side WASM)**: [https://wakewords.iterate.com](https://wakewords.iterate.com)
- **Flash `.ikww` directly to an ESP32-S3 board (`model` partition `0xA20000`)**:
  ```sh
  curl -LO https://wakewords.iterate.com/packs/iterate-pack.ikww
  python -m esptool --chip esp32s3 -p <PORT> -b 460800 write-flash 0xA20000 iterate-pack.ikww
  ```
- **Rebuild the 30 KB WebAssembly runtime**:
  ```sh
  ./runtime/build_wasm.sh
  ```
- **Repo contents (weights + runtime only)**:
  - `packs/` — portable `.ikww` (`IKWW1`) OTA/flash bundles + `index.json`
  - `headers/` — C99 INT8 weight headers (`model_*.h`) for compiling directly into firmware
  - `runtime/` — pure C99 DSP + Streaming INT8 TCN + `IKWW1` parser (shared between ESP32-S3 and WASM)
  - `web/` — static Cloudflare Worker & 100% client-side WASM tester + custom `.ikww` pack builder (`wakewords.iterate.com`)

Training & active-learning scripts live separately in `wakeword-trainer` (so this repo stays tiny and focused on weights & runtime).

## Tests
- `npm test`: runs the fixture WAVs in `test/fixtures/` through the shipped browser code in Node (`wakeword.js` + `wakeword.wasm`, `events.js`, and `processors.js`, including the `AudioCaptureProcessor` resampler at 48 and 44.1 kHz). It checks that each wake word triggers only its own model, that the negatives stay silent, that forced heap growth changes nothing, and that the native C99 build matches the WASM.
- `npm run test:e2e`: plays the same fixtures as a fake microphone into headless Chromium and drives the real page (needs `npm install` and a Chromium binary; set `CHROMIUM_PATH` if it is not `/usr/bin/chromium`).
- `npm run harness:native -- clip.wav [--frames|--json]`: compiles the runtime natively and prints the peak `prob` and `smooth` per model for any 16 kHz mono PCM16 WAV (set `PACK=` to pick another `.ikww`).

## License
MIT
