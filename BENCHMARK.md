# Six-phrase release measurements

These results describe the [shared pack](packs/iterate-pack.ikww) with SHA-256 `128363755a378de29d2f8563a13b22b974daa5f14887dc6c4ffab979ce52f65d`. All six phrases were active together except in the two-word phone test. [Per-condition counts and timing](packs/benchmark.json) · [Try on your phone](https://wakewords.iterate.com/?test=1) · [Try a command](https://wakewords.iterate.com/?test=commands) · [Check for false wakes](https://wakewords.iterate.com/?test=quiet)

The detector seldom fires during general conversation. It can miss natural pronunciations of Iterate, especially in noise. The most informative extra tests are [a second set of pronunciations](#more-pronunciations), [recorded words with noise](#recorded-words-under-additional-noise) and [similar endings](#matched-recordings-of-word-endings). Try your own microphone and accent before relying on it.

[First community training results](COMMUNITY.md) compares the six experimental downloads with the live network on the same trials. The live model remains in use.

## Continuous speech

The pack emitted **19 activations in 149.81 hours**, or **0.127 per hour**. The release objective was fewer than 0.5 per hour for the whole pack on each of the long-form speech sets. Every activation counts, including genuine occurrences of a target name. No resets at speaker, chapter or episode boundaries within a source. The previous column uses the five available [IKWW1 files](https://github.com/iterate/wakewords/tree/e6e29c13c898e2514fe7b6829995e98c9f83a3c9/packs) with their own windows and thresholds. OK Computer was absent.

| Stream | Hours | Previous events | Events | Events/h | 95% upper/h |
| --- | ---: | ---: | ---: | ---: | ---: |
| Original regression | 20.565 | 177 | 3 | 0.146 | 0.377 |
| Hacker Public Radio | 20.196 | 348 | 9 | 0.446 | 0.778 |
| FLOSS Weekly | 31.407 | 345 | 2 | 0.064 | 0.200 |
| BBC discussion panels | 24.759 | 42 | 0 | 0.000 | 0.121 |
| BBC World Service | 27.677 | 61 | 2 | 0.072 | 0.227 |
| Later Hacker Public Radio | 25.202 | 322 | 3 | 0.119 | 0.308 |
| Combined | 149.806 | 1,295 | 19 | 0.127 | 0.186 |

The original regression contains [LibriSpeech](https://www.openslr.org/12/) test-clean and test-other, plus [Linux Matters](https://linuxmatters.sh/). [Hacker Public Radio](https://hackerpublicradio.org/) spans episodes 4001–4062. Earlier candidates missed the target on these sets with 19 and 20 events respectively, so both are regression evidence. [FLOSS Weekly](https://twit.tv/shows/floss-weekly) spans episodes 734–761. A further check used 16 consecutive episodes each of [In Our Time](https://podcasts.files.bbci.co.uk/b006qykl.rss) and [The Infinite Monkey Cage](https://podcasts.files.bbci.co.uk/b00snr0w.rss). The broadcast files can differ by region and date. These tests use pinned recordings. Another test combined 24 episodes each of the [Global News Podcast](https://podcasts.files.bbci.co.uk/p02nq0gn.rss) and [Digital Planet](https://podcasts.files.bbci.co.uk/p002w6r2.rss).

The first five cohorts are regression checks for this release. The new held-out set uses 54 later [Hacker Public Radio](https://hackerpublicradio.org/) episodes, 4101–4154. The recordings were unseen at the freeze. Some hosts may recur across episodes.

Across all sets, the activation counts by phrase were Computer 12 · OK, Computer 0 · Iterate 2 · OK, Iterate 0 · Jeeves 4 · OK, Jeeves 1.

The one-sided Poisson upper bound assumes a constant rate. Repeated voices, program topics and conditions can cluster errors. These samples cannot predict every room, device or TV channel.

## Human voice recordings

A timely success requires exactly one activation of the correct phrase from 140 ms before to 150 ms after its estimated end. Early, late, wrong and repeated detections fail. Endpoints are approximate. The following [Picovoice](https://github.com/Picovoice/wakeword-benchmark) rows reuse the same 411 human Computer clips across conditions.

| Computer condition | Previous timely | Current timely |
| --- | ---: | ---: |
| 600 ms of silence | 265/411 (64.5%) | 361/411 (87.8%) |
| No lead-in | 270/411 (65.7%) | 362/411 (88.1%) |
| 3 s of silence | 233/411 (56.7%) | 363/411 (88.3%) |
| 3 s of low background noise | 33/411 (8.0%) | 362/411 (88.1%) |
| Volume multiplied by 0.03 | 21/411 (5.1%) | 366/411 (89.1%) |
| Room, mic filter and noise | 55/411 (13.4%) | 334/411 (81.3%) |

On 1,882 other wake phrases from the same corpus the previous files triggered on 120/1882 (6.4%) and the new files on 0/1882 (0.0%).

[Multilingual Spoken Words](https://mlcommons.org/datasets/multilingual-spoken-words/) supplied separate speakers for training, development and evaluation using stable pseudonymous IDs. Cropped words can contain fragments of neighboring speech. The OK conditions join a real Okay to another recorded word across a 140 ms gap, sometimes using two speakers. They measure recognition of a constructed phrase.

| Spoken-word test | Previous | Current | Current with room effects |
| --- | ---: | ---: | ---: |
| Computer timely | 129/161 (80.1%) | 141/161 (87.6%) | 120/161 (74.5%) |
| Jeeves timely | 1/14 (7.1%) | 11/14 (78.6%) | 8/14 (57.1%) |
| OK + Computer timely | 0/161 (0.0%) | 123/161 (76.4%) | 93/161 (57.8%) |
| OK + Jeeves timely | 0/14 (0.0%) | 10/14 (71.4%) | 8/14 (57.1%) |
| Confusables activated | 323/504 (64.1%) | 7/504 (1.4%) | 17/504 (3.4%) |
| Minutes activated | 2/18 (11.1%) | 0/18 (0.0%) | 0/18 (0.0%) |

### Microphone gain and noise

These are the same 411 real Computer recordings at each setting. The reference level is the RMS of the five loudest 20 ms frames of each recording. Each trial starts with a two-second lead-in and is scored for a single timely, correct activation. The first four rows vary gain with no added noise. In the last four, speech is fixed at −24 dBFS and a continuous low-pass filtered noise signal changes level. The ratios use the speech reference relative to the RMS of the added noise.

| Setting | Previous | Current |
| --- | ---: | ---: |
| −18 dBFS | 244/411 | 362/411 |
| −36 dBFS | 172/411 | 359/411 |
| −54 dBFS | 0/411 | 364/411 |
| Peak at twice full scale before clipping | 207/411 | 365/411 |
| +24 dB | 0/411 | 363/411 |
| +12 dB | 0/411 | 350/411 |
| +6 dB | 0/411 | 263/411 |
| 0 dB | 0/411 | 22/411 |

These artificial changes isolate level, clipping and a steady background. A room with another speaker, movement, echo cancellation or automatic gain changes is a different test.

### Recorded words under additional noise

Here we compare with the [first six-phrase IKWW2 release](https://github.com/iterate/wakewords/tree/cb75df07e82dd100f6e8f616f368e4b015467b86/packs). The 175 MSWC positives cover Computer and Jeeves. The 504 confusables also include words similar to Iterate. For steady noise we use the five loudest frames as the reference. Recorded noise uses the RMS of the entire word clip before padding. Each clip appears with two different recorded noise excerpts per level.

| Condition | First timely | Current timely | First false | Current false |
| --- | ---: | ---: | ---: | ---: |
| Steady +12 dB | 131/175 | 140/175 | 7/504 | 10/504 |
| Steady +6 dB | 61/175 | 90/175 | 4/504 | 10/504 |
| Steady 0 dB | 2/175 | 9/175 | 2/504 | 2/504 |
| Recorded +12 dB | 266/350 | 278/350 | 24/1008 | 26/1008 |
| Recorded +4 dB | 136/350 | 185/350 | 5/1008 | 12/1008 |

The additional noise-reduced view helps speech in noise and can admit extra false wakes. When speech and steady noise are equally loud, most words still fail.

### Resampling before detection

The 411 real Computer trials in each row went through the same PCM16Stream filter and WASM used on the home page. For the two higher rates we first resampled the recordings with a polyphase filter. At 16 kHz every event agreed with native C. At both higher rates every event was the same with 128-sample and 512-sample callbacks. A changed sample rate can still move a score across a threshold.

| Timely detections | 16 kHz | 44.1 kHz | 48 kHz |
| --- | ---: | ---: | ---: |
| Clean | 361/411 | 360/411 | 361/411 |
| Volume ×0.03 | 366/411 | 367/411 | 366/411 |
| Simulated room | 334/411 | 340/411 | 341/411 |

This local replay uses recorded waveforms. A phone’s hardware, room acoustics, automatic level control and microphone processing can change the signal.

### Iterate

| Recording | Correct event relative to end | Timely in 16 room mixes | Recognized without timing limit in 16 mixes |
| --- | ---: | ---: | ---: |
| Oxford UK | +140 ms | 6 | 14 |
| Oxford US | -50 ms | 14 | 15 |
| Lingua Libre | +20 ms | 11 | 11 |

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

### Another 47 natural mentions

The later Changelog test used different credited speakers and episodes. The matching rule and crop margins stayed fixed.

| Version | In a sentence | Crop | 45 ms margin | 90 ms margin |
| --- | ---: | ---: | ---: | ---: |
| Original IKWW1 | 0/47 | 9/47 | 19/47 | 25/47 |
| Current | 0/47 | 4/47 | 11/47 | 21/47 |

An activation on a cropped word can reflect adjacent sounds. The absence of an activation on the full sentence does not establish that a deliberate request by the same person would work.

### More pronunciations

We selected examples from [HowToPronounce](https://www.howtopronounce.com/iterate) and [The American Heritage Dictionary](https://www.ahdictionary.com/word/search.html?q=iterate) before evaluation. These are 33 posted pronunciations of the names. Identities, accents and the recording process are uncertain. Five separately recorded versions of “okay” were cycled through the prefixed tests with a 140 ms gap. These constructed prompts reuse the same recordings.

| Posted example | Original clean | Current clean | Current room |
| --- | ---: | ---: | ---: |
| Computer | 9/12 | 8/12 | 7/12 |
| OK, Computer | 0/12 | 7/12 | 6/12 |
| Iterate | 4/11 | 8/11 | 10/11 |
| OK, Iterate | 2/11 | 8/11 | 6/11 |
| Jeeves | 0/10 | 10/10 | 8/10 |
| OK, Jeeves | 0/10 | 8/10 | 8/10 |
| All | 15/66 | 49/66 | 45/66 |

In a separate test of thirteen inflections of Iterate with and without the prefix, the detector activated on 10/26 clean trials and 8/26 trials with room effects. These include “iterated”, “iterating” and “iterates”. Keep these small diagnostics separate from speaker-disjoint tests.

### Frequent genuine mentions

A separate 3.57 h reading of [My Man Jeeves](https://librivox.org/my-man-jeeves-by-p-g-wodehouse/) produced **31 activations**, including 31 on Jeeves. The old files produced 102. This story repeatedly uses the target name, including direct addresses in dialogue. It was kept separate from the general speech sets. For listening to a story about Jeeves, enabling only the OK form is worth testing.

The [printed book](https://www.gutenberg.org/ebooks/8164) provides an approximate way to distinguish the narrator from a character calling Jeeves. The table counts a Jeeves activation within half a second of a timed name, matching each occurrence and event at most once. Punctuation is only a proxy for intent.

| Printed context | Previous | Current |
| --- | ---: | ---: |
| Opening a quotation with “Jeeves,” or similar punctuation | 18/29 | 16/29 |
| Other sentence or quote opening | 16/22 | 8/22 |
| Elsewhere | 4/161 | 6/161 |

One further event from the current detector and 64 from the previous detector were unmatched or belonged to a different phrase. They remain in the total. Timing errors and unaligned uses of the name are possible.

### Eight more readers

On 6.43 hours across 15 chapters of [The Inimitable Jeeves](https://librivox.org/the-inimitable-jeeves-by-p-g-wodehouse/), all 14 current activations were on Jeeves, compared with 83 events across the original models. A local speech recognizer and [the text](https://www.gutenberg.org/ebooks/59254) provided 200 estimated locations and punctuation labels. Uncertain alignments were excluded. The detector kept its history between chapters. A separate replay cut out each name with 90 ms of audio on each side, added silence and reset the detector.

| Context in the book | Original in story | Current in story | Current isolated crop |
| --- | ---: | ---: | ---: |
| Apparent address | 7/16 | 3/16 | 11/16 |
| Other sentence opening | 3/25 | 5/25 | 18/25 |
| Inside a sentence | 0/159 | 3/159 | 115/159 |

The match window is ±500 ms. Three more activations were unmatched. The difference between the last two columns shows the effect of surrounding speech. The check suppresses some genuine addresses as well. The two stories contain many intentional mentions and are excluded from the ordinary speech total.

Comparing the two IKWW2 versions on these same recordings, the first release had 12 total activations, including one on a name inside a sentence. The second had 14, including three inside sentences. Both detected 3 of 16 apparent addresses. Both had three events on the later HPR episodes and zero in-context hits on the later Changelog examples. Clean posted pronunciations went from 48/66 to 49/66, while 10/26 clean inflections still triggered. The large change relative to IKWW1 should not be attributed to the verifier alone.

## Generated prompts

These rows use held-out synthetic voice IDs with the public demo voice removed. A mix of room impulse responses, microphone filtering and 7–17 dB signal-to-noise ratios simulates more difficult conditions. The IPA variants are instructions to Piper. Locale and voice labels cannot certify how real people speak.

| Expected phrase | Timely clean | Timely in a simulated room |
| --- | ---: | ---: |
| Computer | 776/827 (93.8%) | 748/827 (90.4%) |
| OK, Computer | 795/825 (96.4%) | 761/825 (92.2%) |
| Iterate | 779/827 (94.2%) | 744/827 (90.0%) |
| OK, Iterate | 773/825 (93.7%) | 746/825 (90.4%) |
| Jeeves | 769/827 (93.0%) | 721/827 (87.2%) |
| OK, Jeeves | 766/826 (92.7%) | 736/826 (89.1%) |
| All phrases | 4658/4957 (94.0%) | 4456/4957 (89.9%) |
| Command starts | 1771/1907 (92.9%) | 1644/1907 (86.2%) |
| Iterate family with clear /t/ | 517/566 (91.3%) | 495/566 (87.5%) |
| Iterate family with flap /ɾ/ | 903/934 (96.7%) | 872/934 (93.4%) |

| Expected silence | Activated clean | Activated with room effects |
| --- | ---: | ---: |
| Mid-sentence mentions | 3/1872 (0.2%) | 6/1872 (0.3%) |
| Similar sounds | 50/1938 (2.6%) | 115/1938 (5.9%) |

In clean audio, 0 of 1907 commands had an event at least 500 ms after the name ended, including 0 of 124 commands containing “minutes”. Among first events with the correct phrase, the 5th, 50th and 95th percentiles were -51.7, 30 and 102.8 ms relative to the estimated endpoint.

With room effects, 0 of 1907 commands had an event at least 500 ms after the name ended, including 0 of 124 commands containing “minutes”. Among first events with the correct phrase, the 5th, 50th and 95th percentiles were -55.1, 32.8 and 109.4 ms relative to the estimated endpoint.

These timings measure the detector on recorded PCM, including correctly named early and late first events. They exclude capture buffering, scheduling, network calls and assistant response time. The microphone test is the best way to check a particular room. Leave a short pause before addressing it. Conversation with a long hesitation can resemble a new request.

### Six names in succession

This replay follows the order of the [phone test](https://wakewords.iterate.com/?test=1). Each of 132 held-out synthetic voice IDs supplied one solo example per phrase. The detector starts once and keeps its recent audio and cooldown between phrases. The first count in each condition covers the five prompts after Computer. A complete run requires all six including Computer to be timely and correct, with no extra wakes.

| Gap | Next five, clean | Next five, room | All six, clean | All six, room |
| --- | ---: | ---: | ---: | ---: |
| 500 ms | 470/660 (71.2%) | 459/660 (69.5%) | 20/132 | 19/132 |
| 750 ms | 628/660 (95.2%) | 603/660 (91.4%) | 105/132 | 89/132 |
| 1200 ms | 642/660 (97.3%) | 602/660 (91.2%) | 117/132 | 86/132 |
| 2000 ms | 641/660 (97.1%) | 625/660 (94.7%) | 116/132 | 102/132 |

The gap is measured between the active regions of successive utterances. Different tests reuse the same voices. A real person’s speaking style and turn timing can differ.

### Variation across voices

English locale tags below are generation instructions or provider labels. The two large Piper rows and much smaller groups from other engines are kept separate. Small groups may represent just one voice.

| Generator label | Clean | Room |
| --- | ---: | ---: |
| en-AU | 40/47 (85.1%) | 37/47 (78.7%) |
| en-DE | 17/18 (94.4%) | 16/18 (88.9%) |
| en-FR | 12/12 (100.0%) | 12/12 (100.0%) |
| en-GB | 46/48 (95.8%) | 44/48 (91.7%) |
| en-GB-north | 15/18 (83.3%) | 14/18 (77.8%) |
| en-GB-scot | 12/12 (100.0%) | 12/12 (100.0%) |
| en-IE | 39/41 (95.1%) | 37/41 (90.2%) |
| en-IN | 31/47 (66.0%) | 30/47 (63.8%) |
| en-NG | 47/48 (97.9%) | 48/48 (100.0%) |
| en-NZ | 43/48 (89.6%) | 39/48 (81.3%) |
| en-SG | 30/30 (100.0%) | 26/30 (86.7%) |
| en-US | 41/42 (97.6%) | 39/42 (92.9%) |
| en-ZA | 42/46 (91.3%) | 39/46 (84.8%) |
| Piper · en_GB | 845/990 (85.4%) | 840/990 (84.8%) |
| Piper · en_US | 3398/3510 (96.8%) | 3223/3510 (91.8%) |

### Four additional synthetic voices

Four held-out Kokoro voice IDs supplied seven solo recordings per phrase. Other voices from this engine were used during development. The columns marked “First” use the first six-phrase IKWW2 release. These recordings show a larger weakness on Iterate than the main synthetic test.

| Phrase | First clean | Current clean | First room | Current room |
| --- | ---: | ---: | ---: | ---: |
| Computer | 25/28 | 26/28 | 20/28 | 26/28 |
| OK, Computer | 28/28 | 28/28 | 26/28 | 26/28 |
| Iterate | 11/28 | 12/28 | 11/28 | 11/28 |
| OK, Iterate | 20/28 | 20/28 | 18/28 | 18/28 |
| Jeeves | 19/28 | 19/28 | 17/28 | 18/28 |
| OK, Jeeves | 24/28 | 24/28 | 20/28 | 20/28 |
| All | 127/168 | 129/168 | 112/168 | 119/168 |

The current pack also activated on 1/168 similar-sounding words and 0/96 sentence mentions when clean. The corresponding room counts were 6/168 and 2/96.

### Matched recordings of word endings

Forty-seven Piper test voice IDs each supplied a solo example, a short timer command and a set of deliberately confusable words for every phrase, with consistent voice settings across the group. The two positive examples must be timely. Every activation on a confusable counts as an error. The synthetic recordings are different from the ones used in training.

| Version | Clean timely | Clean false | Room timely | Room false |
| --- | ---: | ---: | ---: | ---: |
| First IKWW2 | 545/564 | 263/1034 | 509/564 | 364/1034 |
| Current | 544/564 | 139/1034 | 514/564 | 270/1034 |

| Clean contrast | First activations | Current activations |
| --- | ---: | ---: |
| Computers | 41/47 | 11/47 |
| Iterates | 46/47 | 40/47 |
| OK, iterates | 47/47 | 21/47 |
| Iterated | 9/47 | 4/47 |
| Iterating | 4/47 | 2/47 |
| Iterative | 14/47 | 2/47 |
| Iteration | 0/47 | 0/47 |

For bare Iterate, 6/47 voices passed both positive examples and rejected every contrast in clean audio. The ending check helps, especially on “computers”, but often accepts “iterates”. Ordinary speech tests contain few of these difficult cases.

### Two-word phone test for similar endings

In the [eight-line test](https://wakewords.iterate.com/studio?script=endings), only Iterate and OK, Iterate are active. Each of 59 held-out synthetic voice IDs supplies the name, “iterates”, “iterated” and the command ending in “stop”, with and without “Okay”. The stream begins with one second of quiet and leaves 1.15 seconds between utterances. The browser resampler receives 48 kHz input. Some recordings and voices overlap previous checks.

| Outcome | Clean | Household sound at +10 dB | Simulated room |
| --- | ---: | ---: | ---: |
| Names and commands on time | 233/236 | 227/236 | 202/236 |
| False wakes on “iterates” | 50/59 | 53/59 | 47/59 |
| False wakes on “Okay, iterates” | 31/59 | 45/59 | 49/59 |
| False wakes on “iterated” | 4/59 | 2/59 | 8/59 |
| False wakes on “Okay, iterated” | 2/59 | 4/59 | 9/59 |
| All eight answers correct | 6/59 | 1/59 | 0/59 |

The detector frequently accepts the plural. It gets substantially more past-tense examples right. These deliberately similar pairs help reveal failures that are rare in long conversations. Keep these rates separate from the hourly activation rate and from human reports.

## Runtime checks

The complete pack uses 253,408 bytes, with 47,280 bytes of streaming state. On a 2,025-hop replay, the Python integer reference, native C, WebAssembly and both scalar and vectorized ESP32-S3 simulator builds produced identical results on all 24,300 Q16 values and every activation. The trace digest was `ecd32c33`. This input covers all six phrases, steady noise, a delayed acceptance and a veto. The last two examples were chosen to exercise the implementation and are excluded from recall estimates.

The S3 vectorized build averaged 936,654 cycles per 20 ms hop in simulation. That is 19.5% of one 240 MHz core. The highest cost was 1,758,676 cycles, about 7.33 ms. The scalar build averaged 2,571,573 cycles per hop. Cost depends on how often the background filter changes the features. These estimates exclude the rest of the board software and contention for memory.

A separate run added continuous uniform noise before the first request and through all six phrases. Python, C, WASM and the S3 vector build agreed on all 15,576 scores and six activations across 1,298 hops (digest `c7d400f7`). The vector build averaged 1,387,790 cycles per hop, or 28.9% of a 240 MHz core, with a peak of 1,762,388 cycles (7.34 ms). This input tests the more expensive dual path. A physical board may have different memory and scheduling costs.

ESP-IDF 6.1 compiled the Satellite1 custom build, the default Satellite1 build and the Voice PE custom build. Each image contained exactly one copy of the measured pack. Custom builds run all six phrases. The default Satellite1 build uses Iterate alongside WakeNet. Simulator checks covered flash and PSRAM hot reload and rejected corrupted and truncated packs. These checks do not measure a physical microphone, CPU contention or the time until a voice reply.

### Satellite1 under full-duplex load

The Kit integration team reported two 12-second physical tests with XMOS audio active on a 240 MHz Satellite1. Kit build `e1e0eef` used the single Iterate IKWW2 detector from wakewords `3ac17a2` in a low-priority CPU0 task with an 8,192-byte stack. The network stayed identical. Only the placement of its two trunks changed.

| Weight placement | Hops | Slowest hop | 160 ms queue overruns | DMA faults |
| --- | ---: | ---: | ---: | ---: |
| 80 MHz DIO flash | 544 | 36.0 ms | 7 | 0 |
| 80 MHz octal PSRAM, 219,072 bytes aligned to 16 | 601 | 15.214 ms | 0 | 0 |

In the PSRAM test all hops fit the 20 ms budget and the task had 1,304 bytes of stack headroom. This short single-word run measures elapsed time on that firmware and memory configuration. The six-word simulator results above measure instruction cycles.
