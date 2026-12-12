# Six-phrase release measurements

These results describe the [shared pack](packs/iterate-pack.ikww) with SHA-256 `54b993fe969d0eb08cb1a24b5fb78ff1e426f5b830e56acb1d2727294ac60038`. All six phrases were active together. [Per-condition counts and timing](packs/benchmark.json) · [Try on your phone](https://wakewords.iterate.com/?test=1) · [Try a command](https://wakewords.iterate.com/?test=commands) · [Check for false wakes](https://wakewords.iterate.com/?test=quiet)

## Continuous speech

The pack emitted **16 activations in 124.60 hours**, or **0.128 per hour**. The release objective was fewer than 0.5 per hour for the whole pack on each of the long-form speech sets. Every activation counts, including genuine occurrences of a target name. No resets at speaker, chapter or episode boundaries within a source. The previous release column uses the five available [IKWW1 files](https://github.com/iterate/wakewords/tree/e6e29c13c898e2514fe7b6829995e98c9f83a3c9/packs) with their own windows and thresholds. OK Computer was absent.

| Stream | Hours | Previous events | Events | Events/h | 95% upper/h |
| --- | ---: | ---: | ---: | ---: | ---: |
| Original regression | 20.565 | 177 | 3 | 0.146 | 0.377 |
| Hacker Public Radio | 20.196 | 348 | 9 | 0.446 | 0.778 |
| FLOSS Weekly | 31.407 | 345 | 1 | 0.032 | 0.151 |
| BBC discussion panels | 24.759 | 42 | 0 | 0.000 | 0.121 |
| BBC World Service | 27.677 | 61 | 3 | 0.108 | 0.280 |
| Combined | 124.604 | 973 | 16 | 0.128 | 0.195 |

The original regression contains [LibriSpeech](https://www.openslr.org/12/) test-clean and test-other, plus [Linux Matters](https://linuxmatters.sh/). [Hacker Public Radio](https://hackerpublicradio.org/) spans episodes 4001–4062. Earlier candidates missed the target on these sets with 19 and 20 events respectively, so both are regression evidence. [FLOSS Weekly](https://twit.tv/shows/floss-weekly) spans episodes 734–761. A previous candidate fired twice on these interviews, which then became a regression set. A further check used 16 consecutive episodes each of [In Our Time](https://podcasts.files.bbci.co.uk/b006qykl.rss) and [The Infinite Monkey Cage](https://podcasts.files.bbci.co.uk/b00snr0w.rss). The broadcast files can differ by region and date. These tests use pinned recordings. The first candidate evaluated on those UK programmes emitted no events. A subsequent change to the pause check made them a regression test. We reserved the last series for this pack. It combines 24 episodes each of the [Global News Podcast](https://podcasts.files.bbci.co.uk/p02nq0gn.rss) and [Digital Planet](https://podcasts.files.bbci.co.uk/p002w6r2.rss).

Across all five continuous sets, the activation counts by phrase were Computer 9 · OK, Computer 0 · Iterate 1 · OK, Iterate 0 · Jeeves 5 · OK, Jeeves 1.

The one-sided Poisson upper bound assumes a constant rate. The point estimate for the most difficult set is below the target, but its upper bound exceeds it. Repeated voices, program topics and conditions can cluster errors. These samples cannot predict every room, device or TV channel.

## Human voice recordings

A timely success requires exactly one activation of the correct phrase from 140 ms before to 150 ms after its estimated end. Early, late, wrong and repeated detections fail. Endpoints are approximate. The following [Picovoice](https://github.com/Picovoice/wakeword-benchmark) rows reuse the same 411 human Computer clips across conditions.

| Computer condition | Previous timely | Current timely |
| --- | ---: | ---: |
| 600 ms of silence | 265/411 (64.5%) | 356/411 (86.6%) |
| No lead-in | 270/411 (65.7%) | 357/411 (86.9%) |
| 3 s of silence | 233/411 (56.7%) | 357/411 (86.9%) |
| 3 s of low background noise | 33/411 (8.0%) | 355/411 (86.4%) |
| Volume multiplied by 0.03 | 21/411 (5.1%) | 363/411 (88.3%) |
| Room, mic filter and noise | 55/411 (13.4%) | 327/411 (79.6%) |

On 1,882 other wake phrases from the same corpus the previous files triggered on 120/1882 (6.4%) and the new files on 0/1882 (0.0%).

[Multilingual Spoken Words](https://mlcommons.org/datasets/multilingual-spoken-words/) supplied separate speakers for training, development and evaluation using stable pseudonymous IDs. Cropped words can contain fragments of neighboring speech. The OK conditions join a real Okay to another recorded word across a 140 ms gap, sometimes using two speakers. They measure recognition of a constructed phrase.

| Spoken-word test | Previous | Current | Current with room effects |
| --- | ---: | ---: | ---: |
| Computer timely | 129/161 (80.1%) | 141/161 (87.6%) | 114/161 (70.8%) |
| Jeeves timely | 1/14 (7.1%) | 11/14 (78.6%) | 8/14 (57.1%) |
| OK + Computer timely | No model | 123/161 (76.4%) | 92/161 (57.1%) |
| OK + Jeeves timely | 0/14 (0.0%) | 10/14 (71.4%) | 8/14 (57.1%) |
| Confusables activated | 323/504 (64.1%) | 7/504 (1.4%) | 15/504 (3.0%) |
| Minutes activated | 2/18 (11.1%) | 0/18 (0.0%) | 0/18 (0.0%) |

### Microphone gain and noise

These are the same 411 real Computer recordings at each setting. The reference level is the RMS of the five loudest 20 ms frames of each recording. Each trial starts with a two-second lead-in and is scored for a single timely, correct activation. The first four rows vary gain with no added noise. In the last four, speech is fixed at −24 dBFS and a continuous low-pass filtered noise signal changes level. The ratios use the speech reference relative to the RMS of the added noise.

| Setting | Previous | Current |
| --- | ---: | ---: |
| −18 dBFS | 244/411 | 357/411 |
| −36 dBFS | 172/411 | 356/411 |
| −54 dBFS | 0/411 | 359/411 |
| Peak at twice full scale before clipping | 207/411 | 361/411 |
| +24 dB | 0/411 | 357/411 |
| +12 dB | 0/411 | 342/411 |
| +6 dB | 0/411 | 221/411 |
| 0 dB | 0/411 | 2/411 |

These artificial changes isolate level, clipping and a steady background. A room with another speaker, movement, echo cancellation or automatic gain changes is a different test.

### Resampling before detection

The 411 real Computer trials in each row went through the same PCM16Stream filter and WASM used on the home page. For the two higher rates we first resampled the recordings with a polyphase filter. At 16 kHz every event agreed with native C. At both higher rates every event was the same with 128-sample and 512-sample callbacks. A changed sample rate can still move a score across a threshold.

| Timely detections | 16 kHz | 44.1 kHz | 48 kHz |
| --- | ---: | ---: | ---: |
| Clean | 356/411 | 357/411 | 356/411 |
| Volume ×0.03 | 363/411 | 362/411 | 361/411 |
| Simulated room | 327/411 | 333/411 | 334/411 |

This local replay uses recorded waveforms. A phone’s hardware, room acoustics, automatic level control and microphone processing can change the signal.

### Iterate

| Recording | Correct event relative to end | Timely in 16 room mixes | Recognized without timing limit in 16 mixes |
| --- | ---: | ---: | ---: |
| Oxford UK | +140 ms | 6 | 13 |
| Oxford US | -50 ms | 15 | 16 |
| Lingua Libre | +20 ms | 10 | 10 |

Each row is one recording. Room variations do not add speakers. [Oxford](https://www.oxfordlearnersdictionaries.com/definition/english/iterate) and [Lingua Libre via Wiktionary](https://en.wiktionary.org/wiki/iterate) examples are diagnostic only. The UK signal has a quieter release after the automatic endpoint. A lower energy cutoff moves that endpoint from 480 to 650 ms. The original timing rule stands. Of six UK and US instances of “iterated”, “iterates” and “iterating”, 5 triggered. Some endings only become distinguishable after the detector must decide.

### OK, Iterate using joined recordings

Each test prepends one of two recorded Oxford OK examples, separated from the recorded Iterate by 140 ms. These constructed prompts do not measure same-speaker requests. The UK Iterate endpoint uncertainty also affects these trials.

| Iterate recording | With UK OK | With US OK |
| --- | ---: | ---: |
| Oxford UK | late (+160 ms) | late (+170 ms) |
| Oxford US | hit (-50 ms) | hit (-60 ms) |
| Lingua Libre | hit (+30 ms) | hit (+60 ms) |

### The same word with and without the sentence

We selected one naturally spoken “iterate” per credited speaker and episode from [Changelog Media transcripts](https://github.com/thechangelog/transcripts/tree/44a0e16c5919d332e05de481919fbfca90a2c90b). Speech recognition estimated the boundaries. The in-context check counts an Iterate event within half a second of the word end, with up to six seconds of preceding conversation. The other checks add silence around a crop with the specified margin on both sides.

| Input | Previous Iterate events | Current Iterate events |
| --- | ---: | ---: |
| In the sentence | 1/98 | 0/98 |
| Crop, no margin | 23/98 | 6/98 |
| Crop, 45 ms margin | 42/98 | 27/98 |
| Crop, 90 ms margin | 61/98 | 43/98 |

A crop can cut a syllable or include part of another word. Ordinary conversation has different stress and rhythm from a deliberate wake. These are paired diagnostics. The count for a crop is not a wake recall estimate.

### Frequent genuine mentions

A separate 3.57 h reading of [My Man Jeeves](https://librivox.org/my-man-jeeves-by-p-g-wodehouse/) produced **32 activations**, including 32 on Jeeves. The old files produced 102. This story repeatedly uses the target name, including direct addresses in dialogue. It was kept separate from the general speech sets. For listening to a story about Jeeves, enabling only the OK form is worth testing.

The [printed book](https://www.gutenberg.org/ebooks/8164) provides an approximate way to distinguish the narrator from a character calling Jeeves. The table counts a Jeeves activation within half a second of a timed name, matching each occurrence and event at most once. Punctuation is only a proxy for intent.

| Printed context | Previous | Current |
| --- | ---: | ---: |
| Opening a quotation with “Jeeves,” or similar punctuation | 18/29 | 16/29 |
| Other sentence or quote opening | 16/22 | 8/22 |
| Elsewhere | 4/161 | 7/161 |

One current event and 64 previous events were unmatched or belonged to a different phrase. They remain in the total. Timing errors and unaligned uses of the name are possible.

## Generated prompts

These rows use held-out synthetic voice IDs with the public demo voice removed. A mix of room impulse responses, microphone filtering and 7–17 dB signal-to-noise ratios simulates more difficult conditions. The IPA variants are instructions to Piper. Locale and voice labels cannot certify how real people speak.

| Expected phrase | Timely clean | Timely in a simulated room |
| --- | ---: | ---: |
| Computer | 779/827 (94.2%) | 720/827 (87.1%) |
| OK, Computer | 799/825 (96.8%) | 761/825 (92.2%) |
| Iterate | 780/827 (94.3%) | 731/827 (88.4%) |
| OK, Iterate | 779/825 (94.4%) | 741/825 (89.8%) |
| Jeeves | 767/827 (92.7%) | 696/827 (84.2%) |
| OK, Jeeves | 766/826 (92.7%) | 728/826 (88.1%) |
| All phrases | 4670/4957 (94.2%) | 4377/4957 (88.3%) |
| Command starts | 1786/1907 (93.7%) | 1610/1907 (84.4%) |
| Iterate family with clear /t/ | 523/566 (92.4%) | 495/566 (87.5%) |
| Iterate family with flap /ɾ/ | 904/934 (96.8%) | 857/934 (91.8%) |

| Expected silence | Activated clean | Activated with room effects |
| --- | ---: | ---: |
| Mid-sentence mentions | 3/1872 (0.2%) | 5/1872 (0.3%) |
| Similar sounds | 51/1938 (2.6%) | 110/1938 (5.7%) |

In clean audio, 0 of 1907 commands had an event at least 500 ms after the name ended, including 0 of 124 commands containing “minutes”. Among first events with the correct phrase, the 5th, 50th and 95th percentiles were -51.5, 30 and 102.4 ms relative to the estimated endpoint.

With room effects, 0 of 1907 commands had an event at least 500 ms after the name ended, including 0 of 124 commands containing “minutes”. Among first events with the correct phrase, the 5th, 50th and 95th percentiles were -54.6, 33.6 and 110.2 ms relative to the estimated endpoint.

These timings measure the detector on recorded PCM, including correctly named early and late first events. They exclude capture buffering, scheduling, network calls and assistant response time. The microphone test is the best way to check a particular room. Leave a short pause before addressing it. Conversation with a long hesitation can resemble a new request.

### Six names in succession

This replay follows the order of the [phone test](https://wakewords.iterate.com/?test=1). Each of 132 held-out synthetic voice IDs supplied one solo example per phrase. The detector starts once and keeps its recent audio and cooldown between phrases. The first count in each condition covers the five prompts after Computer. A complete run requires all six including Computer to be timely and correct, with no extra wakes.

| Gap | Next five, clean | Next five, room | All six, clean | All six, room |
| --- | ---: | ---: | ---: | ---: |
| 500 ms | 470/660 (71.2%) | 451/660 (68.3%) | 20/132 | 17/132 |
| 750 ms | 628/660 (95.2%) | 587/660 (88.9%) | 105/132 | 76/132 |
| 1200 ms | 642/660 (97.3%) | 597/660 (90.5%) | 117/132 | 79/132 |
| 2000 ms | 641/660 (97.1%) | 616/660 (93.3%) | 116/132 | 94/132 |

The gap is measured between the active regions of successive utterances. Different tests reuse the same voices. A real person’s speaking style and turn timing can differ.

### Variation across voices

English locale tags below are generation instructions or provider labels. The two large Piper rows and much smaller groups from other engines are kept separate. Small groups may represent just one voice.

| Generator label | Clean | Room |
| --- | ---: | ---: |
| en-AU | 38/47 (80.9%) | 34/47 (72.3%) |
| en-DE | 17/18 (94.4%) | 16/18 (88.9%) |
| en-FR | 12/12 (100.0%) | 12/12 (100.0%) |
| en-GB | 46/48 (95.8%) | 44/48 (91.7%) |
| en-GB-north | 15/18 (83.3%) | 14/18 (77.8%) |
| en-GB-scot | 12/12 (100.0%) | 12/12 (100.0%) |
| en-IE | 38/41 (92.7%) | 36/41 (87.8%) |
| en-IN | 31/47 (66.0%) | 28/47 (59.6%) |
| en-NG | 47/48 (97.9%) | 46/48 (95.8%) |
| en-NZ | 43/48 (89.6%) | 37/48 (77.1%) |
| en-SG | 30/30 (100.0%) | 26/30 (86.7%) |
| en-US | 41/42 (97.6%) | 39/42 (92.9%) |
| en-ZA | 42/46 (91.3%) | 39/46 (84.8%) |
| Piper · en_GB | 852/990 (86.1%) | 824/990 (83.2%) |
| Piper · en_US | 3406/3510 (97.0%) | 3170/3510 (90.3%) |

## Runtime checks

The six-phrase replay had 1,170 hops of 20 ms. The Python reference, native C, browser WASM and scalar and vectorized ESP32-S3 simulator builds agreed on all 14,040 Q16 values and every activation. The trace digest was 8d5beb9b. The vectorized S3 simulator averaged 765,578 cycles per hop, with a maximum of 779,288. The scalar build averaged 2,032,731. At 240 MHz the vectorized mean is 15.9% of one core for the detector. State uses 23,500 bytes.

Satellite1 custom, Satellite1 WakeNet coexistence and Voice PE custom firmware compiled under ESP-IDF 6.1. Each contained the tested pack. The custom builds enable all six phrases. The coexistence build enables only Iterate alongside WakeNet. The simulator exercised flash and PSRAM hot reload and rejected corrupted and truncated bundles. Board builds and simulation leave microphone quality, CPU contention and end-to-end latency on physical devices unmeasured.
