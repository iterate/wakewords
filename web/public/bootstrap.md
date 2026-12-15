# How we train a new wake word

The aim is to recognize when someone calls the device by name. “Yo, *Computer*, turn on the lights” should wake it up. “My computer is broken” should leave it asleep.

You can [play](https://wakewords.iterate.com/), [propose a name](https://wakewords.iterate.com/propose) or [make a detector of your own](https://git.iterate.com/repos/wakewords/tree/main/tools/bootstrap). The [bootstrap skill](https://wakewords.iterate.com/skills/bootstrap-wake-word/SKILL.md) gives an agent the same job.

## Start with a sound

Write down how you would pronounce the name, a few alternatives and words that could fool it. Keep a separate list for evaluation. For *Pibler* we made one detector listen for both *PIB-ler* and *PIE-bler*. We tested the two versions with the same voices and commands so one reading would not hide the other.

## Turn words into examples

Synthesize isolated names, requests, similar sounds and sentences that mention the name. A wake needs a precise ending. Discard unusable audio or uncertain boundaries. Make whole voices belong to just one split, even across names. A speaker used to tune thresholds must never appear on the test.

### What if the name comes later?

[Try these pairs](https://wakewords.iterate.com/?test=sentences&words=iterate#mic). “Can you hear me, *Iterate*?” addresses the computer. “Can you hear *Iterate*?” mentions it. The clue arrives in time for a detector that listens to roughly the last 2.27 seconds. Our synthetic training examples allow 1.92 seconds from the start of the clue through the name, leaving room for timing uncertainty. The earlier sentence can be longer because we use the same one for both outcomes.

In “Let’s get *Iterate* on the case”, the final noun comes too late for an immediate wake. We [tried swapping in “slide”](https://github.com/iterate/wakewords/blob/main/tools/bootstrap/BOUNDARY.md) while keeping the preceding sound identical. Both recordings must give the same early result. The game asks what you would prefer and leaves these two prompts out of training.

We [test the same readings](https://github.com/iterate/wakewords/blob/main/tools/bootstrap/SITUATIONS.md) in clean audio, with room echo, with noise as loud as the caller and with a louder speaker talking over them. The [experimental detectors](https://wakewords.iterate.com/open?word=iterate#models) are available separately from the ones running in the game.

Open an experiment and choose **Compare on my clips**. Your browser replays up to 16 rated clips from your recent sessions on this device through both detectors. It uses your ratings, skips unconfirmed automatic misses and leaves your recordings, ratings and public scores unchanged. It checks whether the name fired anywhere in each clip. The game also cares about timing and what happened before the clip began.

Our seven-name experiment uses *Itty*, *Bifbof*, *Pibler*, *Bimpse*, *Naptu*, *Nooles* and *Garple*. We started with Piper and added regional Edge voices and Gemini speech. We requested 15 accents. Those requests describe a delivery style. We did not verify the generated accents. All speech inputs in the paid request log are synthetic. Volunteers spent zero minutes on the initial synthetic fits.

The next six names are *Sir*, *Mom*, *Oi*, *Clippy*, *Pickles* and *Alfred*. A sentence like “Mom, turn on the lights” should wake the computer. “My mom turned on the lights” should let it sleep. We kept similar sounds and mentions in the exercise, even when the short names made the distinction hard.

The six-name experiment used separate groups of synthetic voices.

| Purpose | Voices | Clips |
| --- | ---: | ---: |
| Available for training | 896 | 41,341 |
| Choose thresholds and compare models | 96 | 4,422 |
| Score the frozen models | 133 | 6,155 |
| Check a different speech generator | 17 | 1,836 |
| Check the browser | 1 | 47 |

The counts are before mixing in background sound. We excluded 436 misleading or repeated examples. Each fit lists the voice files available when it started. We used 900 Gemini speech requests, including discarded takes. The estimated synthesis charge for those requests was $0.21 across all six names. Local compute time is recorded separately. No volunteer recordings went into this baseline.

Mix in public speech, noise, music, simulated rooms and microphone effects. Speed and pitch vary. Replay ordinary speech from the training split and keep the fragments the model nearly mistook for a name. Turn those hard examples into the next round of training.

## Choose the detector

A small neural network looks at sound in 20 millisecond steps. The names share most of the computation. Each output has a threshold and a short time window. We train with reduced numerical precision near the end so the weights can run on a small device. Compare exported detectors on development voices and background speech. Freeze the chosen weights and settings before scoring the held-out voices.

For the first seven names, we compared eleven detectors on 96 development voices. Any detector that woke more than once per four hours of background speech on average was ineligible. We gave the usual clean and room examples three quarters of the weight and a noisy microphone test the other quarter. The [decision record](https://wakewords.iterate.com/packs/bootstrap/69e7f919a11a900bb01d81418e202fc32ddc1dd92494adc435f7249eb182c06c-selection.json) lists every detector and when we made the choice. You can [repeat that choice](https://git.iterate.com/repos/wakewords/tree/main/tools/bootstrap) from the published files without paying for voices.

## Read the scores

The homepage score gives equal weight to the share of wake requests handled correctly and the share of quiet examples rejected correctly. Click it for the separate error rates and denominators.

- A **false positive** is an unwanted wake on a similar sound or a mid-sentence mention.
- A **false negative** is a request without exactly one correct wake between 140 milliseconds before and 150 milliseconds after the name ends. The logs distinguish silence, the wrong name, early, late and repeated responses.
- Background replays count activations over hours of speech. They measure a different risk from the short, deliberately hard examples.

Each line is tested clean and in a simulated room. Each point on one chart uses the same audio and labels. Each pack has its own test set. A separate replay through the browser’s C detector checks what else could fire with every name listening. Each report lists the detectors that were available at the time. The Kokoro check uses a voice family kept out of fitting and selection. Synthetic scores alone cannot tell us how well a detector will work in your kitchen.

## Can you wake up *Tuckle*?

[Play with *Tuckle*](https://wakewords.iterate.com/?test=mix&words=tuckle#mic). We say *TUCK-uhl*, like *buckle*. This first model learned from 6,800 Piper clips by 850 synthetic voices. We kept 84 more voices for tuning and [froze the detector](https://wakewords.iterate.com/packs/bootstrap/696f1afca71c7d1fffa6b642477bcd1eea47bbd48101fdafbe2c035349736563-selection.json) before testing it.

On [119 unseen Piper voices](https://wakewords.iterate.com/packs/bootstrap/696f1afca71c7d1fffa6b642477bcd1eea47bbd48101fdafbe2c035349736563.json), it caught 390 of 476 clean calls and 319 of 476 calls in simulated rooms. It stayed quiet on all 476 mid-sentence mentions but woke on 121 of 476 similar sounds. Across both kinds of quiet line that makes **12.7% false positives**. Across all calls it had **25.5% false negatives**. In 20.6 hours of separate background speech it woke four times.

Changing the voice generator made a big difference. With [17 Kokoro voices](https://wakewords.iterate.com/packs/bootstrap/696f1afca71c7d1fffa6b642477bcd1eea47bbd48101fdafbe2c035349736563-independent.json) it caught just 23 of 119 calls and woke on 8 of 187 quiet lines. This is an early prototype. We need people to try it in their own voices.

With [all 17 detectors listening](https://wakewords.iterate.com/packs/bootstrap/696f1afca71c7d1fffa6b642477bcd1eea47bbd48101fdafbe2c035349736563-game-test.json), 648 of the 952 Piper calls produced only the right wake at the right time. A trigger from another detector can spoil a correct call in the game. [Download the weights](https://wakewords.iterate.com/packs/bootstrap/696f1afca71c7d1fffa6b642477bcd1eea47bbd48101fdafbe2c035349736563.ikww) or [reproduce this run](https://git.iterate.com/repos/wakewords/tree/main/tools/bootstrap#tuckle-as-a-single-detector).

### Can *Tuckle* hear you over background noise?

The live detector missed all 84 calls in a check with steady noise. We tried the [same weights with a noise filter](https://wakewords.iterate.com/packs/bootstrap/0acac1edb4d504f9ba99b93618932d4f418a0ebc47359cecda27346344f94a0e.ikww). That didn’t help. We then retrained with 97 extra synthetic clips from 20 voices, 1,400 hard negatives mined from training audio and 24,576 paired clean and noisy examples. The new detector, [Accent](https://wakewords.iterate.com/open?word=tuckle&build=939d12ce4e50df5f05976c0bb8be773fa1c841e2f8ce77b53059d3544e1ed207#models), caught **49 of the 84 noisy calls**. It woke on two of the 84 similar sounds. The live detector stayed quiet on all of them.

We [chose the experiment](https://wakewords.iterate.com/packs/bootstrap/939d12ce4e50df5f05976c0bb8be773fa1c841e2f8ce77b53059d3544e1ed207-comparison.json) on development data, then replayed the original tests. Both detectors heard the same audio. These are repeated synthetic benchmarks. Human recordings remain a separate test.

| Repeated test | Live | Accent |
| --- | ---: | ---: |
| False positives | 121 of 952 (12.7%) | 157 of 952 (16.5%) |
| False negatives | 243 of 952 (25.5%) | 172 of 952 (18.1%) |
| Wakes during 20.6 hours of background speech | 4 | 0 |
| Correct calls with all 17 detectors running | 648 of 952 | 712 of 952 |
| Correct calls on 17 Kokoro voices | 23 of 119 | 41 of 119 |
| False positives on those voices | 8 of 187 | 22 of 187 |

Accent heard more calls, but more similar sounds fooled it. We kept the original in the game. [Compare the error rates](https://wakewords.iterate.com/runs?word=tuckle) or download the [detector](https://wakewords.iterate.com/packs/bootstrap/939d12ce4e50df5f05976c0bb8be773fa1c841e2f8ce77b53059d3544e1ed207.ikww) and [numeric weights](https://wakewords.iterate.com/packs/bootstrap/a93744f221f889c96246b34edf66441cac3d6350da31cf33a754bf70a9a253e2.npz).

The extra speech cost an estimated **$0.0231** at list prices. All [100 requests](https://wakewords.iterate.com/packs/bootstrap/696f1afca71c7d1fffa6b642477bcd1eea47bbd48101fdafbe2c035349736563-speech.json) count, including three clips that didn’t pass screening. The second fit took 114 seconds. We used no volunteer recordings for it. We don’t have a price for local computing time.

## How well do the six new names work?

On the [133 test voices](https://wakewords.iterate.com/packs/bootstrap/b8680dc07e98adbadce1481f2ff73e7ac93e10b9af1abbb07fdf6985265e0971.json), the six names averaged **91.5%**. When we switched to [17 voices from another speech generator](https://wakewords.iterate.com/packs/bootstrap/b8680dc07e98adbadce1481f2ff73e7ac93e10b9af1abbb07fdf6985265e0971-independent.json), that fell to **75.2%**. *Oi* caught just 28 of 119 calls on time. [Try it with your voice](https://wakewords.iterate.com/?test=mix&words=oi).

| Name | False positives | False negatives | Calls caught on the additional voices |
| --- | ---: | ---: | ---: |
| *Sir* | 109/1026 | 159/1004 | 38/119 |
| *Mom* | 53/1026 | 124/1050 | 56/119 |
| *Oi* | 41/1026 | 153/890 | 28/119 |
| *Clippy* | 60/1026 | 94/1068 | 79/119 |
| *Pickles* | 39/1026 | 49/1070 | 78/119 |
| *Alfred* | 111/1026 | 43/1072 | 103/119 |

The first two columns count errors on the main test. For example, *Alfred* missed or mistimed 43 calls out of 1,072. It also woke on 111 of 1,026 lines meant to leave the computer asleep.

We [chose the weights](https://wakewords.iterate.com/packs/bootstrap/b8680dc07e98adbadce1481f2ff73e7ac93e10b9af1abbb07fdf6985265e0971-selection.json) from nine candidates on 14 December 2026 at 16:50 UTC, before running either test. The winner woke four times in 21.8 hours of development speech. On a separate 20.6 hours it woke six times, twice each for *Sir*, *Mom* and *Oi*. That’s 0.29 per hour, above our development target of 0.25.

With [all 16 names listening](https://wakewords.iterate.com/packs/bootstrap/b8680dc07e98adbadce1481f2ff73e7ac93e10b9af1abbb07fdf6985265e0971-game-test.json), the same 20.6 hours produced 11 wakes. That includes five from the original ten names. With every detector active, the score on the six new names fell from 91.5% to 91.1%. You can [inspect the run](https://wakewords.iterate.com/packs/bootstrap/b8680dc07e98adbadce1481f2ff73e7ac93e10b9af1abbb07fdf6985265e0971-log.json), [see the cost history](https://wakewords.iterate.com/open?word=oi#costs) or [download the six detectors](https://wakewords.iterate.com/packs/friends.ikww).

## Where the first seven models struggle

*Itty* scored 92.7% on the main test. When we switched to a different speech generator, it caught just 31 of 119 calls on time. We’d especially like to hear how people say [*Itty*](https://wakewords.iterate.com/?test=mix&words=itty).

The [main test](https://wakewords.iterate.com/packs/bootstrap/69e7f919a11a900bb01d81418e202fc32ddc1dd92494adc435f7249eb182c06c.json) used 133 synthetic voices held out of training and model selection. Each error count below is out of the number of opportunities for that error. The last column shows successful calls on [17 additional voices](https://wakewords.iterate.com/packs/bootstrap/69e7f919a11a900bb01d81418e202fc32ddc1dd92494adc435f7249eb182c06c-independent.json). We kept those results separate.

| Name | False positives | False negatives | Calls caught on the additional voices |
| --- | ---: | ---: | ---: |
| *Itty* | 64/1026 | 85/1010 | 31/119 |
| *Bifbof* | 26/1026 | 95/1072 | 89/119 |
| *Pibler* | 68/1502 | 222/2024 | 101/119 |
| *Bimpse* | 31/1026 | 103/1070 | 80/119 |
| *Naptu* | 44/1026 | 109/1072 | 94/119 |
| *Nooles* | 27/1026 | 117/1072 | 61/119 |
| *Garple* | 48/1026 | 125/1072 | 69/119 |

Both pronunciations of *Pibler* worked on clean requests. We caught 229 of 238 *PIB-ler* calls and 218 of 238 *PIE-bler* calls. In simulated rooms those numbers fell to 196 and 192.

With [the first ten names listening](https://wakewords.iterate.com/packs/bootstrap/69e7f919a11a900bb01d81418e202fc32ddc1dd92494adc435f7249eb182c06c-game-test.json) to 20.6 hours of recorded speech, *Computer* and *Itty* woke twice each and *Jeeves* woke once. None of the other names woke. We need a wider range of voices and real rooms before we can say how often this will happen at home.

## Follow the work

The [run history](https://wakewords.iterate.com/runs?word=pibler) links to the actual timestamps, numerical weights, settings and speech token counts. The [cost chart](https://wakewords.iterate.com/open?word=pibler#costs) counts paid synthesis once, including discarded attempts, and shares fit time among the names trained together. Cost is estimated from measured requests. For this first set of seven names, 1,051 Gemini requests used 5,344 input tokens and 28,556 audio tokens. At the recorded rates that comes to about US$0.26 for that speech generation. Power and local hardware costs are unknown.

The [scheduled agent’s instructions](https://wakewords.iterate.com/training.md) explain how new ratings and opt-in recordings lead to better prompts and new experiments. A missed word might lead to a shorter request. A false wake could lead to another phrase that sounds similar. The game applies the plan on your device. You decide when to move to the next line.

[Source code](https://git.iterate.com/repos/wakewords) · [Download models](https://wakewords.iterate.com/open?word=pibler) · [Questions and answers](https://wakewords.iterate.com/faq)
