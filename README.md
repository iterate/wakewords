# iterate wake words

[Record a test](https://wakewords.iterate.com/studio?script=full-suite) · [Public feedback](https://wakewords.iterate.com/dashboard) · [Test all six on a phone](https://wakewords.iterate.com/?test=1) · [Download the starter pack](https://wakewords.iterate.com/packs/iterate-pack.ikww) · [Catalog and hashes](packs/index.json)

Pause for about a second, then say a phrase on its own or start a request with it. Try “Computer, set a timer for five minutes.” Say “We need to iterate on this” in conversation to check that the detector stays quiet. The page detects wake words locally. It does not execute commands.

| Say | IDs | Default route |
| --- | --- | --- |
| Computer · OK, Computer | `computer` · `ok_computer` | `/agents/computer` |
| Iterate · OK, Iterate | `iterate` · `ok_iterate` | `/agents/main` |
| Jeeves · OK, Jeeves | `jeeves` · `ok_jeeves` | `/agents/butler` |

## Testing and contributing from a phone

Open [wakewords.iterate.com](https://wakewords.iterate.com) and tap **Choose words**. Select one or more phrases and a test type. Tap **Try these words** to play, **Copy link** to send a URL, or **Share** where supported. Only those phrases run. Try [Iterate alone](https://wakewords.iterate.com/?test=1&words=iterate), [two commands](https://wakewords.iterate.com/?test=commands&words=iterate,ok_iterate) or [a false wake check](https://wakewords.iterate.com/?test=quiet&words=iterate). Quick links use `test=1`, `test=commands`, `test=quiet` or `test=free`. Add `&compare=1` for a guided comparison with the original versions where available.

Wait for the first prompt or the **Listening** indicator. Both tests start feeding the detector immediately and show that cue once the browser has received 200 ms of microphone audio. This helps it distinguish the start of a word from the room noise. If the microphone level stays very low, check the input your browser is using. If it says **Too loud**, move back a little. The level hints leave the audio unchanged. A phone call or a switch to another app can interrupt the microphone. If it stops, return to the page and start again. Clip sharing resets to off when the live microphone stops.

To compare both versions on the same microphone, open the [side-by-side test](https://wakewords.iterate.com/?test=1&compare=1). The previous detector uses the same five historical files as the benchmark. It did not have OK Computer. Both versions receive the same frames. Only the current version lights up the cards. **Review this test** lists the phrases each detector heard before your rating, up to four per prompt. These include accidental wakes during the prompt. Legacy results stay local and are included in a copied scorecard. A rating always refers to the current release. “Previous” means the original IKWW1 baseline throughout this test.

1. Open the [guided test](https://wakewords.iterate.com/?test=1) in Safari or Chrome. Tap **Try live with microphone** and grant microphone access. Detections and ratings appear automatically on the public dashboard. Audio stays on the device by default. Turn on **Share rated clips for training and model release** to donate recordings as you rate them.
2. Say the prompt once. If a phrase lights up, choose **Correct** or **Incorrect**. If the detector missed you or heard the wrong phrase, **Missed a word?** lets you select the intended phrase. **Skip** advances without sending audio.
3. Try [six short commands](https://wakewords.iterate.com/?test=commands). Read the whole line naturally and check that the right phrase lights up at the start. Mark an activation on a later word like “minutes” **Incorrect**. This records a false wake for the last phrase that lit up and moves to the next command. You can contribute this rating without audio.
4. Try [Check for false wakes](https://wakewords.iterate.com/?test=quiet). Read each sentence once. Choose **It stayed quiet** for a correct rejection, or **Report false wake** if you read the prompt and the detector fired.
5. After a test, stop the microphone and open **Review this test**. It lists the outcomes for this test alongside recent ratings from other tests in the same mode. **Copy results without audio** copies your own scorecard, including any comparison results and the short pack hash. A new test replaces this local summary.
6. **Share test** sends a link to the selected words and mode. For standard guided tests, a QR code is also available to open the same link on a nearby phone. For a longer collection, tap a phrase and choose **Record my voice**. These per-word campaigns include commands, different speaking styles, mid-sentence mentions and confusing words.
7. Expand **Community feedback** below the phrases for voluntary ratings of this pack. Reports cover both guided tests and free listening. They exclude prompted recording campaigns and comparison detections from old models. A voluntary success rate cannot establish accuracy on new speakers or false wakes per hour.

After turning on sharing you can open **Add test details**. Any English accent, microphone distance and background sound you select will accompany the clips you rate from then on. For Iterate and OK, Iterate, you can also say whether you use a clear first T or a quick tap. These entries are optional. Turning off sharing or stopping the microphone clears them. The public counts omit these details.

The live demo keeps a rolling buffer in memory. With sharing enabled, a rating or selecting a missed phrase sends up to 2.5 seconds of mono audio to iterate for improving the models, along with a random browser ID, the phrase, pack hash and available prompt and detection details. Stopping the microphone turns sharing off. On the separate invitation page, recording a prompt sends that clip. Avoid personal details or bystanders. Ordinary live listening sends no microphone audio. When a clip upload fails, you can retry or discard the local clip. The rating counts either way. Stop listening before leaving the page.

Turning on sharing clears the audio buffer for feedback. If you just spoke, say the prompt again. The permission covers training and evaluation and tells the contributor that resulting models may be published. Private Forge training stays in the browser. Its optional OpenAI word timing and sharing a correction are separate controls. Downloading a personal checkpoint does not send it anywhere.

## Invite testers and review sessions

Use [Studio](https://wakewords.iterate.com/studio) for a continuous recording, or select words on the [dashboard](https://wakewords.iterate.com/dashboard) and choose **Open test**, **Copy link** or the phone’s share action.

| Test | Invitation |
| --- | --- |
| One name | [Iterate](https://wakewords.iterate.com/studio?words=iterate&script=words) |
| Two commands | [Iterate and OK, Iterate](https://wakewords.iterate.com/studio?words=iterate,ok_iterate&script=commands) |
| Multiple words, free listening | [Computer, Iterate and Jeeves](https://wakewords.iterate.com/studio?words=computer,iterate,jeeves) |
| Six commands and three near misses | [Full script](https://wakewords.iterate.com/studio?script=full-suite) |
| Clear and tapped T | [Iterate pronunciation](https://wakewords.iterate.com/studio?script=british-t) |
| Follow two words on the dashboard | [Iterate results](https://wakewords.iterate.com/dashboard?words=iterate,ok_iterate) |

Use the six IDs above. `word`, `words` and the original `models` parameter accept comma-separated or repeated values. A selection restricts both the loaded pack and the prompts. Unknown words are skipped with a warning. An entirely unknown list does not open a microphone test. The original links starting with `/?script=` or `/?models=` still work. [Share](https://wakewords.iterate.com/studio#share) supports custom prompts, optional tags and QR codes for standard scripts. A link can be copied and logged. Keep private material out of tags and prompt text.

1. Tap **Start recording**. Wait one second. Read one line at a time. Use **Right** or **Wrong** when a card lights up. Tap a dark card to report a miss. On a negative prompt, mark **It stayed quiet** if appropriate. Moving on without an answer leaves a detection unrated.
2. Stop, play back the waveform and jump to a detection or prompt. Change a verdict, remove it, or add a missed phrase or correct silence using the playhead. [Sessions](https://wakewords.iterate.com/studio#sessions) lets you reopen, download and delete local takes. They are capped at five minutes each and autosaved in IndexedDB. If browser storage is blocked they can be lost on navigation. Live transcription is off by default. Turning it on sends utterances to OpenAI via iterate during the take.
3. Optionally review the **entire** take and check the permission box, then tap **Share full session**. This sends the 16 kHz WAV including background audio, timeline, optional transcript, tag, settings and a random browser ID. Include only people who agreed. The team can listen, train and evaluate and may release resulting models. A receipt confirms private storage. Retrying a lost response uses the same take. Deleting a local copy leaves any donated copy in place.

## Read the public feedback

The [dashboard](https://wakewords.iterate.com/dashboard) covers Quick Test and Studio for the current six-word release. Filter today, seven or thirty UTC days, the source, and default, subset or adjusted thresholds. Export the filtered counts as CSV. The page refreshes every 30 seconds while visible. Each recent session displays only day, mode, settings and per-word totals. The same tester can contribute more than once. Quick Test counts a fresh guide as a new run. Comparisons omit the current run and use the same source, mode and settings category. Different rooms and voices can make results vary.

- Success is (correct wakes + correct silence) / all explicit ratings. Unrated detections, skips and recording donations do not increase the denominator. If another phrase fires, the public event identifies the fired card and, when available, the intended word. A session appears once it has a rating.
- `POST /api/events/<release SHA-256>` accepts only a UTC day, two fresh random tokens (one test and one editable interaction), revision, source, mode, settings category, word, target and outcome. No persistent browser ID, cookie, name, free text, voice, transcript or recording identifier is needed. Retries use the same revision. The latest edit wins even if it arrives first. Retries are best effort with a bounded queue in memory. Disconnecting and closing the tab can lose an event.
- `GET /api/dashboard/<release SHA-256>` returns aggregate rows and session scores, without the tokens. A 10,000-change scan budget bounds dashboard requests. Partial results are flagged. The reporting window is separate from storage retention. Reports are self-submitted and unverified. The earlier scorecard endpoint and recording campaign totals are separate and are never added into these events.
- Voice contributions use a different path. A random browser ID groups donations from one browser into a stable training or evaluation cohort across all six words. It does not prove a unique speaker. Review the split before training. A public rating alone cannot become a training clip.

## Private training review

Use Node 22.18+ with R2 read credentials in `CLOUDFLARE_ACCOUNT_ID` and `CLOUDFLARE_API_TOKEN`. Keep the destination outside public assets and version control. The operator tool reads only submitted recordings. It never uploads recordings, starts training or promotes a checkpoint.

```sh
node tools/recordings.mjs --include-clips --destination "$PRIVATE_LAB/data/astra/human" --max-mib 256 --reserve-gib 72
```

This replaces the Kit snapshot command that used the retired public listing. `--include-clips` adds authenticated Quick Test donations for the six phrases. It checks clip identity, permission version, cohort, label and sample format. It also rebuilds all 63 possible combinations of the six current models and checks that the recorded fingerprint matches a combination that includes the rated word. Prompted invitations and unversioned recordings are skipped. Omit that option for Studio alone. The tool can also take `--input` pointing to a private folder of `.iwr` files. It revalidates consent, timelines, hashes, speaker cohorts and WAVs. It replays the full take through the shipped WASM with the selected heads before exporting bounded, explicitly labelled clips under `feedback/`. Mismatched or tuned sessions stay available as complete takes for separate review. The output includes a local, private HTML review page under `studio/`. Keep evaluation speakers held out. Review training candidates with Kit’s `wakeword-lab/review.py` before deciding which clips to use.

Previous session URLs under `/api/sessions` are retired for reads and writes. To preserve historical recordings for private review, run `node tools/recordings.mjs --legacy --destination "$PRIVATE_LAB/data" --reserve-gib 72` with the same R2 credentials. This verifies or creates the original private `r2_sessions/<id>/` files. It leaves remote objects untouched, refuses to overwrite a different local file and never assigns the new release permission to old recordings. The old unauthenticated importer cannot fetch them.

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

The [invitation codes](web/public/invite) contain only public test URLs. Recreate a code with `qrencode -l Q -s 12 -m 4 -o web/public/invite/1-compare.png 'https://wakewords.iterate.com/?test=1&compare=1'` and verify with `zbarimg -q --raw web/public/invite/1-compare.png`. The modes are `1`, `commands` and `quiet`. Omit `-compare` from the filename and `&compare=1` from the URL for a single-version test. Studio codes use `studio-<script>.png` and `/studio?script=<script>` with `words`, `commands`, `full-suite`, `british-t`, `computer` or `jeeves`. The free-listening code opens `/studio`.

## License

[MIT](LICENSE)
