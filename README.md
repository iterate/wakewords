# Wake words

[Website source](https://git.iterate.com/repos/wakewords) · [Training runs and agent logs](https://wakewords.iterate.com/runs) · [Training instructions](https://wakewords.iterate.com/training.md)

## Run the game locally

Use Node.js 26 and npm. The repository includes the film, fonts, detector, weights and synthetic test fixtures. You can build and test without an account, microphone, Docker or API keys.

```sh
git clone https://git.iterate.com/repos/wakewords
cd wakewords
npm ci
npm test
```

Run `npm run dev` to play with local storage. This uses the same app, reducers and projections with a [local test transport](test/lib/local.ts). It has no connection to the production mind, trainer, or bucket. Leave production credentials out of the environment. See [running the userspace app](mind/README.md) for the live setup.

### Reproduce a training run locally

On macOS or Linux, install a C99 compiler and Python 3.12. From the same checkout after `npm ci`, run the following commands.

```sh
python3 -m venv .venv
. .venv/bin/activate
python -m pip install numpy==2.5.5 soundfile==0.14.0
npm run test:trainer
```

This compiles the C trainer, passes synthetic speech through the local Worker and checks the generated weights and run log. It also trains twice with the same seed, compares SHA-256 digests and prints the result. The provider replies are fixtures. No provider keys, Docker, microphone or contributed recordings are needed. The test removes its temporary files on exit. Compare the two digests on one machine. Compilers and math libraries can change the bytes across machines.

The code on both Git hosts has the same source tree. The Iterate mirror begins with a snapshot to keep superseded film exports out of a new clone. Its commit messages identify the original revisions on [GitHub](https://github.com/iterate/wakewords).

[Watch the film and test wake words](https://wakewords.iterate.com/) · [How it works](https://wakewords.iterate.com/about) · [Propose a word](https://wakewords.iterate.com/propose) · [Open models and public clips](https://wakewords.iterate.com/open) · [Public feedback](https://wakewords.iterate.com/dashboard) · [Try the names on a phone](https://wakewords.iterate.com/?test=1) · [Download the starter pack](https://wakewords.iterate.com/packs/iterate-pack.ikww) · [Catalog and hashes](packs/index.json)

Pause for about a second, then say a phrase on its own or start a request with it. Try “Computer, set a timer for five minutes.” Say “We need to iterate on this” in conversation to check that the detector stays quiet. The page detects wake words locally. It does not execute commands.

The [game](https://wakewords.iterate.com/) runs all active detectors together. A link can focus the prompts on one name without hiding false activations by another. The original pack keeps its earlier prefixed detectors for archived comparisons. The [Nicknames pack](packs/names.ikww) adds seven names. The [Friends pack](packs/friends.ikww) adds *Sir*, *Mom*, *Oi*, *Clippy*, *Pickles* and *Alfred*. Try [*Tuckle*](https://wakewords.iterate.com/?test=mix&words=tuckle), a standalone model trained from a community suggestion. The [bootstrap guide](tools/bootstrap/README.md) and [agent skill](web/public/skills/bootstrap-wake-word/SKILL.md) explain how to make a new one.

| Say | Game ID | Default route |
| --- | --- | --- |
| Computer | `computer` | `/agents/computer` |
| Iterate | `iterate` | `/agents/main` |
| Jeeves | `jeeves` | `/agents/butler` |
| Itty | `itty` | `/agents/itty` |
| Bifbof | `bifbof` | `/agents/bifbof` |
| Pibler | `pibler` | `/agents/pibler` |
| Bimpse | `bimpse` | `/agents/bimpse` |
| Naptu | `naptu` | `/agents/naptu` |
| Nooles | `nooles` | `/agents/nooles` |
| Garple | `garple` | `/agents/garple` |
| Sir | `sir` | `/agents/sir` |
| Mom | `mom` | `/agents/mom` |
| Oi | `oi` | `/agents/oi` |
| Clippy | `clippy` | `/agents/clippy` |
| Pickles | `pickles` | `/agents/pickles` |
| Alfred | `alfred` | `/agents/alfred` |
| Tuckle | `tuckle` | `/agents/tuckle` |

## The headline and film

For optional offline narration, run `npx -y @elevenlabs/cli@latest onboard init` in this checkout. Keep the resulting key in a private, ignored `.env`. With Node 26 and `npm ci`, run `npm run narration -- "Your short line"`. A new line uses ElevenLabs credits. Repeating the same line reuses the saved MP3 under `~/Movies/WakeWords/Source/narration-check`. The adjacent JSON has the voice, model, timestamp and digest. The website and trainer need no ElevenLabs key. Keep this audio separate from model development, training and evaluation.

The homepage opens with **_Computer_, wake up!** and one play button, including on a return visit. The other requests live in [examples.js](web/public/js/examples.js). The monitor stays asleep as the requests change. The computer replies to the first call of its name in the film. The bubble pauses while the film plays or the test runs. Press **A** to hold a line. With reduced motion on, the first line stays in place.

[words.js](web/public/js/words.js) marks wake words in the same typeface as the surrounding text. Italics and colour distinguish them. The game and the Studio put quotes around the whole line to say and leave model labels unquoted. The animated illustration and the microphone, review and contribution screens share the [CRT’s expressions](web/public/js/crt.js). Use `spoken(text)` for mixed copy and the `wake` class for a single name. Prompts, events, transcripts and export files keep their original text.

Tap Play or the illustration, or press **Enter** or **F**, to watch the 51.5-second film in place. Choose **Skip** or press **K** to jump straight to the mic check. Tap the film to pause and show controls. **Esc** returns to the cover. With JavaScript disabled, the same play icon opens the captioned video on the [watch page](https://wakewords.iterate.com/watch). The game needs JavaScript.

The last frame becomes the real mic check. Only pressing the mic button or its keyboard shortcut requests access. If you passed the check earlier in this tab and skip the film before its final instructions, tapping the mic takes you straight to a phrase. Scorecards and their live updates load below the mic check.

The computer reacts to six names, including *Jeeves*. At 0:19 the narrator explains why training needs so many examples of human speech. Ten names appear together. At 0:33 a player reads a line, rates the result and chooses to upload a recording. The final scene explains how those samples improve the models and invites anyone to download them for their own projects. The animated example shows the spoken line first. The rating controls appear after the computer answers, followed by the optional upload. The game and the film use the same *Jeeves* “Yes?” recording.

Pause and choose **… → Film notes**, or press **N** during playback, to step through frames with **J** and **K**. Save a comment at a moment, tap its timestamp to return there, or tap the text to edit. **Copy notes** puts the cut number, times and comments on your clipboard for pasting into a chat. Notes stay in this browser, separate from test feedback.

On iPhone and iPad the homepage, watch page and embedded player play the original animated scenes in a canvas with the final soundtrack on a Web Audio clock. The canvas draws at phone display density, from 1080 to 1440 pixels wide. The game scene draws the same computer and text directly, so the player can seek anywhere with no extra screen recording to fetch. Rebuild the scenes after rendering the master with `node tools/inline-motion.mjs /path/to/Studio`. The script checks the master digest and needs FFmpeg and cwebp. Other browsers use the 1080 × 1350, 30 fps stream of the same cut. If a browser blocks sound, tap **Sound on** or press **U**. A failed start offers **Retry** or **Open video**. The editor and download use the 60 fps master. After updating `web/public/wakewords.mp4`, run `sh tools/inline-film.sh` and commit both files with the updated captions.

The cover has 480, 810 and 1200 pixel versions. The preload and image use the same source list to avoid a double download. Regenerate both smaller versions with `tools/inline-motion.mjs` after replacing `web/public/film-hero.webp`.

Run `npm run build` after changing the browser code. It emits a small independent intro player and a separate training bundle with the release catalog and benchmark. Charts and live ratings load when the player reaches the mic check. A slow live query cannot block the charts or film. The page holds the first play tap while the player arrives and retries a failed download once in place.

On arrival, the homepage and watch page buffer the film in the background when data saving is off. On iOS the player prepares artwork and audio bytes. Play starts playback and unlocks sound. The [preview gallery](https://wakewords.iterate.com/previews) compares five link cards with square crops and the player preview.

The homepage, watch page and word invitations share a 1200 × 630 image card on X. The film plays on the website. The 60 fps master remains available as a download. The isolated player at `/player` loads no microphone code or analytics. It keeps a native player with captions when scripts are disabled. Share the bare homepage for the full experience. Word invitations keep their specific test and selection.

### Public discovery

Request the homepage with `Accept: text/markdown` or open [llms.txt](https://wakewords.iterate.com/llms.txt) for current synthetic trial scores. Each link opens the corresponding practice deck. The [public API catalog](https://wakewords.iterate.com/.well-known/api-catalog) lists the read-only OpenAPI description. [Search](https://wakewords.iterate.com/.well-known/search?q=Jeeves) matches the public index only. A compatible browser can search it through WebMCP. The [comparison guide](https://wakewords.iterate.com/.well-known/agent-skills/compare-wake-words/SKILL.md) shows how to compute both error rates and preserve the split between matched tests and volunteer feedback.

## Testing and contributing from a phone

Open [the test](https://wakewords.iterate.com/) and press Play. Watch the introduction or choose **Skip**, then tap the mic and allow access. At the mic check, say “hello” and tap **Continue** when the character turns green. The mic check measures sound level and saves nothing. **Check microphone** in the menu repeats it. If the in-app browser blocks the mic, tap **Copy test link** and open it in Safari or Chrome.

Read the line in quotes aloud. A direct call at the start of a sentence should wake the computer, even after another sentence. Try “It’s late. *Computer*, lights out.” A mention like “It’s late. My *computer* is on.” or a similar sound should let it sleep. The waveform follows the microphone. The grid shows every detector’s response and threshold. A wake lights up its name and plays the same “Yes” as the HAVPE, bundled locally so it can start on the first detection. When the buttons appear, tap **Correct** to confirm the result, **Missed it** for an expected wake that never came, or **False alarm** for a mistaken activation.

The current line waits for you. No timeout, silent interval or automatic guess submits a label. When several activations appear, rate each one, including repeats. You can change a rating until you resolve the last one. Reports without usable speech stay out of the audio training labels. Free listening also lets you mark a missed name.

Tap **Mute** to give instructions and **Unmute** to resume the same line. Desktop buttons show key hints. Press **Enter** to start or continue from the mic check, **Space** to toggle the microphone, **J** for Correct or **K** for a miss or false alarm, **H** for your recordings and **?** to show shortcuts for the current controls. **Stop** releases the microphone.

An activation plays the board’s “Yes?” immediately. **Stop** or **T** ends the game, closes the mic and then plays the matching “Bye.” Finishing a fixed test or choosing **End game** while paused does the same. Switching apps pauses silently. The speaker button silences both replies.

The [FAQ](https://wakewords.iterate.com/faq) explains who built the game, how clips are used and what training costs.

### Play on

- **Mixed practice.** The [default test](https://wakewords.iterate.com/) keeps drawing requests and similar-sounding lines until you stop. Try [two words](https://wakewords.iterate.com/?test=mix&words=iterate,jeeves) or [every name first](https://wakewords.iterate.com/?test=1). Each six-line set has three calls and three contrasts. Two lines in the opening set start with the same short sentence. In longer sessions we spread those pairs out so a single-name link still gets conversations several minutes in. A new player sees calls paired with mentions of the same name, then near sounds and challenges suggested by the training agent. Retries preserve the balance. Each name’s two decks reshuffle independently. Ratings always reflect actual outcomes.
- **Sharing a practice deck.** Use [one word](https://wakewords.iterate.com/?word=jeeves) or [several](https://wakewords.iterate.com/?words=computer,iterate). The bubble and scorecards use your selection while every detector keeps listening. Old invitations map each prefixed name to its bare name, with duplicates removed.
- **One invitation.** The game offers to upload once per browser, usually after six lines. **Listen & see what’s shared** previews the recording and data. Either choice resumes play. **Upload recordings** sends the approved recording, then one file per rated line. The corner shows the number of lines received by the server. The automatic invitation stays dismissed on later visits. Uploads start off each time. Use **G** or the toolbar to change that. Stopping or interrupting play ends permission. Unfinished lines stay local. Anyone can reuse approved clips and labels under CC0. Get everyone’s permission first.
- **Stars** count one point per new, replay-verified clip, including clips awaiting review, on this device. Rechecking the same receipt in [History](https://wakewords.iterate.com/studio#sessions) doesn’t count twice.
- **Focused tests.** Try just [“Iterate”](https://wakewords.iterate.com/?test=1&words=iterate), [two commands](https://wakewords.iterate.com/?test=commands&words=iterate,jeeves), [false wakes](https://wakewords.iterate.com/?test=quiet) or one of the [tricky lines](https://wakewords.iterate.com/open?word=iterate#practice). **More lines →** takes you from a finished short test into mixed rounds for the selected words.
- **Similar endings.** [Try four short lines](https://wakewords.iterate.com/?test=endings&words=iterate) in your usual accent. “Iterates” and “iterated” should stay quiet. *Iterate* on its own or at the start of a command should wake the computer. The same phrases work [one line at a time](https://wakewords.iterate.com/?test=mix&words=iterate&phrase=p7ca339b5) and in [Studio](https://wakewords.iterate.com/studio?script=endings).
- **Focused results.** When a focused test ends the mic turns off. The score counts the detector’s correct and incorrect decisions. Tap **Contribute recording** to help train and test the models. Only **Share test & publish clips** confirms a new upload. **Keep it local** leaves the recording on your device.
- **Review this test.** Listen back, check each phrase or **Edit ratings** before contributing. **Share score** includes the result and a link to the same test. **Copy results** copies each outcome and the short pack hash without audio. **See all scores** opens the community dashboard for those words. The top-right menu has **Test again** and the other modes.
- **Invite someone.** Open **… → Choose words**, choose one or more names and select a mode. Tap **Try these words**, **Copy link** or **Share**. Direct links support `test=mix`, `test=1`, `test=commands`, `test=quiet` and `test=free`. Only the selected detectors run. Multiple names need just one shared download. Each selected model is checked against the standalone hash before assembly.
- **Other options.** The menu at the top right has free listening, ratings, downloads and training campaigns. Sound starts on. The speaker button remembers your choice. The mic check, a wake and a completed round have different sounds. Reduced motion turns off the character animations.

[Compare the releases](https://wakewords.iterate.com/?test=1&compare=1) or add `&compare=1` to a guided link. The same frames feed both versions. Rate the current release. **Review this test** lists up to four detections per prompt for each version, including accidental wakes. Comparison results stay local unless copied. “Previous” uses the matching names from the original IKWW1 pack.

The mic starts only after permission. The page waits for 200 ms of input before showing the first prompt. If the microphone level stays very low, check the input. If it says **Too loud**, move back a little. Calls and app switches release the microphone and cancel sharing for that recording. Tap **Resume** to record the same line again or **End game** to leave. The interrupted audio stays local. A new recording starts with sharing off.

Spoken tips explain **Continue** after the mic check and offer help with reading and rating if you pause. A tap interrupts them. Each tip plays at most once per tab after you finish hearing it. The speaker button (**S**) controls both tips and replies. Tips pause the input track, captured clock, recording and detectors together. Neither audio nor activity from the mic check counts toward a round.

### One local recording per test

The mic feeds the detector and one local recording. **Mute** disables the audio track and pauses both the recording and detection. The browser can still show a permission indicator until **Stop** releases the stream. The page discards 200 ms of queued input on resume and resets the detector at the same boundary during replay. The preview and server trim clips at prompt boundaries, pauses and the computer’s replies. A voice reply reserves 700 ms including echo time. The older two-note chime reserves 320 ms. The full recording can include the replies.

Detections and ratings count automatically. Audio stays on the device unless you opt in to sharing. Each complete round has its own recording. **Listen back** plays the recording. Open [History](https://wakewords.iterate.com/studio#sessions) to review or remove it.

Tap **What would I share?** below the score, or **Preview audio and data** in the confirmation or History. Play the entire WAV, then play the exact short clips that qualify for public sharing. Check your prompts, detections, ratings and optional answers. **See the exact data** shows the timeline and **All fields as JSON** shows the full upload header. Previewing stays local. To listen before deciding, wait until the mic is off. After sending, open **What did I share?** in History to check your local copy.

In custom Studio tests, you can also opt in while the mic is on. Tap **Contribute to training** and confirm **Publish clips when I finish** to send the whole recording, including earlier speech, when the test ends. Tap **Cancel sharing** to change your mind before then. An interruption cancels sharing. The choice resets for each test. Include only people who agreed. Optional details cover accent, distance, background sounds and the first T in “Iterate”.

A contribution includes the 16 kHz WAV, background audio, test settings, prompts, ratings, any enabled transcript and tag, and a random browser ID. The team uses the full submission privately to review and replay the test. New contributions authorize publication of the resulting models and the **rated voice clips and labels**. Anyone can copy, train on or redistribute these clips, including commercially, under [CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/). Windows can overlap or cover most of a short test. Other people can keep copies even if a clip leaves the list. The full session file, transcripts, tags, browser ID and optional answers stay private. Previous private permissions remain private. A retry reuses the same submission. If another tab changes a test, **Review changes** opens the latest recording for a fresh decision. Deleting a local copy leaves an already donated copy in place. Private Forge training runs in the browser. Optional word timing via OpenAI and sharing a correction are separate choices.

### Proposing a word

[About](https://wakewords.iterate.com/about) plays two [synthetic examples](test/fixtures/README.md) through the actual *Iterate* detector without using the mic or adding public scores. Anyone can [propose a name](https://wakewords.iterate.com/propose) and explain why without an account. Each accepted submission appends an event to the proposal context. The proposal inbox stores the text and submission time, collapses duplicates and caps intake. Only site owners with the wildcard grant can review and archive proposals in [Manage](https://wakewords.iterate.com/manage). A suggestion never triggers a training job or appears in a public deck.

## Scripts, invites and history

[Custom scripts](https://wakewords.iterate.com/studio) use the same recorder with **Mute** and **Unmute** for pauses. To invite someone, open **Words & links** on the [dashboard](https://wakewords.iterate.com/dashboard). Select one or more words, choose a test and tap **Play**, **Copy link** or **Share**.

| Test | Invitation |
| --- | --- |
| One name | [“Iterate”](https://wakewords.iterate.com/studio?words=iterate&script=words) |
| Four commands | [*Iterate* and *Jeeves*](https://wakewords.iterate.com/studio?words=iterate,jeeves&script=commands) |
| Multiple words, free listening | [“Computer”, “Iterate” and “Jeeves”](https://wakewords.iterate.com/studio?words=computer,iterate,jeeves) |
| Six commands and three near misses | [Full script](https://wakewords.iterate.com/studio?script=full-suite) |
| Clear and tapped T | [“Iterate” pronunciation](https://wakewords.iterate.com/studio?script=british-t) |
| Follow two words on the dashboard | [“Iterate” and “Jeeves”](https://wakewords.iterate.com/dashboard?words=iterate,jeeves) |

Use the game IDs above. The archive also supports `ok_computer`, `ok_iterate` and `ok_jeeves`. `word`, `words` and the original `models` parameter accept comma-separated or repeated values. In the Studio, a selection restricts the active detectors and the preset prompts. On the game page it focuses the prompts. Unknown words are skipped with a warning. An entirely unknown list does not open a microphone test. The original links starting with `/?script=` or `/?models=` still work. [Share](https://wakewords.iterate.com/studio#share) supports custom prompts, optional tags and QR codes for standard scripts. A link can be copied and logged. Keep private material out of tags and prompt text.

1. Tap **Try it**. Read each line. Tap **Correct** or **Wrong** on a wake, or say “yay” or “nay”. A guided preset scores a miss or correct silence after speech stops. A custom prompt without a target has no automatic label. **Space** mutes or resumes the mic. **Next** or **Finish** (**J**) leaves pending detections unrated. In free listening you can tap any word to report a miss.
2. The final answer or **Stop** opens the recording. Play back the waveform and jump to a detection or prompt. Change a verdict, remove it, or add a missed phrase or correct silence using the playhead. [History](https://wakewords.iterate.com/studio#sessions) lets you reopen, download and delete local takes. They are capped at five minutes each and autosaved in IndexedDB. If browser storage is blocked they can be lost on navigation. Live transcription is off by default. Turning it on sends utterances to OpenAI via iterate during the take.
3. If you kept a recording local, you can still choose **Share audio**, check permission and tap **Share test & publish clips**. A receipt confirms storage. After replay, open the recording in History to see how many clips qualified, how many are public and which split they went into. The receipt check returns counts and split only. It cannot download a recording.

## Follow each word

The homepage lists all playable wake words. Older practice links select the corresponding bare names. The score is balanced accuracy. We average the percentage of commands that triggered correctly and the percentage of negative examples that stayed quiet. Each gets half the weight even when the trial counts differ. Higher scores are better.

Hover over the line or use the arrow keys for a model’s score. Open a card to compare **False positives** and **False negatives** on the same scale. Lower rates are better. The detail view includes counts, the cause of each missed cue and shortcuts to the deployed model and the best result for each error rate.

- False positive rate is the share of near-sounding and mid-sentence negative trials on which any detector in the six-word pack woke. Examples are grouped by the word being tested.
- False negative rate in the timed benchmark is the share of commands without exactly one correct wake within 140 ms before to 150 ms after the estimated word end. The breakdown distinguishes silence, incorrect, early, late and repeated wakes.
- Each rate pools counts from clean and simulated rooms before division. The denominator is trials in that class, never hours or all trials combined. A dash means there is no usable denominator. [Recorded speech, pause sensitivity and false wakes per hour](BENCHMARK.md) are separate checks.

[The export](tools/benchmarks.mjs) checks the candidate hashes, equal trial counts and shipped results. Rows follow experiment order. They include unreleased experiments. Generate `web/public/packs/history.json` with `node tools/benchmarks.mjs "$RUNS" chosen pause duo2 reliable contextual aware steady wide clear wide-extra-52 twin`. Use the original frozen protocol and replace the candidate list when releasing a new pack.

## Spot failures that happen on the phone

A successful download can still leave a player with a broken film or detector. In the site’s edge logs, count `POST` requests returning 204 for each `/_fault/` path. The only codes are `intro` (startup script), `film` (playback), `game` (game script), `models` (detector setup), `audio` (audio setup) and `save` (local checkpoint). The browser sends an empty request once per affected step on the page. It omits credentials and strips the path from the referrer. Permission refusals, background tab switches and successful retries don’t send separate reports.

Like any public HTTP count, this can include synthetic traffic and miss devices that are offline. The edge responds directly, even when the mind is unavailable. No context or game event is created.

## Read the public feedback

The game is a [userspace app in the Iterate mind](mind/README.md). Visits and sessions create no contexts. A rating appends `wakewords/feedback-submitted` to `/wakewords`. Its [stream processor](mind/app.ts) updates the dashboard, practice statistics and review queue. A word that needs a review has its own reusable log under `/wakewords/words/`. All players contribute to those same words. [How one thousand viewers share the app](mind/README.md#viewers).

The [chart gallery](https://wakewords.iterate.com/charts) and the [Iterate canvas](https://dash.iterate.com/wakewords) share the same four widgets. Pick a word and open a chart to share its link or use **Add to canvas**. [Widget API and data sources](mind/README.md#charts).

The [dashboard](https://wakewords.iterate.com/dashboard) shows ratings for all active names. The original release retains its full benchmark and all six output heads for reproducibility. **Filters** selects today, seven or thirty UTC days, the source (past hold-to-talk tests, other short tests or custom tests), and full pack, selected words or tuned thresholds. **Export CSV** exports the filtered counts. A change refreshes the visible page. If live updates are blocked, the page reconnects every 30 seconds. Each recent session displays only day, mode, settings and per-word totals. The same tester can contribute more than once. The short test counts a fresh guide as a new run. Comparisons omit the current run and use the same source, mode and settings category. Different rooms and voices can make results vary.

- The dashboard divides false wakes by false wakes plus correct silence, and misses by misses plus correct wakes. Each session also shows the count of successful decisions. Feedback includes spoken and manual votes and automatic results after a spoken prompt without a detection. Unrated detections, skips and recording donations do not increase the denominator. If another phrase fires, the public event identifies the fired card and, when available, the intended word. A session appears once it has a rating.
- `POST /api/events/<release SHA-256>` accepts only a UTC day, two fresh random tokens (one test and one editable interaction), revision, source, mode, settings category, word, target, outcome and an optional known phrase ID for mixed practice. No persistent browser ID, cookie, name, free text, voice, transcript or recording identifier is needed. Retries use the same revision. The latest edit wins even if it arrives first. Retries are best effort with a bounded queue in memory. Disconnecting and closing the tab can lose an event.
- `GET /api/dashboard/<release SHA-256>` returns aggregate rows and session scores, without the tokens. The dashboard returns up to 5,000 recent summaries. Word totals include the full 30 days after recovery. Partial results are flagged. The reporting window is separate from storage retention. Reports are self-submitted and unverified. The earlier scorecard endpoint and recording campaign totals are separate and are never added into these events.
- Voice contributions use a different path. A random browser ID groups donations from one browser into a stable training or evaluation cohort across all names. It does not prove a unique speaker. Review the split before training. A public rating alone cannot become a training clip.

## How a contribution becomes a candidate

One test emits audio frames and dated events locally. [The recorder](web/public/js/take.js) keeps the audio and review timeline. A public rating and a contributed recording have independent identifiers and permissions. The app appends events to one shared context. R2 holds the actual files. The recording event contains an opaque reference, with the receipt and file path kept outside the log.

- Each accepted rating updates [a SQLite index](web/activity.ts). The highest revision wins even when a correction arrives before the original. The home query reads totals only. The dashboard adds up to 5,000 recent session summaries. [Live queries](web/public/js/live.js) subscribe before reading and refresh after reconnecting. Server-sent events only identify the view that changed. The projection commits each offset with its SQL changes. Older archived releases can still read their original R2 history.
- A recording queues one job by immutable receipt. The service checks permission and cohort again, reconstructs the selected bundle and [replays](web/replay.js) the full 16 kHz stream. Custom thresholds, mismatched results, unanswered prompts and silent windows stay out of automatic fitting. A standalone campaign clip can supply raw audio to a new neural network. It has no continuous detector trace.
- [Feature extraction](web/features.js) uses the compiled detector from the browser. [The split](web/public/js/cohort.js) reserves roughly one in five new browsers for a blind test. One in five of the rest goes to validation. A browser ID cannot establish speaker identity. The [training index](web/dataset.ts) rejects identical PCM across splits, takes up to 64 labelled windows per recording, 32 per browser per split and 1,024 per word per split. A test example is counted but never used to fit or rank candidates.
- [A word processor](mind/coach.ts) handles each review. Practice reads the current deck. Prompt ratings, verified clips and owner edits schedule work on the shared Iterate clock. Changes coalesce for 15 seconds. A persistent queue spaces starts at least 30 minutes apart across all words in the pack, including retries and owner requests. Private conversations can queue work and cannot initiate a fit directly. After a service failure the scheduler makes one later retry. Otherwise the agent sleeps until the next change. A local seed bank keeps tests playable offline. The [phrase processor](web/curriculum.ts) counts misses and false wakes over 30 days and rotates new lines alongside recurring failures. The detector runs locally. The planner sees aggregate evidence and approved lines.
- The [audio check](web/screening.ts) sends up to eight newly opted-in public training windows to OpenAI GPT-6.3 Astra per run with `store: false`. It sees the target name and hears short WAVs without seeing prompts, labels or detector results. Private recordings, validation and test examples stay outside this call. For new public training misses, a clear independent address can confirm the label. The public clip records `verifiedBy: "astra"`. Ambiguity and contradictions cause a reversible exclusion. No audio enters the public agent log. Until checked, these windows are withheld from training and downloads. Invalid decisions leave them queued. The [index](web/dataset.ts) checks each crop for overlap across splits and deduplicates it. The neural network and public manifest use the same audio digest. The original replay features still drive calibration. No existing release or historical clip is rewritten.
- The editable policy lives in [the public training instructions](web/public/training.md). A turn can wait, refresh practice or request training and publication. The tools enforce access, cohort separation, allowed actions and artifact checks. Training needs positive and negative training examples. The model can request a lighter fit for sparse data.
- The [calibration](web/readout.ts) fits five weights to the frozen detector's outputs from replayed sessions. Private manifests stay in R2. The latest 12 candidates face the same validation windows. A score needs at least ten examples of each class and three validation browsers. These scores measure labelled windows. They cannot estimate all-day false wakes.
- The [neural trainer](web/network.ts) takes up to 24 public training examples per class and 12 separate validation examples per class into the single-word C99 trainer in the [Iterate sandbox](tools/sandbox.mjs). Each successful distinct fit publishes checked weights automatically. A calibration file and a single-word IKWW1 detector are separate experiments. The live IKWW2 pack and devices keep their current versions.

[Analytics SQL](mind/metrics.ts) reads public observations through `itx.telemetry.query` on the Iterate mind. Each metric has a stable series per public bucket. The latest version wins on corrections and retries. [The read models](web/insights.ts) keep comparable evaluation cohorts separate. If a query is sampled, delayed or unavailable, the site shows the last exact projection and identifies its source. Requests that exclude a private session and the publication ledger stay in the app.

## Public training runs

[Training runs](https://wakewords.iterate.com/runs) shows one word at a time. Select a word and use **Link to run** inside any entry to share its steps, costs, weights and exact instructions. Run numbers are scoped to the word and the current pack. Links include the pack prefix so a new pack cannot silently reuse an old run link.

The live view joins each public receipt to [a projection of the scheduler’s journal](web/journal.ts). It includes UTC event timestamps, the actual scheduled reply, model, numeric screening decisions, token counts and training results. The API is [available as JSON](https://wakewords.iterate.com/api/open/costs/computer?log=1). Use `runBefore` for older pages. Model output is displayed as text. The earliest scheduled replies predate token accounting. Missing measurements remain unknown. The journal excludes private chats, sample IDs, prompts, audio, raw provider errors and internal reasoning from this view.

After `npm test`, paste a shared run link into the checker. For example, the following command verifies the method digest, adds up the recorded charges and checks every published artifact in the first *Computer* run. It also reproduces fully public calibrations. It uses no credentials and downloads no volunteer audio.

```sh
node tools/check-run.mjs 'https://wakewords.iterate.com/runs?word=computer&run=1&pack=128363755a37'
```

Follow **Instructions** on a run for the content-addressed Markdown. The release records the input hashes, labels, fit settings and validation cohort. `npm run verify:live` compares hashes and reproduces fully public calibrations. A model can depend on older private calibration features, a removed clip, a non-deterministic API call or an unavailable training environment. In those cases the published weights and available evidence can be verified without claiming a bit-for-bit re-fit.

The original joint training runs have wall times and weights. Model history compares detector builds on the same synthetic trials. Select a separate comparison for published experiments. A result requires the exact tested model. Scores on volunteer recordings are grouped by validation set and kept separate from synthetic tests. Publishing a candidate leaves the live model in place.

## Measuring cost and volunteer time

[The replay report](COMMUNITY.md) covers the released detectors and their training costs. **One detector** compares one live detector and successive community fits on the same synthetic speech, with only that name listening. It uses [pinned inputs and counts](web/public/packs/solo). In [Costs](https://wakewords.iterate.com/open?word=computer#costs), **History** tracks the original builds. **Detectors** compares six experimental networks running together with the live pack. **Clips** tests the calibrations on the same short audio windows as the live model. Each comparison has its own metric and uses the exact hashes in [the replay](web/public/packs/replay.json). A newer release cannot inherit a previous score.

Open [costs for “Computer”](https://wakewords.iterate.com/open?word=computer#costs) or select a chart below the mic check and follow **Costs**. Compare false positive and false negative rates against date, fit minutes, estimated spend or volunteer minutes. Keep the synthetic benchmark, each neural validation cohort and the calibration replay separate. A series needs the same evaluation set. The volunteer chart waits for ten wake examples, ten quiet examples and three browser IDs in validation.

[The training instructions](https://wakewords.iterate.com/training.md) contain the agent prompts, training parameters, checks and accounting method. The build validates the settings. Every new run records the file digest and a dated rate table. A release links to its archived instructions at `GET /api/open/methods/<sha256>.md`. Changing the current settings leaves existing weights, manifests and instructions intact.

- `GET /api/open/costs/<word>` gives aggregate time, work by stage, daily totals, run receipts and per-release snapshots. Page backwards with the returned `runBefore` or `before`. Use `shared` for work without a public word. `estimatedNanoUSD` is the sum of the priced original speech and metered model work, in billionths of a dollar. Separate Forge and Studio tools have their own lines.
- Each attempt starts a receipt before a paid request. Failed, unpriced and unfinished work stays visible. Estimates use provider list prices. They omit plan credits, idle capacity, local power, unmeasured CPU and ongoing storage. A container interval measures request time. Never sum stages with their run totals.
- [The initial archive](web/initial-usage.json) counts cached speech once and allocates the logged joint fits across six outputs. Rebuild on the original volume with `python tools/initial-usage.py LAB LOGS`. The script checks the candidate hashes and uses original modification times. Earlier token counts and missing training logs cannot be reconstructed from the weights.
- Anonymous practice time counts an unmuted prompt once, including when the recording stays local. Verified contribution time uses the prompt timeline or the union of free-listening windows. It splits shared intervals across labels. These totals overlap. The **All six words** total deduplicates recordings and browsers across the six outputs. Browser counts approximate contributors. No recording key, contributor ID, prompt, chat or audio enters the cost report.

## Download a release or dataset

[Open lab](https://wakewords.iterate.com/open) lists detectors, original numeric tensors, community releases, SHA-256 checksums and labelled WAVs by word. `GET /api/open` indexes the frozen archive. `GET /api/open/releases/<word>` and `GET /api/open/clips/<word>` return pages of 50. Pass the returned `after` as a query parameter until it is null. A new snapshot uses an empty destination and checks the byte limit, split, label and SHA-256 of every PCM stream before writing its manifest.

```sh
node tools/dataset.mjs iterate ./iterate-data
```

Use only the training split to fit a model. Fetch a fresh snapshot before each experiment to pick up corrections and removals. Original corpora have their own terms, listed in the [training lab](https://git.iterate.com/repos/kit/tree/main/wakeword-lab). The [numeric exporter](tools/model-release.py) takes a directory of run outputs and a new staging folder. Review its `models.json` and copy it into `web/public/packs/`. Run `node tools/release.mjs STAGING_FOLDER` with the R2 credentials below before deploying the site. It checks every content hash before upload and again on readback.

An automatic miss means the app expected a wake and heard none. The speaker might have paused or said something else. Public clip lists mark unconfirmed misses in training and validation with `pending: true`. Preserve their split and leave them out of fits and scores. The full dataset download preserves this flag. Published experiments keep the inputs they used at the time.

## Manage a word

For a possible miss, listen to the clip. Choose **Confirm miss** if the name was spoken as a request. If another phrase should stay quiet, change the verdict. Eject partial speech or an ambiguous clip. Restoring a clip preserves its review state. Pending audio stays out of both trainers and validation until checked.

[Sign in](https://wakewords.iterate.com/manage) with the app’s identity-only OAuth client. Membership and ownership are checked server-side for each request. Configure the private Worker secret `WAKEWORD_OWNERS` with a JSON object such as `{"*":["member-id"],"jeeves":["another-member-id"]}`. An explicit word grant takes precedence over the default. Use subject IDs or lowercase member email addresses. There is no automatic claiming. Only shipped words and explicitly assigned names can trigger scheduled model calls from the public site.

Play an example, compare a trim to its original, correct a label, eject it from downloads and future fits or restore it. The owner view shows the decision, model, timestamp, reason and any trim boundaries. The per-word log records decisions. Ask the agent what to collect or to run a fit. It sees your messages, recent replies and numbered sample metadata. Suggested edits require confirmation. Private conversation never supplies public prompt text. The mind’s `llm-api` processor uses the same OpenAI connection as the audio reviewer. If planning is unavailable, scheduled runs can still fit changed training sets with the local recipe.

## Private training review

Use a fresh output directory when upgrading from a two-way export. The training review excludes validation and blind-test takes. Inferred misses remain on the private timeline without becoming training inputs. Use the public index for subsequent owner corrections. Older exports that included possible misses need a fresh destination. Use Node 22.18+ with R2 read credentials in `CLOUDFLARE_ACCOUNT_ID` and `CLOUDFLARE_API_TOKEN`. Keep the destination outside public assets and version control. The operator tool reads only submitted recordings. It never uploads recordings, starts training or promotes a checkpoint.

```sh
node tools/recordings.mjs --include-clips --destination "$PRIVATE_LAB/data/astra/human" --max-mib 256 --reserve-gib 72
```

This replaces the Kit snapshot command that used the retired public listing. `--include-clips` adds authenticated Quick Test donations for the six phrases. It checks clip identity, permission version, cohort, label and sample format. It also rebuilds all 63 possible combinations of the six current models and checks that the recorded fingerprint matches a combination that includes the rated word. Prompted invitations and unversioned recordings are skipped. Omit that option for Studio alone. The tool can also take `--input` pointing to a private folder of `.iwr` files. It revalidates consent, timelines, hashes, speaker cohorts and WAVs. It replays the full take through the shipped WASM with the selected heads before exporting bounded, explicitly labelled clips under `feedback/`. Mismatched or tuned sessions stay available as complete takes for separate review. The output includes a local, private HTML review page under `studio/`. Keep evaluation speakers held out. Review training candidates with Kit’s `wakeword-lab/review.py` before deciding which clips to use.

To reproduce a candidate, take the word and 64-character filename stem from its private R2 key under `private-lab/` and run the [checkpoint verifier](tools/checkpoint.mjs) at the matching release.

```sh
node tools/checkpoint.mjs computer "$CHECKPOINT_SHA256"
```

It checks the recipe and manifest hash before reading any recordings, then replays only the referenced takes. It rejects changed labels, altered windows and holdout browsers, refits in content order and reports whether every weight matches exactly. A difference above 1e-12 fails the check. No clips or weights are written to disk. To try another network or training recipe, use the private export above and keep the same splits.

Previous session URLs under `/api/sessions` are retired for reads and writes. To preserve historical recordings for private review, run `node tools/recordings.mjs --legacy --destination "$PRIVATE_LAB/data" --reserve-gib 72` with the same R2 credentials. This verifies or creates the original private `r2_sessions/<id>/` files. It leaves remote objects untouched, refuses to overwrite a different local file and never assigns the new release permission to old recordings. The old unauthenticated importer cannot fetch them.

## What runs

[IKWW2](runtime/wake_word_bundle.h) is a portable little-endian model bundle. [`iterate-pack.ikww`](packs/iterate-pack.ikww) is **253,408 bytes** including its 32-byte header, two shared INT8 networks of 109,536 bytes each, a 32,480-byte shared verifier and six 304-byte heads. A 251,888-byte single-phrase file includes the same two networks and one head. Use the aggregate when listening for all six.

- Input is mono PCM16 at 16 kHz. The web capture path uses an AudioWorklet with a stateful 64-tap antialiasing resampler and a fallback for older WebViews. Each frame advances 320 samples.
- [The DSP](runtime/wake_word_dsp.c) applies pre-emphasis, a 512-point Hann FFT and a 40-band mel filterbank. Spectral shape after gain normalization and changes relative to recent per-band power form the 80 int8 inputs.
- [The classifier](runtime/wake_word_net.c) runs two independent fits. Each has nine causal residual blocks, 96 channels and a 113-frame receptive field. Relative level checks over 460 ms and 1.02 s reduce scores during ongoing speech. A clear short gap or a steady noise floor can restore part of the score. The pack stores the profile for each phrase.
- When the recent noise level is stable, the classifier also considers a version of the features with less background energy. Both versions use the same FFT and model weights. The program averages the two Q16 network outputs for each version, takes the higher score and applies the trailing mean for the word. The highest qualifying score proposes one route.
- A second network checks 400 ms of unfiltered features around the proposal. It can accept, suppress or wait for up to five more 20 ms frames before deciding. This helps with words such as “iterated” that start with a complete wake word. Plurals can still fire. An 800 ms shared cooldown starts at the proposal. Use the returned event to decide when to wake. The displayed scores alone cannot show a veto.
- IKWW1 remains readable. Other published phrases such as [OK tldraw](packs/ok_tldraw.ikww) still use that format. Old files for the replaced words are under [legacy](web/public/legacy/). The historical C arrays in `headers/` are also V1. Embed the binary under `packs/` for a new device. Forge and per-word training produce legacy checkpoints for comparison. They cannot replace the joint release.

### Spoken feedback in the Studio

A separate [small classifier](web/public/js/reaction.js) listens for a short English “yay” or “nay” after a wake and a pause. It runs locally, only while a decision is pending. The detector never uses this classifier to decide whether you said a wake word. The reply model compares 24 frequency bands across 32 time steps. At less than 97% confidence it leaves the choice open. You can repeat yourself, tap a button or press J or K.

The [training recipe](tools/reactions.py) uses synthetic speakers and holds speakers out by ID. On the held-out synthetic test the [quantized model](web/public/replies-v1.json) got 502 of 568 replies right, abstained on 66 and never swapped the two votes. It misread 11 of 1,170 other utterances as a vote. These results do not measure people speaking over phone microphones. In particular, background conversations and strong accents can change the outcome.

To reproduce this experiment use Python 3.12 in a fresh environment. The [input manifest](tools/reactions.sha256) pins the public upstream files by revision and SHA-256. Use the original voice repositories for each voice’s licence. No contributed audio enters this recipe.

```sh
python -m pip install numpy==2.5.5 scipy==1.18.1 torch==2.15.0 piper-tts==1.9.0 onnx==1.23.2 onnxruntime==1.32.0 requests==2.34.2
export REACTIONS="$PWD/lab/data/replies"
python tools/reactions.py fetch
python tools/reactions.py synth
python tools/reactions.py fit
```

The last step writes `votes.json` in `$REACTIONS` and prints validation and test counts for the quantized weights. Rows are true labels and columns are decisions, both ordered other, yay, nay. Only validation influences selection. For a new experiment use a fresh output folder. To reuse the same input files point `PIPER_DIR` and `KOKORO_DIR` to the cached folders.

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

The [conversation benchmark](tools/bootstrap/CONVERSATIONS.md) compares all 17 game detectors on the same requests, mentions and near sounds after different pauses. It includes a replay script and a comparison with the onset penalty removed.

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

WASM builds require Emscripten. With the prebuilt WASM, `npm ci && npm test` suffices. `npm run build` generates the Worker loader, homepage style sheet, two browser bundles and lazy TanStack Charts bundle. Wrangler runs it before serving or deploying. Node tests cover the shipped runtime, native C parity, bundle assembly, corruption, partial frames, resampling and a disposable local Worker/R2 bucket. Set `CHROMIUM_PATH` and `WEBKIT_PATH` if needed. The browser tests use synthetic microphone input and intercept feedback submissions. Check that all cases ran and none were skipped. Set `WAKEWORDS_URL=https://wakewords.iterate.com` to test the deployed site.

Training, over-the-air tests, speaker separation, calibration and ESP32-S3 simulator checks live in Kit under `wakeword-lab/`. The [fixtures](test/fixtures/README.md) have their own provenance. This repository contains the runtime, release artifacts, site and regression tests.

After deployment, `npm run verify:live` verifies the live pages, microphone modules, WASM, downloadable bundles, benchmark and six campaign endpoints against the local release. For each word it checks the latest community network and calibration against the archived method. When all training features are public it reproduces the five calibration weights without downloading audio. It also verifies the signed-out owner boundary, phrase bank, public datasets and every distinct archived network download. It submits no votes or recordings. Fetching the phrase bank can seed its first run. Set `REQUIRE_ANALYTICS=1` to require a live SQL result after ingestion.

The mobile checks resize the viewport down to 320 × 390 during the test, on the results screen and at upload confirmation. They check the layout before any automatic scrolling by the test harness. They use synthetic audio and silent oscillators. A real phone and the host app still control mic permissions. Use `node tools/social-card.mjs` with Chrome to regenerate the 1200 × 630 link preview, the home-screen icon from `voice.svg` and the 16, 32 and 48 px tab icons from `favicon.svg`.

The [invitation codes](web/public/invite) contain only public test URLs. Recreate a code with `qrencode -l Q -s 12 -m 4 -o web/public/invite/1-compare.png 'https://wakewords.iterate.com/?test=1&compare=1'` and verify with `zbarimg -q --raw web/public/invite/1-compare.png`. The modes are `1`, `commands` and `quiet`. Omit `-compare` from the filename and `&compare=1` from the URL for a single-version test. Studio codes use `studio-<script>.png` and `/studio?script=<script>` with `words`, `commands`, `full-suite`, `british-t`, `computer` or `jeeves`. The free-listening code opens `/studio`.

## License

[MIT](LICENSE)
