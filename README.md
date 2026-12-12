# iterate wake words

[Try the microphone](https://wakewords.iterate.com/) · [Test all six on a phone](https://wakewords.iterate.com/?test=1) · [Download the starter pack](https://wakewords.iterate.com/packs/iterate-pack.ikww) · [Catalog and hashes](packs/index.json)

Pause for about a second, then say a phrase on its own or start a request with it. Try “Computer, set a timer for five minutes.” Say “We need to iterate on this” in conversation to check that the detector stays quiet. The page detects wake words locally. It does not execute commands.

| Say | IDs | Default route |
| --- | --- | --- |
| Computer · OK, Computer | `computer` · `ok_computer` | `/agents/computer` |
| Iterate · OK, Iterate | `iterate` · `ok_iterate` | `/agents/main` |
| Jeeves · OK, Jeeves | `jeeves` · `ok_jeeves` | `/agents/butler` |

## Testing and contributing from a phone

If the microphone level stays very low, check the input your browser is using. If it says **Too loud**, move back a little. The level hints leave the audio unchanged. A phone call or a switch to another app can interrupt the microphone. If it stops, return to the page and start again. Clip sharing resets to off when the live microphone stops.

To compare both versions on the same microphone, open the [side-by-side test](https://wakewords.iterate.com/?test=1&compare=1). The previous detector uses the same five historical files as the benchmark. It did not have OK Computer. Both versions receive the same frames. Only the current version lights up the cards. **Review this test** lists the phrases each detector heard before your rating, up to four per prompt. These include accidental wakes during the prompt. Legacy results stay local and are included in a copied scorecard. A rating always refers to the current release. “Previous” means the original IKWW1 baseline throughout this test.

1. Open the [guided test](https://wakewords.iterate.com/?test=1) in Safari or Chrome. Tap **Try live with microphone** and grant microphone access. Scores stay on your device by default. Turn on **Share rated clips for training** to contribute recordings as you rate them.
2. Say the prompt once. If a phrase lights up, choose **Correct** or **Incorrect**. If the detector missed you or heard the wrong phrase, **Missed a word?** lets you select the intended phrase. **Skip** advances without sending audio.
3. Try [six short commands](https://wakewords.iterate.com/?test=commands). Read the whole line naturally and check that the right phrase lights up at the start. Mark an activation on a later word like “minutes” **Incorrect**. This records a false wake for the last phrase that lit up and moves to the next command. You can contribute this rating without audio.
4. Try [Check for false wakes](https://wakewords.iterate.com/?test=quiet). Read each sentence once. Choose **It stayed quiet** for a correct rejection, or **Report false wake** if you read the prompt and the detector fired.
5. After a test, stop the microphone and open **Review this test**. **Send ratings without audio** contributes your unsent prompt ratings to the community counts. It excludes skips and ratings already submitted with clips. **Copy results without audio** copies your own scorecard, including any comparison results and the short pack hash. A new test replaces this local summary.
6. Use **Share test** or **Show test QR code** to invite someone else. Both preserve the test type and comparison option. For a longer collection, tap a phrase and choose **Record my voice**. These per-word campaigns include commands, different speaking styles, mid-sentence mentions and confusing words.
7. Expand **Community feedback** below the phrases for voluntary ratings of this pack. Reports cover both guided tests and free listening. They exclude private scores and prompted recordings. They cannot establish an accuracy percentage or a rate per hour.

After turning on sharing you can open **Add test details**. Any English accent, microphone distance and background sound you select will accompany the clips you rate from then on. For Iterate and OK, Iterate, you can also say whether you use a clear first T or a quick tap. These entries are optional. Turning off sharing or stopping the microphone clears them. The public counts omit these details.

The live demo keeps a rolling buffer in memory. With sharing enabled, a rating or selecting a missed phrase sends up to 2.5 seconds of mono audio to iterate for improving the models, along with a random browser ID, the phrase, pack hash and available prompt and detection details. Stopping the microphone turns sharing off. On the separate invitation page, recording a prompt sends that clip. Avoid personal details or bystanders. Ordinary live listening sends no microphone audio. A failed rating upload can be retried or discarded. Stop listening before leaving the page.

Turning on sharing clears the audio buffer for feedback. If you just spoke, say the prompt again. The separate **Send ratings without audio** button sends the test type, prompt numbers, phrases, outcomes, model hash and a random identifier for that test. Retrying sends the same identifier. There is no audio, browser identifier, free text, optional detail or historical comparison in this submission. It cannot be used to train the detector.

**Community feedback** combines ratings with and without clips for this release. Campaigns count clip ratings only. They are voluntary reports with an unknown denominator. Prompted training clips and legacy submissions without a model fingerprint are excluded from those tallies. New browser IDs have one stable train/evaluation assignment across the six words. A browser ID cannot identify which person was speaking.

## What runs

[IKWW2](runtime/wake_word_bundle.h) is a portable little-endian model bundle. [`iterate-pack.ikww`](packs/iterate-pack.ikww) is **253,408 bytes** including its 32-byte header, two shared INT8 networks of 109,536 bytes each, a 32,480-byte shared verifier and six 304-byte heads. A 251,888-byte single-phrase file includes the same two networks and one head. Use the aggregate when listening for all six.

- Input is mono PCM16 at 16 kHz. The web capture path uses an AudioWorklet with a stateful 64-tap antialiasing resampler and a fallback for older WebViews. Each frame advances 320 samples.
- [The DSP](runtime/wake_word_dsp.c) applies pre-emphasis, a 512-point Hann FFT and a 40-band mel filterbank. Spectral shape after gain normalization and changes relative to recent per-band power form the 80 int8 inputs.
- [The classifier](runtime/wake_word_net.c) runs two independent fits. Each has nine causal residual blocks, 96 channels and a 113-frame receptive field. Relative level checks over 460 ms and 1.02 s reduce scores during ongoing speech. A clear short gap or a steady noise floor can restore part of the score. The pack stores the profile for each phrase.
- When the recent noise level is stable, the classifier also considers a version of the features with less background energy. Both versions use the same FFT and model weights. The program averages the two Q16 network outputs for each version, takes the higher score and applies the trailing mean for the word. The highest qualifying score proposes one route.
- A second network checks 400 ms of unfiltered features around the proposal. It can accept, suppress or wait for up to five more 20 ms frames before deciding. This helps with words such as “iterated” that start with a complete wake word. Plurals can still fire. An 800 ms shared cooldown starts at the proposal. Use the returned event to decide when to wake. The displayed scores alone cannot show a veto.
- IKWW1 remains readable. Other published phrases such as [OK tldraw](packs/ok_tldraw.ikww) still use that format. Old files for the replaced words are under [legacy](web/public/legacy/). The historical C arrays in `headers/` are also V1. Embed the binary under `packs/` for a new device. Forge and per-word training produce legacy checkpoints for comparison. They cannot replace the joint release.

## Integrate

Read [packs/index.json](packs/index.json) for the HTTPS URL, SHA-256, CRC, length, routes and smoothing settings. **Upgrade to firmware that supports the shared verifier before installing this pack.** Earlier IKWW2 readers will reject the new length. The updated reader still accepts IKWW1 and [the first IKWW2 packs](https://github.com/iterate/wakewords/tree/cb75df07e82dd100f6e8f616f368e4b015467b86/packs). The `verification_group` field in the catalog identifies the verification output. Reordering heads preserves their original group. Use a matching Kit custom-engine build to call `wakeWord.update({url, sha256})`. A true reply acknowledges scheduling. The device verifies the downloaded bytes before switching. A compatible model partition supports persistent memory-mapped updates. The stock Voice PE layout uses a temporary PSRAM overlay until reboot. Check the partition table and engine on your specific device.

For this revision, the shared pack update arguments are

```json
{
  "url": "https://wakewords.iterate.com/packs/iterate-pack.ikww",
  "sha256": "128363755a378de29d2f8563a13b22b974daa5f14887dc6c4ffab979ce52f65d"
}
```

The live URL follows the most recent release. A later pack served from that URL will fail the older hash check. Always pair the catalog entry with the firmware and model version you mean to run.

For C99, compile the DSP, bundle parser, shared network and legacy TCN with `-ffp-contract=off` as in [the native harness](test/native.sh). Parse the bundle once with `iterate_kit_ww_bundle_parse` and keep its byte storage alive. Zero a `struct ikww2_state` on start, discontinuity or pack replacement. Pass each full hop to `ikww2_step` with all the heads and a score array. It returns the chosen index or −1. Each Q16 probability or mean is the integer score divided by 65,536. [The WASM bridge](runtime/wasm_bridge.c) also handles partial hops and IKWW1.

## Evidence

See [release measurements](BENCHMARK.md) and the [machine-readable results](packs/benchmark.json) for the exact tested SHA-256, positive trials, confusables, recording conditions, timing and streaming counts. Real recordings, generated voices and concatenated words answer different questions. Always try your own accent, microphone and distance.

## Rebuild and check

```sh
npm ci
./runtime/build_wasm.sh
./runtime/build_trainer_wasm.sh
npm test
npm run test:e2e
npm run harness:native -- test/fixtures/iterate.wav --json
```

WASM builds require Emscripten. Node tests cover the shipped runtime, native C parity, bundle assembly, corruption, partial frames, resampling and a disposable local Worker/R2 bucket. Set `CHROMIUM_PATH` and `WEBKIT_PATH` if needed. The browser tests use synthetic microphone input and intercept feedback submissions. Check that all cases ran and none were skipped. Set `WAKEWORDS_URL=https://wakewords.iterate.com` to test the deployed site.

Training, over-the-air tests, speaker separation, calibration and ESP32-S3 simulator checks live in Kit under `wakeword-lab/`. The [fixtures](test/fixtures/README.md) have their own provenance. This repository contains the runtime, release artifacts, site and regression tests.

After deployment, `npm run verify:live` verifies the live pages, microphone modules, WASM, downloadable bundles, benchmark and six campaign endpoints against the local release. It is read-only.

The [six invitation codes](web/public/invite) contain only public test URLs. Recreate a code with `qrencode -l Q -s 12 -m 4 -o web/public/invite/1-compare.png 'https://wakewords.iterate.com/?test=1&compare=1'` and verify with `zbarimg -q --raw web/public/invite/1-compare.png`. The modes are `1`, `commands` and `quiet`. Omit `-compare` from the filename and `&compare=1` from the URL for a single-version test.

## License

[MIT](LICENSE)
