# What happens after another sentence?

15 December 2026 · [Play](https://wakewords.iterate.com/) · [Replay script](conversations.py) · [Try the false wakes](CHALLENGES.md)

In the game, try “It’s late. *Computer*, lights out.” Then try “It’s late. My *computer* is on.” A useful detector should catch the first request and ignore the second. How much does the gap matter?

We ran all 17 live detectors together on **816 calls and 816 contrasts** at each spacing. Every comparison reuses the same second sentence, sample for sample, aligned to the same 20 ms frame. Eight synthetic development voices each read six pairs per name.

| Preceding audio | Missed the name | False wake, any name | Exactly one correct, timely wake |
| --- | ---: | ---: | ---: |
| Silence | 69 / 816 (8.5%) | 54 / 816 (6.6%) | 732 / 816 |
| First sentence, 0.2 s pause | 814 / 816 (99.8%) | 35 / 816 (4.3%) | 2 / 816 |
| First sentence, 0.6 s pause | 324 / 816 (39.7%) | 28 / 816 (3.4%) | 461 / 816 |
| First sentence, 1.2 s pause | 201 / 816 (24.6%) | 21 / 816 (2.6%) | 592 / 816 |

A miss means the named detector never fired after the second sentence began. A false wake means any detector fired anywhere in a contrast, including during the first sentence. The strict final column requires exactly one activation across all names, from 140 ms before to 150 ms after the aligned end of the name. A late or extra wake can fail that test even when the name was heard.

With a 1.2 second gap, *Computer* missed 2 of 48 calls and the game falsely woke on 5 of 48 contrasts. *Tuckle* missed 8 and had one false wake. *Sir* missed 34 and had no false wakes. The game now suggests a one-second pause for three of the six openings. The others ask for natural speech. Either way, the player decides when to answer.

A greeting can fit inside the same sentence. [See how often the 17 detectors respond after “Yo”, “Hey” or “OK”](GREETINGS.md), and try matched calls and mentions.

## What if someone’s talking in a noisy room?

We repeated the 6,528 trials with reverberation and background noise. The original pattern held. With a short gap the game missed almost every call. With longer gaps, noise made false wakes much more common.

| Preceding audio in a simulated room | Missed the name | False wake, any name | Exactly one correct, timely wake |
| --- | ---: | ---: | ---: |
| Background alone | 195 / 816 | 47 / 816 | 595 / 816 |
| First sentence, 0.2 s pause | 810 / 816 | 70 / 816 | 6 / 816 |
| First sentence, 0.6 s pause | 307 / 816 | 108 / 816 | 451 / 816 |
| First sentence, 1.2 s pause | 290 / 816 | 87 / 816 | 453 / 816 |

At 0.6 seconds, 78 of the 108 false wakes included a detector other than the target. Sometimes the first sentence was enough. Across the two experiments we saw *Bimpse* fire before the second sentence after “I’m stuck.” in five different synthetic voices. This happened in at least one of many repetitions per voice. It suggests which lines to try with people. It cannot tell us how often a person saying that phrase will trigger a device.

For each voice, name and opening, the script picks a room response and a ten-second noise window from the development split. It convolves the speech with the unit-norm response and adds one quarter of the direct signal. Within the four trials for each reading, the gain and background stay fixed. The strongest five 20 ms frames of the isolated second sentence set speech level to −23 dBFS RMS. Background RMS is −41 dBFS. This 18 dB difference uses the strongest speech frames. The room can still reverberate into the pause.

## What changed the result?

The runtime lowers a score when speech immediately precedes it. In a separate local build we removed just that penalty by setting `gain[profile] = 256;` immediately after the `onset_gain` call in [wake_word_net.c](../../runtime/wake_word_net.c). At 0.6 seconds, misses fell from 324 to 134 but false wakes rose from 28 to 42. At 0.2 seconds it still missed 799 of 816. The penalty explains only part of the problem. The game keeps the original detectors and thresholds.

Piper generated each sentence separately. We joined them with controlled silence and ran the stream without a reset between sentences. A speaker’s lead-in is reused across names. Two voices saying “I’m stuck.” woke *Bimpse* before the second sentence in the shortest condition. Those two lead-ins account for all 68 early triggers in that condition. The repeats are correlated. These are controlled diagnostics, and they cannot establish a human error rate or false wakes per hour. We used no volunteer recordings and did no fitting.

## Should we start listening afresh after each pause?

**Keep the detector running.** Resetting it after a short gap helped it hear the second sentence, but made it wake repeatedly during continuous speech. A game that told the detector when a sentence was coming would also give it a hint it won’t have at home.

We tested a rule that only sees the sound level. After at least 12 voiced frames and seven quiet frames (140 ms), clear the detector’s history. Try it again, this time feeding 76 silent frames (1.52 seconds) into the empty detector before continuing. The extra silence is simulated and excluded from the clock. The same rule applies to a pause anywhere, including in the middle of a sentence. All 17 detectors run at once.

We tried one further change after seeing how often the reset fired during conversation. Could a higher threshold during startup prevent the extra wakes? For the first 76 **real** frames after each reset, replace a threshold `p` with `10p / (1 + 9p)`. For example, 0.60 becomes 0.9375. Then restore the original threshold without flushing the audio history. This version adds no simulated silence and leaves the first segment alone.

| Pause | Live | Reset | Reset with silent warm-up | Reset with higher threshold |
| --- | ---: | ---: | ---: | ---: |
| 0.2 s | 814 misses · 35 false wakes | 138 · 71 | 119 · 72 | 468 · 38 |
| 0.6 s | 324 · 28 | 113 · 54 | 81 · 73 | 412 · 22 |
| 1.2 s | 201 · 21 | 124 · 33 | 81 · 56 | 241 · 18 |

Each cell counts missed names in 816 calls and false wakes on 816 contrasts, in that order. These are the same development examples as above. All three reset variants also missed 81 isolated calls compared with 69 using the live detector.

We then played **10.51 hours** of continuous LibriSpeech development audio, with no deliberate requests. We counted every activation across all names. There are no new segments at file or speaker changes within each stream.

| Development speech | Live | Reset | Reset with silent warm-up | Reset with higher threshold |
| --- | ---: | ---: | ---: | ---: |
| dev-clean · 5.39 h | 3 | 92 | 188 | 3 |
| dev-other · 5.12 h | 1 | 134 | 246 | 16 |
| Activations per hour | 0.38 | 21.51 | 41.30 | 1.81 |

The higher threshold cut activations from 226 to 19. The live detectors fired four times. The change also missed 88 more calls at 0.6 seconds and 40 more at 1.2 seconds than the live detectors. Its short-gap improvement alone does not justify switching.

A recorded speaker can still say a name. These are activation counts on the two streams, with no manual labels. The published game and device runtimes do not use this reset rule.

## Does a contributed clip keep the right words?

We also replayed the 4,896 two-sentence readings through the game’s recording logic. We held each detector quiet on purpose, then submitted a miss for each call and a correct silence for each contrast. This isolates the timing of a player’s answer from the detector’s performance. No audio was uploaded.

The older 2.5 second window cut into one name and 12 contrasts by more than one 20 ms frame. A pause after a name could be mistaken for the start of sentence two, and sometimes the name came right at the end of a contrast. The new rule looks for a restart after a short spoken lead and keeps up to 2.2 seconds from that restart. The clip limit is unchanged. All 2,448 names and 2,448 contrasts fit on this development set. For calls we checked coverage of the name itself. For contrasts we checked the whole second sentence.

In six trials the answer buttons could still appear over 120 ms before the end of the second sentence, down from 17. They stay in place while the player finishes. Only an explicit answer advances the game. The measurements describe these synthetic readings in isolation. Pausing the mic or playing a reply can shorten an actual clip.

### Does the clip still fit in a noisy room?

A dip in the room hum could fool the game into thinking it had heard the first sentence. When someone actually began to speak, it treated that as sentence two. The answer cue could appear during the pause, and the recording window sometimes stopped before the last word.

When the measured level rises, the game checks for an earlier stretch of background noise. It reuses the first strong syllable estimate from single-sentence prompts. If that syllable starts at least 300 ms later than the tentative beginning, the game moves the beginning forward and drops any restart too early to follow a spoken sentence. This changes the cue and the crop only. The detector still listens continuously.

| Simulated reading | Cut into a name, before → after | Cut into a contrast, before → after | Cue over 120 ms early, before → after |
| --- | ---: | ---: | ---: |
| Quiet | 0 → 0 | 0 → 0 | 6 → 6 |
| Echo and noise | 149 → 5 | 547 → 46 | 171 → 61 |
| Echo and noise, eight more voices | 164 → 0 | 504 → 38 | 143 → 78 |

Each row covers 2,448 calls and 2,448 contrasts. We chose the change on the first group of eight development voices and fixed the code before trying the other eight. Both groups read the same prompts in isolation. These are timing checks with no detector activations or uploads. The remaining early cues mostly came during long pauses. A cue never advances the game.

Waiting for the second sentence has a cost. With quiet frames appended after the noisy readings, median cue time after speech on the second group went from 770 to 790 ms. The 95th percentile rose from 1.60 to 1.75 seconds. On a quieter simulation with the clean levels divided by four and less silence at the start, the median stayed at 780 ms but the 95th percentile rose from 810 ms to 1.75 seconds. These measurements apply when no detector fired. Actual wake feedback does not wait for this cue.

## Reproduce the comparison

Follow [Set up](README.md#set-up) through the environment and input checks. The quiet comparison uses the Piper voices alone. Skip the speech and music archives for that run. From the repository root, run

```sh
(cd "$WAKE_LAB" && python -c 'import synthesize; synthesize.download()')
python tools/bootstrap/conversations.py > "$WAKE_WORK/conversations.json"
```

The report includes the four game bundle digests, speaker slots, counts for every name and the SHA-256 of the concatenated per-trial PCM hashes. Our audio fingerprint was `64c5b8015a05b47a63316af63b91ba39d30772bce91e2fd7c5ff8bef144b4a78` for both builds. The main run took 273 seconds on one Linux CPU core. We also replayed 288 trials for six target names with the shipped browser WASM. All 110 trigger names and timestamps agreed with the native replay. There was no paid speech or training call. Local electricity was unmetered.

To replay the clip timing, run the following from the same checkout. The first command writes frame levels and speech boundaries for the synthetic prompts. The second calls the game’s feedback processor and checks its actual clip windows.

```sh
python tools/bootstrap/conversations.py --levels > "$WAKE_WORK/levels.jsonl"
node tools/bootstrap/crops.mjs < "$WAKE_WORK/levels.jsonl"
```

To add a room and noise, use the development acoustics from the lab. With the same environment, run

```sh
(cd "$WAKE_LAB" && python sources.py acoustic)
python tools/bootstrap/conversations.py --room > "$WAKE_WORK/room.json"
python tools/bootstrap/conversations.py --room --levels > "$WAKE_WORK/room-levels.jsonl"
node tools/bootstrap/crops.mjs < "$WAKE_WORK/room-levels.jsonl"
python tools/bootstrap/conversations.py --room --other-voices --levels > "$WAKE_WORK/other-levels.jsonl"
node tools/bootstrap/crops.mjs < "$WAKE_WORK/other-levels.jsonl"
```

The room run and its independent level replay must both report `f4891805e4d3e70b80a3f69de9f12767aeb61f66e2ae0a8a3b50dd2b96b53bf8` for the audio. The second group of voices produced `8f2f633a2fdbe4213737b73af71a10db2c94e36d58fdd868cef1c84713a9ada0`. The crop script appends silence to time the cue and keeps the original duration for the window. Run `node tools/bootstrap/crops.mjs --soft < "$WAKE_WORK/levels.jsonl"` for the quieter check. To compare the old rule, copy the current `tools/bootstrap/crops.mjs` into a separate checkout of [70d9dfe](https://github.com/iterate/wakewords/commit/70d9dfe) and pass it the same level files.

To replay the reset experiment, use the commands below. The `--strict` runs isolate the higher threshold and reuse the same audio. Both `--background` runs require `dev-clean.pcm` and `dev-other.pcm` from the lab’s development speech bank under `$WAKE_LAB/data/astra/speech/`. All checks use the same weights. The scripts report the audio digests so a later run can check the inputs.

```sh
python tools/bootstrap/conversations.py --pauses > "$WAKE_WORK/pauses.json"
python tools/bootstrap/conversations.py --background > "$WAKE_WORK/background.json"
python tools/bootstrap/conversations.py --pauses --strict > "$WAKE_WORK/strict-pauses.json"
python tools/bootstrap/conversations.py --background --strict > "$WAKE_WORK/strict-background.json"
```
