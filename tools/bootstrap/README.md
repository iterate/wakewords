# Train a new wake word

A small shared network reads 20 ms of audio at a time. Each name has a separate output, threshold and time window. A usable detector has to hear a name in a command while ignoring conversation, sound-alikes and mentions in the middle of a sentence.

See [the experiment](/web/public/bootstrap.md), [the agent skill](/web/public/skills/bootstrap-wake-word/SKILL.md) and [the ongoing training policy](/web/public/training.md). The website publishes trained weights and evaluation reports. IKWW2 is the deployed quantized format. A fit’s NPZ file contains its numeric parameter tensors and loads with `numpy.load(path, allow_pickle=False)`. This directory provides the recipe for the first network. Subsequent agent runs work on contributed clips and record their own costs and outcomes.

## Set up

Start in the root of this repository on macOS or Linux. Install a C99 compiler, Python 3.12, FFmpeg, Node.js and curl. The [Kit lab at 913c154](https://git.iterate.com/repos/kit/commit/913c1541216e1abc0d46f3c3e4105e506482518c) provides the mixer, network, calibrator and benchmark. The browser and training share the C detector in `runtime/`.

```sh
export WW="$PWD"
export WAKE_WORK="$HOME/wake-training/experiment"
export WAKE_RESERVE_GIB=65
export OPENBLAS_NUM_THREADS=1 OMP_NUM_THREADS=1 VECLIB_MAXIMUM_THREADS=1 MKL_NUM_THREADS=1
mkdir -p "$WAKE_WORK"
git clone https://git.iterate.com/repos/kit "$HOME/wake-training/kit"
git -C "$HOME/wake-training/kit" checkout --detach 913c1541216e1abc0d46f3c3e4105e506482518c
export WAKE_LAB="$HOME/wake-training/kit/wakeword-lab"
python3.12 -m venv "$HOME/wake-training/env"
. "$HOME/wake-training/env/bin/activate"
python -m pip install -r "$WAKE_LAB/requirements.txt"
```

Check your free space and the licenses of any inputs you use. Cache the large source archives outside the website. For the full conversation and music mixes follow the lab’s [public input instructions](https://git.iterate.com/repos/kit/tree/main/wakeword-lab) including the MUSAN selection. CPU-only Linux machines need the matching CPU distribution of PyTorch.

```sh
cd "$WAKE_LAB"
python sources.py train-clean-100 dev-clean dev-other test-clean test-other acoustic
python sources.py broadcasts houston arguments
python -c 'import synthesize; synthesize.download()'
cd "$WW"
boot() { python tools/bootstrap/bootstrap.py "$@"; }
```

## Create a voice bank

For your own experiment, copy [names.json](names.json) to a separate JSON file and pass `--spec path/to/words.json` on **each** step. Choose one to sixteen lowercase ASCII identifiers. The order fixes the class indices. Include alternative IPA pronunciations, similar words for training in `near`, and distinct evaluation phrases in `probe`. Use [pronunciations.json](pronunciations.json) as a template for optional matched comparisons. A changed base specification or pronunciation overlay needs a new work area.

```sh
boot synth
boot variants --forms tools/bootstrap/pronunciations.json
boot audit
```

These steps use local Piper voices. Use `synth --limit 2` for a quick smoke test. Run without the limit to complete the remaining shards. For a new name, omit `variants` if you have no matched forms. Keep the same work directory to resume. The local storage includes PCM audio, phonemes, timing and split labels. Keep it out of the public repository.

The following optional steps broaden the voice set. `edge` and `gemini` send synthetic lines to speech services. The latter requires `GEMINI_API_KEY` in the process environment, consumes paid tokens and stops near its cumulative budget. The receipt log includes retries and discarded generations. Check the current provider prices before running. `independent` holds a separate Kokoro voice family for a final diagnostic. No ElevenLabs key or household recordings are used.

```sh
boot edge
boot gemini --budget-usd 1.50
boot independent
boot audit
```

Whole speakers stay in one split. The command lists and near misses differ across splits. Pairs share speaker, command, pace and acoustic condition. The browser fixture voice is omitted from primary scores. Do not enable the lab’s `--across-voices` option on this experiment. It would expose the separate diagnostic voices during training.

## Fit and choose on development data

Here is a short standalone run. For a smaller cache omit `--music --conversations` and the corresponding optional source steps. The complete experiments use larger batches of precomputed mixtures, stretch and vocal tract perturbations, and a final quantization-aware pass. Use `--device cpu` on hosts without MPS. Model weights are not expected to be bit-identical across accelerators or refreshed speech services.

```sh
boot mix examples --count 32768 --seed 121401 --music --conversations
boot train first --samples examples --warp --tempo --window-loss .36 --delay 1 --epochs 10 --qat 3 --device cpu --seed 343
boot calibrate first --onset --adaptive --budget .24 --minimum .22 --penalty 1.12
boot report first --split dev --streams dev-clean dev-other arguments
boot report first --split dev --stress
boot mine first --each 1800 --sources train-clean-100 houston
```

Use `--mined first` on a later fit to include the hardest training-only background segments. Evaluate in the same way. Keep all fits and failed attempts in `stages.jsonl`. The cost ledger shares fit time equally between the names trained in that fit. Caches are counted once.

## Freeze before testing

Run both development reports for every export. Then run `freeze.py` once with all candidate names. It checks that the inputs match, rejects packs with more than 0.25 background activations per hour and ranks the survivors. For each word, average the timely hit rate and the correct rejection rate. Average those scores over the words. The clean and simulated-room trials together carry 75% of the decision, and the +6 dB signal-to-noise check carries 25%. Fewer background activations break a tie. We also measure quiet playback at −36 dB, for diagnosis only.

If no export passes, stop before opening the test split. Improve the fit on training and development data. The record contains every candidate digest and the time we chose the release. The reporting command checks the digest before reading test data. Reserve the separate `independent` evaluation for experiments with the Kokoro bank. Once you inspect a test set, keep it out of future selection decisions.

```sh
python tools/bootstrap/freeze.py --runs "$WAKE_WORK/runs" --out "$WAKE_WORK/choice.json" first
digest=$(python -c 'import json,sys;print(json.load(open(sys.argv[1]))["release"])' "$WAKE_WORK/choice.json")
boot report first --split test --sha256 "$digest"
boot report first --split independent --sha256 "$digest"
```

For the seven-name experiment, check the same audio with the original three names loaded. The game uses a separate cooldown per name. It can return multiple results during one utterance.

```sh
node tools/bootstrap/companion.mjs "$WAKE_WORK/trio.ikww"
boot report first --split test --game "$WAKE_WORK/trio.ikww" --sha256 "$digest"
```

### Replaying the seven-name decision

The [training log](https://wakewords.iterate.com/packs/bootstrap/69e7f919a11a900bb01d81418e202fc32ddc1dd92494adc435f7249eb182c06c-log.json) records the real arguments of every stage. We first trained *Itty*, then six names, then added *Garple*. `sprout` inherited a seventh output via `extend`. `orbit` and `focus` started afresh. `steady` continued from `focus` using matched pronunciations. `chime` combines `orbit` and `steady`. The calibration step selected thresholds on development audio. No additional experiment was chosen after test results came in.

You can reproduce the selection without generating any speech. Run this from a checkout containing the published data.

```sh
python tools/bootstrap/freeze.py --verify web/public/packs/bootstrap/*-selection.json
```

The result must be `chime` with SHA-256 `69e7f919a11a900bb01d81418e202fc32ddc1dd92494adc435f7249eb182c06c`. The four points on each new score chart are `sprout`, `orbit`, `focus` and `chime`, tested on identical clips. See the public log for the command order and mix settings. The speech services can return different audio on a new run.

## Publish a reviewed experiment

The site packaging commands below target the checked-in vocabulary. They write the website’s catalog and local public assets. Use a separate checkout to experiment with a different vocabulary, and update its practice lines and tests before publication.

```sh
node tools/bootstrap/publish.mjs "$WAKE_WORK/runs" first
python tools/bootstrap/receipts.py --choice "$WAKE_WORK/choice.json" --log "$WAKE_WORK" --runs "$WAKE_WORK/runs" --manifests "$WAKE_WORK/data" first
npm ci
npm run build
npm test
```

Supply checkpoint names in export order with the chosen weights last. `publish.mjs` verifies the held-out audio fingerprint, denominators, word order, digest and pack round trip. For a distributed run, give `receipts.py` one `--log` per work area and point `--manifests` to the combined `synth/` and `variety/` metadata. It rejects missing speech receipts and overlapping speakers. Public logs contain timestamps, settings, numeric usage and synthetic voice names. They omit audio, provider keys and input text. See the [public runs](https://wakewords.iterate.com/runs?word=pibler).
