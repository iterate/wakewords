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

The IKWW2 pack adds two 16 kHz PCM16 fixtures. Both use the Piper en_GB-cori-medium
voice held out for demos, rendered with the alignment output enabled and converted
to 16 kHz with a polyphase filter. They include a command tail and an explicit
check that “minutes” does not trigger again.

- `computer.wav` says “Computer set a timer for five minutes.”
- `ok_computer.wav` says “Okay, Computer set a timer for five minutes.”

The original OK tldraw fixture now tests the standalone IKWW1 path.
The Cori voices use [NVIDIA Hi-Fi TTS](https://www.openslr.org/109/), CC BY 4.0,
Bakhturina, Lavrukhin, Ginsburg and Zhang, Interspeech 2021.

The short post-wake replies `yay.wav` and `nay.wav` use the lab’s pinned Kokoro
1.0 `bm_george` development voice, separate from the training and test groups.
They are synthetic integration examples, resampled from 24 kHz and padded
with 160 ms before speech and 250 ms after.
