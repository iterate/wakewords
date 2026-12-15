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
python test/bootstrap-inputs.py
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
python tools/bootstrap/freeze.py --verify web/public/packs/bootstrap/69e7f919a11a900bb01d81418e202fc32ddc1dd92494adc435f7249eb182c06c-selection.json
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

### The Friends pack

Run the bootstrap steps in a fresh `WAKE_WORK` with `--spec tools/bootstrap/friends.json` on every stage. Keep the model order fixed. Run `audit` before mixing, including after you add voices. The reader removes any training contrast that starts with a target name or repeats a held-out probe. See `excludedNear` in the release log for the count per word. The speech bill still includes discarded requests.

[The six-word spec](friends.json) names *Sir*, *Mom*, *Oi*, *Clippy*, *Pickles* and *Alfred* in wire order. The [spoken reply tests](../../test/wakewords.test.mjs) also replay both the “Yes?” and “Bye” board clips through each detector bank at four levels with a delayed echo. The previous Alfred detector remains available as `packs/alfred.ikww`. Read `pack_url` from the catalog for the current IKWW2 export.

To replay the scoring decision without training, run `python tools/bootstrap/freeze.py --verify web/public/packs/bootstrap/b8680dc07e98adbadce1481f2ff73e7ac93e10b9af1abbb07fdf6985265e0971-selection.json`. The file contains the selection time, the exact model hashes and both development scores. It points only at local files in this checkout.

To repeat the training experiment, start from the [stage log](../../web/public/packs/bootstrap/b8680dc07e98adbadce1481f2ff73e7ac93e10b9af1abbb07fdf6985265e0971-log.json). Use the successful stages in dependency order. Provider voices can change, so use the published artifacts for a byte-for-byte check.

- Run `synth` for the six names. The original run used two partitions and reused matching *Mom* samples from an earlier attempt. The random seed depends on the speaker and name, so no previous cache is required.
- For the same Edge prompts, split `friends.json` after the first two entries and run `edge` in separate work directories for the two groups. Copy each `edge-*.jsonl` and its `.pcm` sibling into the main `data/synth` directory. Prefix the second group’s filenames with `four-`. Leave the speaker IDs in the files unchanged. Gemini and the independent check each used all six names together.
- The voice bank grew during the experiment. For a `mix` event with `--shards`, write `settings.synth` to the supplied filename, one entry per line. That limits the pool to the same files even after generation finishes. Run `mine` on the named training streams before a later fit reads the results.
- To repeat a calibration marked `--reuse`, run it without that flag to recompute the scores from the same weights. For the faster path, copy `calibration.npz` from the previous run of the same pair. The lab checks the model and detector settings before accepting the cache.

After freezing on development audio, evaluate each chronological export on the same test set. Replay the chosen export with the other two packs to catch cross-fires. Repeat `--game` in game order. The companion hashes in `game-test.json` identify the precise bytes.

```sh
node tools/bootstrap/companion.mjs "$WAKE_WORK/trio.ikww"
boot report "$chosen" --split test --sha256 "$digest" --game "$WAKE_WORK/trio.ikww" --game packs/names.ikww
boot report "$chosen" --split independent --sha256 "$digest"
node tools/bootstrap/publish.mjs "$WAKE_WORK/runs" --pack friends "$@"
python tools/bootstrap/receipts.py --pack friends --runs "$WAKE_WORK/runs" --manifests "$WAKE_WORK/data" \
  --choice "$WAKE_WORK/choice.json" --log "$WAKE_WORK" "$@"
```

Use the chronological checkpoint names as positional arguments, ending with the selected model. For distributed runs, give `receipts.py` one `--log` per work area. Keep the original packs’ benchmarks and receipts in the checkout when packaging a new group.

### Tuckle as a single detector

[Train *Tuckle*](https://wakewords.iterate.com/?test=mix&words=tuckle#mic) or replay the bootstrap with a fresh `WAKE_WORK`. We used local Piper voices, 40,960 mixes and a single MPS fit. The machine cost is unknown. No paid speech calls or volunteer clips went into this model. A CPU fit can replace `--device mps` with `--device cpu` and may produce different weights. Keep any extra experiments off the test sets.

```sh
tuckle() { boot --spec tools/bootstrap/tuckle.json "$@"; }
tuckle synth
tuckle audit
tuckle mix rooms --count 40960 --seed 121501 --music --conversations
tuckle train tuck --samples rooms --warp --tempo --window-loss .40 --delay 1 --epochs 15 --qat 4 --device mps --seed 1717
tuckle calibrate tuck --onset --adaptive --budget .20 --minimum .22 --penalty 1.12 --dialogue
tuckle report tuck --split dev --streams dev-clean dev-other arguments
tuckle report tuck --split dev --stress
python tools/bootstrap/freeze.py --runs "$WAKE_WORK/runs" --out "$WAKE_WORK/choice.json" tuck
digest=$(python -c 'import json,os; print(json.load(open(os.environ["WAKE_WORK"]+"/choice.json"))["release"])')
tuckle report tuck --split test --sha256 "$digest" --streams test-clean test-other linuxmatters
node tools/bootstrap/companion.mjs "$WAKE_WORK/trio.ikww"
tuckle report tuck --split test --sha256 "$digest" --game "$WAKE_WORK/trio.ikww" --game packs/names.ikww --game packs/friends.ikww --streams
tuckle independent
tuckle report tuck --split independent --sha256 "$digest"
node tools/bootstrap/publish.mjs "$WAKE_WORK/runs" --pack tuckle tuck
python tools/bootstrap/receipts.py --pack tuckle --choice "$WAKE_WORK/choice.json" --log "$WAKE_WORK" --runs "$WAKE_WORK/runs" --manifests "$WAKE_WORK/data" tuck
npm run build
node tools/runs-card.mjs tuckle
```

The empty `--streams` on the second replay keeps the multi-detector check on the matched clips. Background hours belong to the first replay only. One pack identifier serves as the file name and the name of its sole detector. For a distributed fit, pass one `--log` per work area and keep its matching run metadata.

### A second pass without changing the game

Run the first experiment above before adding voices. Its model, timestamp and held-out score stay fixed. This next pass tests filtering by itself, then retrains with a wider range of speech. The script uses the first 20 Gemini voices for training only. The speech step needs `GEMINI_API_KEY` and incurs charges. The $0.12 limit applies to the cumulative list-price estimate. Regenerated speech and hardware-dependent fits can differ.

```sh
tuckle gemini --budget-usd 0.12 --limit 20
tuckle audit
tuckle mine tuck --each 1400 --sources train-clean-100 houston
tuckle mix voices --count 61440 --seed 121502 --music --conversations
tuckle mix matched --count 24576 --seed 121503 --music --conversations --paired

# Control with exactly the same tensors as the current detector.
mkdir "$WAKE_WORK/runs/filtered"
cp "$WAKE_WORK/runs/tuck/net.pt" "$WAKE_WORK/runs/tuck/train.json" "$WAKE_WORK/runs/filtered/"
check_tuckle() {
  tuckle calibrate "$1" --onset --adaptive --denoise --dialogue --budget .20 --minimum .22 --penalty 1.12
  tuckle report "$1" --split dev --streams dev-clean dev-other arguments
  tuckle report "$1" --split dev --stress
}
check_tuckle filtered
tuckle train accent --samples voices --mined tuck --supplement matched --match .29 --init tuck \
  --warp --tempo --window-loss .26 --delay 1 --epochs 8 --qat 3 --lr .00068 --qat-lr .00018 --device mps --seed 1718
check_tuckle accent
choice="$WAKE_WORK/second-choice.json"
python tools/bootstrap/freeze.py --runs "$WAKE_WORK/runs" --out "$choice" tuck filtered accent
digest=$(node -p 'require(process.argv[1]).release' "$choice")
winner=$(node -p 'const c=require(process.argv[1]); c.models.find(m=>m.sha256===c.release).name' "$choice")
if [ "$winner" != tuck ]; then
  tuckle report "$winner" --split test --sha256 "$digest" --streams test-clean test-other linuxmatters
  tuckle report "$winner" --split test --sha256 "$digest" --game "$WAKE_WORK/trio.ikww" \
    --game packs/names.ikww --game packs/friends.ikww --streams
  tuckle report "$winner" --split independent --sha256 "$digest"
fi
python tools/bootstrap/receipts.py --pack tuckle --choice "$WAKE_WORK/choice.json" --comparison "$choice" \
  --log "$WAKE_WORK" --runs "$WAKE_WORK/runs" --manifests "$WAKE_WORK/data" tuck
```

The development score weights the clean and simulated-room benchmark three times as heavily as the stationary-noise check. Each benchmark averages call recall and the correct rejection rate. A candidate must also stay at or below 0.25 background wakes per hour. Compare on the same dev inputs, freeze a winner, then replay only a new winner on the original test audio. Those repeat tests are diagnostic. Keep the next independent evaluation separate.

For each subsequent experiment, append candidates to the list in `freeze.py` and save a **new** decision file. Pass all decisions to `receipts.py` in order, for example `--choice choice.json --comparison second-choice.json --comparison third-choice.json`. Replays stay tied to the decision that first included each detector. Published decisions and benchmark reports cannot be overwritten.

The last positional argument to `receipts.py` names the detector still in the game. A comparison publishes the experimental detectors, tensors and time-stamped measurements alongside it. Speech costs are cumulative at each export. Filtering reused the original fit, so it adds no fit time. Recompute this decision directly from the public files with `python tools/bootstrap/freeze.py --verify web/public/packs/bootstrap/939d12ce4e50df5f05976c0bb8be773fa1c841e2f8ce77b53059d3544e1ed207-comparison.json`.

### Practise the second sentence

For a detector that already hears the name in isolation, generate a training-only supplement. The mixer pairs a call with a mention or a soundalike. Both follow the same speaker’s earlier phrase with the same 180 to 980 ms gap. The earlier phrase can itself be a mention. Neither class gets a unique speaker or timing cue. Noise, room and microphone effects cover the entire exchange. Only the call receives a target at the aligned end of the name.

Reuse the speech from the second pass and keep its development and test speakers out. This command makes 12,288 pairs of log-mel feature windows. It adds no speech requests and needs about 271 MiB. The receipt identifies the mixer and the digest of the 24,576 ordered PCM hashes.

```sh
tuckle exchanges exchanges --pairs 12288 --seed 121504
```

Pass `--supplement exchanges` to the lab trainer to sample one quarter of each batch from this bank. Omit `--match` for this supplement. Its pairs compare a call with a contrast, while `--match` needs a clean and a noisy copy of the same utterance. Freeze by the usual development rule before any diagnostic test. Measure continuous speech separately using the [two-sentence replay](CONVERSATIONS.md).

### Calling a name after a greeting

[These replays](GREETINGS.md) show why “Yo, *Iterate*” is a hard example. Teach one detector to accept a direct call beginning with a short greeting and stay quiet on an ordinary mention. Keep bare calls in the main mix. Avoid relabeling every mention as a call or resetting the detector when speech pauses.

After `synth`, use the same spec and workspace. For example, to prepare *Tuckle* run

```sh
tuckle greetings hello --repeats 64 --copies 8 --seed 121505
```

For each of 18 starters the script chooses 64 training voices per name, reusing a voice only after that starter has cycled through the pool. Each voice makes two continuous Piper readings. A direct call gets a target at the end of the name. A mention or a similar sound gets no target. Half the pairs have a written comma. The renderer must find the exact name’s phonemes after the greeting before a positive can enter the mix. The same synthesizer speaks both parts in one pass. This keeps the rhythm of a real phrase. We leave “Psst” and “Yoo-hoo” out of this bank and reserve *Oi* for its own detector.

Each name adds 1,152 pairs, 2,304 readings and 18,432 training windows with independent changes in speed, level, room response, filtering and background sound. Allow 203 MiB per name. The receipt separates source readings from augmented windows and includes the ordered audio digest and code hash. Pass `--supplement hello` to `train` without `--match`. Keep the baseline, check both calls and mentions with the same lead-in, and measure false wakes during continuous speech before considering a change to the game.

### Hearing a name in conversation

Start the [three-name comparison](SITUATIONS.md) with a fresh `WAKE_WORK` and the same pinned lab. The historical six-name tests used different audio. The three-name baseline is a new training run. It does not change the model served to players.

```sh
trio() { python tools/bootstrap/bootstrap.py --spec tools/bootstrap/originals.json "$@"; }
for part in 0 1 2; do trio synth --parts 3 --part "$part"; done
trio audit
trio mix scenes --count 98304 --seed 121510 --music --conversations
trio greetings inside --turns --repeats 48 --copies 8 --seed 121511
trio train foundation --samples scenes --warp --window-loss .36 --delay 1 \
  --epochs 16 --qat 4 --device mps --seed 1881
trio calibrate foundation --onset --adaptive --denoise --dialogue --budget .20 --minimum .22 --penalty 1.12
trio report foundation --split dev --streams dev-clean dev-other arguments
trio report foundation --split dev --stress
```

The baseline uses only `scenes`. The next fit draws a quarter of each batch from `inside`. The [mixture rules](GREETINGS.md#names-inside-a-sentence) keep the caller’s cue within 1.92 seconds even when the audio is slowed down. The [invitation experiment](BOUNDARY.md) separately asks whether to accept every “Let’s get *Iterate*” opening. The game leaves that choice to the player.

Compare the two sets of weights both with and without attenuation after recent speech. *Foundation* and *Neutral* use the same weights. *Address* and *Pauses* share a second set. Each export gets its own thresholds and averaging widths. For a test that keeps those two settings fixed as well, run the [pause control](SITUATIONS.md).

```sh
recalibrate() {
  mkdir "$WAKE_WORK/runs/$2" || return
  for f in net.pt train.json; do
    ln "$WAKE_WORK/runs/$1/$f" "$WAKE_WORK/runs/$2/$f" || return
  done
}
score_trio() {
  detector=$1
  shift
  trio calibrate "$detector" "$@" --denoise --dialogue --budget .20 --minimum .22 --penalty 1.12 &&
  trio report "$detector" --split dev --streams dev-clean dev-other arguments &&
  trio report "$detector" --split dev --stress
}
recalibrate foundation neutral && score_trio neutral
trio train address --samples scenes --supplement inside --init foundation --warp \
  --window-loss .26 --delay 1 --epochs 10 --qat 4 --lr .0011 --qat-lr .00024 --device mps --seed 1882
score_trio address
recalibrate address pauses && score_trio pauses --onset --adaptive
```

The public stage log records training time, the speech sources, the counts of hard mixes and the training slot for each new fit. Only the website’s own queue needs a reservation. Anyone reproducing the experiments locally can run these commands without signing in.

### Testing “Let’s get *Iterate*”

Hold the starting weights, seed, batches per epoch and optimizer settings fixed. *Control* keeps the ordinary sentence supplement. *Invite* substitutes the [invitation pairs](BOUNDARY.md), one quarter of each batch. They include indirect requests, other mentions of the name and sound-alikes. Neither the “case” nor the “slide” recording is a training example. The two supplements have different sizes, so examples in the smaller one repeat more often.

```sh
trio greetings indirect --turns --invitations --repeats 128 --copies 8 --seed 121515
compare_invitation() {
  trio train "$1" --samples scenes --supplement "$2" --init address --warp \
    --window-loss .26 --delay 1 --epochs 5 --qat 3 --lr .00054 --qat-lr .00018 --device mps --seed 1899 &&
  score_trio "$1" --onset --adaptive &&
  recalibrate "$1" "$1-off" && score_trio "$1-off"
}
compare_invitation control inside
compare_invitation invite indirect
```

Check [timing on matched speech](BOUNDARY.md), [responses to direct calls and mentions](SITUATIONS.md) and continuous background audio separately. A detector that responds to every invitation can pass the first test while waking on mentions someone wanted it to ignore.
