# Wake-word test fixtures

16 kHz mono PCM16 WAVs used by `npm test` and `npm run test:e2e`.

| File | Phrase | Expected trigger |
| :--- | :--- | :--- |
| `iterate.wav` | "Iterate, stop." | `iterate` |
| `ok_iterate.wav` | "Okay, iterate." | `ok_iterate` |
| `jeeves.wav` | "Jeeves, dim the lights." | `jeeves` |
| `ok_jeeves.wav` | "Okay, Jeeves." | `ok_jeeves` |
| `ok_tldraw.wav` | "Okay, T L draw." | `ok_tldraw` |
| `neg_mid_sentence.wav` | "We need to iterate on this design before Friday." | nothing |

Synthesised with [Piper](https://github.com/rhasspy/piper) (MIT) using the `en_GB-cori-high` voice,
whose training data is public-domain LibriVox audio. That voice is not one of the training voices
listed in the trainer's data collection scripts, so these clips are held out from training.
Each clip was resampled to 16 kHz with soxr, trimmed, normalised to -26 dBFS RMS, and given
0.6 s of leading and 0.4 s of trailing digital silence, the same layout the trainer uses for calibration.
