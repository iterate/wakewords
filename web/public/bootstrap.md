# How we train a new wake word

The aim is to recognize a name at the start of a request and stay quiet when it turns up in conversation. “Computer, turn on the lights” should wake the computer. “My computer is broken” should leave it asleep.

You can [play](https://wakewords.iterate.com/), [propose a name](https://wakewords.iterate.com/propose) or [make a detector of your own](https://git.iterate.com/repos/wakewords/tree/main/tools/bootstrap). The [bootstrap skill](https://wakewords.iterate.com/skills/bootstrap-wake-word/SKILL.md) gives an agent the same job.

## Start with a sound

Write down how you would pronounce the name, a few alternatives and words that could fool it. Keep a separate list for evaluation. For *Pibler* we made one detector listen for both *PIB-ler* and *PIE-bler*. We tested the two versions with the same voices and commands so one reading would not hide the other.

## Turn words into examples

Synthesize isolated names, requests, similar sounds and sentences that mention the name. A wake needs a precise ending. Discard unusable audio or uncertain boundaries. Make whole voices belong to just one split, even across names. A speaker used to tune thresholds must never appear on the test.

Our seven-name experiment uses *Itty*, *Bifbof*, *Pibler*, *Bimpse*, *Naptu*, *Nooles* and *Garple*. We started with Piper and added regional Edge voices and Gemini speech. We requested 15 accents. Those requests describe a delivery style. We did not verify the generated accents. All speech inputs in the paid request log are synthetic. Volunteers spent zero minutes on the initial synthetic fits.

Mix in public speech, noise, music, simulated rooms and microphone effects. Speed and pitch vary. Replay ordinary speech from the training split and keep the fragments the model nearly mistook for a name. Turn those hard examples into the next round of training.

## Choose the detector

A small neural network looks at sound in 20 millisecond steps. The names share most of the computation. Each output has a threshold and a short time window. We train with reduced numerical precision near the end so the weights can run on a small device. Compare exported detectors on development voices and background speech. Freeze the chosen weights and settings before scoring the held-out voices.

We compared eleven detectors on 96 development voices. Any detector that woke more than once per four hours of background speech on average was ineligible. We gave the usual clean and room examples three quarters of the weight and a noisy microphone test the other quarter. The [decision record](https://wakewords.iterate.com/packs/bootstrap/69e7f919a11a900bb01d81418e202fc32ddc1dd92494adc435f7249eb182c06c-selection.json) lists every detector and when we made the choice. You can [repeat that choice](https://git.iterate.com/repos/wakewords/tree/main/tools/bootstrap) from the published files without paying for voices.

## Read the scores

The homepage score gives equal weight to the share of wake requests handled correctly and the share of quiet examples rejected correctly. Click it for the separate error rates and denominators.

- A **false positive** is an unwanted wake on a similar sound or a mid-sentence mention.
- A **false negative** is a request without exactly one correct wake between 140 milliseconds before and 150 milliseconds after the name ends. The logs distinguish silence, the wrong name, early, late and repeated responses.
- Background replays count activations over hours of speech. They measure a different risk from the short, deliberately hard examples.

Each line is tested clean and in a simulated room. Each point on one chart uses the same audio and labels. The [seven-name pack](https://wakewords.iterate.com/packs/names.ikww) and the original models have different test sets. A separate replay through the browser’s C detector tests what else can fire with all ten names listening independently. The Kokoro check uses a voice family kept out of fitting and selection. Synthetic scores alone cannot tell us how well a detector will work in your kitchen.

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

With [all ten names listening](https://wakewords.iterate.com/packs/bootstrap/69e7f919a11a900bb01d81418e202fc32ddc1dd92494adc435f7249eb182c06c-game-test.json) to 20.6 hours of recorded speech, *Computer* and *Itty* woke twice each and *Jeeves* woke once. None of the other names woke. We need a wider range of voices and real rooms before we can say how often this will happen at home.

## Follow the work

The [run history](https://wakewords.iterate.com/runs?word=pibler) links to the actual timestamps, numerical weights, settings and speech token counts. The [cost chart](https://wakewords.iterate.com/open?word=pibler#costs) counts paid synthesis once, including discarded attempts, and shares fit time among the names trained together. Cost is estimated from measured requests. For this first set of seven names, 1,051 Gemini requests used 5,344 input tokens and 28,556 audio tokens. At the recorded rates that comes to about US$0.26 for that speech generation. Power and local hardware costs are unknown.

The [scheduled agent’s instructions](https://wakewords.iterate.com/training.md) explain how new ratings and opt-in recordings lead to better prompts and new experiments. A missed word might lead to a shorter request. A false wake could lead to another phrase that sounds similar. The game applies the plan on your device. You decide when to move to the next line.

[Source code](https://git.iterate.com/repos/wakewords) · [Download models](https://wakewords.iterate.com/open?word=pibler) · [Questions and answers](https://wakewords.iterate.com/faq)
