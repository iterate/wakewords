# Community training results

## One detector at a time

15 December 2026 · [Training runs](https://wakewords.iterate.com/runs) · [Cost and volunteer time](https://wakewords.iterate.com/open?word=computer#costs)

We replayed **17 experimental networks and nine live detectors** one at a time. Each row compares the live single-word download with the indicated experiment on exactly the same synthetic audio. Lower is better. In eight of nine comparisons the live detector made fewer errors of both kinds. The experimental *Pickles* detector avoided nine false positives at the cost of 973 more misses. The game still uses the live models.

| Word and run | Training clips offered | Contributed minutes | Est. spend | False positives, live → run | False negatives, live → run |
| --- | ---: | ---: | ---: | ---: | ---: |
| [*Computer* · 7](https://wakewords.iterate.com/runs?word=computer&run=7&pack=128363755a37) | 12 | 3.70 | $0.3161 | 2.28% → 42.05% | 7.86% → 55.80% |
| [*Iterate* · 5](https://wakewords.iterate.com/runs?word=iterate&run=5&pack=128363755a37) | 10 | 2.75 | $0.2211 | 0.79% → 18.11% | 7.92% → 80.71% |
| [*Jeeves* · 4](https://wakewords.iterate.com/runs?word=jeeves&run=4&pack=128363755a37) | 8 | 2.35 | $0.2026 | 3.94% → 26.85% | 9.92% → 51.09% |
| [*Bifbof* · 2](https://wakewords.iterate.com/runs?word=bifbof&run=2&pack=128363755a37) | 4 | 0.19 | $0.1074 | 1.66% → 1.85% | 8.86% → 97.85% |
| [*Bimpse* · 1](https://wakewords.iterate.com/runs?word=bimpse&run=1&pack=128363755a37) | 2 | 0.16 | $0.0686 | 2.34% → 11.50% | 9.63% → 85.14% |
| [*Garple* · 2](https://wakewords.iterate.com/runs?word=garple&run=2&pack=128363755a37) | 3 | 0.33 | $0.1114 | 4.58% → 29.14% | 11.66% → 61.19% |
| [*Naptu* · 1](https://wakewords.iterate.com/runs?word=naptu&run=1&pack=128363755a37) | 3 | 0.11 | $0.0767 | 3.61% → 14.52% | 10.17% → 82.93% |
| [*Nooles* · 2](https://wakewords.iterate.com/runs?word=nooles&run=2&pack=128363755a37) | 4 | 0.49 | $0.1111 | 2.24% → 26.51% | 10.91% → 84.24% |
| [*Pickles* · 3](https://wakewords.iterate.com/runs?word=pickles&run=3&pack=128363755a37) | 2 | 0.20 | $0.1336 | 3.31% → 2.44% | 4.58% → 95.51% |

For example, *Computer* run 7 cut false positives from 740 to 534 out of 1,270 tricky negatives compared with run 5. Misses rose from 833 to 923 out of 1,654 calls. The live detector had 29 false positives and 130 misses. A detector that rarely wakes can look good on one measure, so inspect both.

The second *Nooles* fit used four training clips, up from three. It missed 16 fewer calls than the first fit but falsely woke 34 more times. The first *Garple* network trained on two calls and one negative. It missed 656 of 1,072 calls and falsely woke on 299 of 1,026 negatives. These fits need substantially more evidence before they could replace the models in the game.

The first *Pickles* detector from contributed clips missed 1,022 of 1,070 calls and woke on 25 of 1,026 negatives. The live detector missed 49 and woke on 34. One quiet call passed the audio review but fell below the trainer’s volume threshold. Run 3 doubled its level in memory for training. The public recording and evaluation audio stayed unchanged.

Each call must wake exactly once from 140 ms before to 150 ms after the name ends. The negatives include soundalikes and mentions in conversation. Each utterance plays clean and in a simulated room. The percentages describe those repeated trials. They cannot predict false wakes per hour in a home, and they do not measure performance on volunteers. The earlier six-detector test below also counts other words interrupting. Keep those scores separate.

The time and cost columns are cumulative through the model export. Minutes cover contributed recordings for that word, including unused parts. The same session can help several words. Spend includes the original speech estimate and the charges captured by the run ledger up to export. Later work and unpriced compute are excluded. Select **One detector** in the charts to explore every measured run. New releases appear in this comparison only after replay.

### Reproduce these counts

Use the [evaluation script](tools/standalone.py) with a prepared [Kit lab](https://git.iterate.com/repos/kit/tree/main/wakeword-lab) at [revision 913c154](https://git.iterate.com/repos/kit/commit/913c1541216e1abc0d46f3c3e4105e506482518c) and the [seven-name bank](tools/bootstrap/README.md). Set `WAKE_LAB` to that lab and `WAKE_WORK` to the matching seven-name workspace. The script downloads the pinned detector files, checks their hashes and verifies the complete trial fingerprint. It reads no volunteer audio. The first three isolated experiments must also reproduce the original per-detector results below.

```sh
python tools/standalone.py < web/public/packs/solo/starter.json > starter-check.json
cmp web/public/packs/solo/starter.json starter-check.json
python tools/standalone.py --spec tools/bootstrap/names.json < web/public/packs/solo/names.json > names-check.json
cmp web/public/packs/solo/names.json names-check.json
```

For *Pickles*, point `WAKE_WORK` at the matching [six-name workspace](tools/bootstrap/friends.json). Then run

```sh
python tools/standalone.py --spec tools/bootstrap/friends.json < web/public/packs/solo/friends.json > friends-check.json
cmp web/public/packs/solo/friends.json friends-check.json
```

### Measure a new release

Collect the weight IDs from the public ledger, then replay that list. These commands use the seven-name bank prepared above.

```sh
node tools/replay-pins.mjs names > names-pins.json
python tools/standalone.py --spec tools/bootstrap/names.json < names-pins.json > names-next.json
```

Use `starter` and omit `--spec` for the original three names. For other banks, use their name and matching `tools/bootstrap/<bank>.json`. The first command ignores calibrations and checks that every previously measured network is still listed in order. The second verifies the weights and recomputes every previous count before printing the expanded report. Neither step publishes a result or changes the game.

## First community training results

13 December 2026 · [Download the live pack](https://wakewords.iterate.com/packs/iterate-pack.ikww) · [All experimental weights](https://wakewords.iterate.com/open#models) · [Frozen instructions](https://wakewords.iterate.com/api/open/methods/2aef8a23ca3e91ea1e9203ee13dd4dc4a08654e71d15db39511387f08d634bf4.md)

**Keep the current detector.** The first six community detectors fired 1,032 times during 20.57 hours of continuous speech. The live pack fired three times on those recordings. Both versions had all six words active. The new files are public for research. The website still runs the [shared IKWW2 network](BENCHMARK.md).

## What changed

Each word got two new models. One learns a decision rule on the live network’s scores. The other is a 30,484-byte IKWW1 detector trained independently from an older network. The six independent detectors share a microphone frontend and can trigger at the same time. The live network chooses between competing names. **The architecture, initialization and training data all changed.** This comparison cannot tell us the effect of adding human speech alone.

The six jobs received 90 training clips. The neural trainer used 89 and rejected one quiet clip. The 209 examples after augmentation include copies of those inputs. Six other clips stayed in the blind test set. We had zero independent volunteer validation clips. Results below use outside audio.

## How often did it wake at the right time?

| Test | Live | First community detectors |
| --- | ---: | ---: |
| Timely “Computer” on 411 clean human recordings | 361 | 75 |
| Timely on the same voices with room effects and noise | 334 | 31 |
| False wakes on 1,882 other spoken names | 0 | 537 |
| Timely on 9,914 synthetic requests | 9,114 | 382 |
| False wakes on 7,620 synthetic negative trials | 174 | 2,997 |
| Balanced accuracy on the synthetic test | 94.82% | 32.26% |
| Activations per hour on the three continuous streams | 0.146 | 50.18 |

A timely trial needs exactly one correct detection between 140 ms before and 150 ms after the estimated end of the name. Each negative requires no detections. Balanced accuracy gives equal weight to those two rates. Each synthetic recording appears clean and with simulated room effects. The [human recordings and streams](BENCHMARK.md) use the original test setup. The continuous comparison uses LibriSpeech test-clean, test-other and Linux Matters, with no resets inside a stream. Every activation counts, including genuine names.

## Per word

Select a word to compare costs on the website. Costs are in US dollars. The first two score columns measure the whole system with all six listening. A wrong word firing can spoil another word’s trial. The last column counts which experimental detector fired in the continuous streams.

| Word | Live | First fit | Accepted clips | Volunteer minutes | Run cost | Counted to date | Activations |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| [“Computer”](https://wakewords.iterate.com/open?word=computer&build=0a38aad97c55f7aca04b265e4c75da75153823941610d41fa65ef21a08f05836#costs) | 94.85% | 34.93% | 16/16 | 3.18 | $0.02636 | $0.11195 | 31 |
| [“OK, Computer”](https://wakewords.iterate.com/open?word=ok_computer&build=3e4379eb5e633c4389f01ef90534a1d7bb14da78c06a213fd882547f907591ed#costs) | 95.97% | 33.11% | 14/14 | 3.36 | $0.02602 | $0.14684 | 59 |
| [“Iterate”](https://wakewords.iterate.com/open?word=iterate&build=418dfd766231f26fd3e7ba2495210f9b8072a32cc6c9bad2d2b45672e36f29e7#costs) | 95.57% | 33.27% | 15/15 | 2.37 | $0.02611 | $0.11018 | 838 |
| [“OK, Iterate”](https://wakewords.iterate.com/open?word=ok_iterate&build=b5dd3d11e7ece9ba4e7496fdecdf1223760abddb262879ed7baf862b6722331d#costs) | 95.56% | 32.48% | 15/15 | 1.08 | $0.02670 | $0.15029 | 7 |
| [“Jeeves”](https://wakewords.iterate.com/open?word=jeeves&build=43043ddf5ea59c1725033b6d3a76cd3afeff75d29cb036875e81cc0cb8142b2a#costs) | 93.07% | 26.61% | 15/15 | 2.08 | $0.02671 | $0.11136 | 32 |
| [“OK, Jeeves”](https://wakewords.iterate.com/open?word=ok_jeeves&build=0e5d45a96c899d6d33508b29c34b836afc444ee92749ecdd838181d64803f115#costs) | 93.92% | 33.15% | 14/15 | 2.48 | $0.02684 | $0.13992 | 65 |

The shared test is deliberately strict. Even when we count only “Computer” activations, the experimental detector catches 84 of the 411 clean human examples on time. Other words competing for the microphone explain only part of the loss.

### What about adjusting the current network?

A second test asks whether the target name occurs in a short clip. It ignores the precise timing and activations of other words. We start up to 400 ms before the first estimated sound and take up to 2.5 seconds. We compare a target activation inside that window with a decision from the five learned weights. Both use exactly the same window. No voice contribution enters this test.

| Clip classification | Live | Learned decision |
| --- | ---: | ---: |
| Targets detected out of 9,914 | 9,246 | 7,186 |
| False wakes out of 7,620 | 167 | 2,291 |
| Balanced accuracy | 95.54% | 71.21% |

The new rule for “Computer” reduced misses from 109 to 3 but increased false wakes from 29 to 215. For “OK, Iterate” it missed all 1,650 targets. Neither “OK, Iterate” nor “OK, Computer” had a single confirmed wake in its first fit. A short-clip decision cannot establish that a detector responds on time.

## What it cost

The six scheduled training jobs cost an estimated **$0.158740**. Of that, $0.157878 went to planning, $0.000542 to the neural training stage and about $0.000320 to calibration, evaluation and orchestration. The planner used 10,253 input and 1,895 output tokens. The six trainers reported 34.50 seconds of fitting. The earlier speech generation estimate was $0.611808, counted once. Together the recorded work totals **$0.770548** at list prices. The table rounds each line independently.

These estimates exclude unmeasured costs including 12 earlier planner requests, historical machine use, idle capacity and this offline comparison. Replaying the published comparison took 223 seconds on one CPU thread, including downloads and the four extra fits. We have no meter for its electricity. Provider allowances and billing adjustments are unknown. The [bill for “Computer”](https://wakewords.iterate.com/api/open/costs/computer) includes stages, rates and usage. A release snapshot closes when the weights are written. Later checks still enter the run total.

Volunteers spent **14 minutes 33 seconds** on rated lines across 16 contributed recordings from two browsers. The clock stops during mute. We share time between labels on the same line. Browser count is an imperfect proxy for people. A family might share a phone.

## What the next fit should learn from

Only 11 of 57 positive labels came from confirmed wakes. The other 46 were misses. An independent local speech recognizer found the literal target in 10 of the 11 confirmed clips and in just 1 of the 46 misses. It recognized all six synthetic controls. A recognizer can make the same mistake as a detector, especially with a short or clipped name. We used this as a reason to check labels, never to relabel a voice.

An automatic miss means the expected detector stayed quiet. It does not establish what someone said. The [current instructions](https://wakewords.iterate.com/training.md) keep those examples available for review. A listener can confirm a missed word, correct a label or exclude the clip. Previously released weights and costs keep their original inputs.

### How much did those labels matter?

We repeated the calibration fit with the same features, code settings and negative examples, dropping all labels marked as misses. This is a sensitivity check. Some misses can be real, so the app lets a listener confirm them. “OK, Computer” and “OK, Iterate” had no positive examples left and were excluded from **all three columns** below.

| Four words, same clips | Live decisions | First calibration | Without misses in training |
| --- | ---: | ---: | ---: |
| Misses on 6,614 positive trials | 494 | 21 | 185 |
| False wakes on 5,080 negative trials | 128 | 882 | 292 |
| Balanced clip accuracy | 95.01% | 91.16% | 95.73% |

Filtering out misses cut false wakes by 590 relative to the first calibration. The remaining 292 still exceed the live detector’s 128. We chose this analysis after seeing the first results, so it needs fresh confirmation. It cannot establish a gain in streaming recognition. The four sets of diagnostic weights are under `control` in [the public results](https://wakewords.iterate.com/packs/replay.json). Each uses the training examples in its linked calibration file with `fn` rows removed. No agent or container was invoked for this local check.

## Repeat the comparison

[Aggregate counts and pinned model IDs](web/public/packs/replay.json) · [Evaluation code](tools/compare.py) · [Benchmark denominators](web/public/packs/history.json)

Use a full checkout of this repository and a prepared [wake-word lab](https://git.iterate.com/repos/kit/tree/main/wakeword-lab) with its original synthetic test set, Picovoice clips and three continuous streams. Set `LAB` to that directory. From the root of this repository run

```sh
PYTHONPATH="$LAB" "$LAB/.venv/bin/python" tools/compare.py < web/public/packs/replay.json > replay-check.json
cmp web/public/packs/replay.json replay-check.json
```

The script fetches only the twelve public model files. It checks each digest, the live pack, the digest of the complete synthetic waveform sequence, all six per-word denominators and every original benchmark count. It runs the neural networks in the native C runtime. The separate calibration comparison uses the raw and smoothed per-frame scores. It reconstructs the original five weights from public training features, checks them to within 10⁻⁹ and repeats the fit without misses. The diagnostic weights are rounded to ten decimal places. No volunteer recordings or transcripts are included.
