# When a wake word comes later

[Try the game](https://wakewords.iterate.com/?test=sentences#mic) · [Timing study](BOUNDARY.md) · [Training mixtures](GREETINGS.md#names-inside-a-sentence)

## Would it work if we removed the pause rule?

For short greetings, **neither version caught more than 4 out of 2,176 calls on time**. Taking off the penalty for recent speech left the same four successes and added three false positives on the matching mentions. The weights themselves need to recognize calls in context.

We played identical audio into the [17 detectors from December 15](replays/shipped.json) and [the same detectors without the pause penalty](replays/ungated.json). The first four rows combine clean sound and room noise. Each row has the same number of calls and mentions. The last two rows cover the same prompts with heavy degradation.

| Speech | Calls / mentions | Timely calls, live → penalty off | False positives on mentions, live → penalty off |
| --- | ---: | ---: | ---: |
| Name first | 544 / 544 | 458 → 466 | 161 → 163 |
| Yo, Hey, OK or Um | 2,176 / 2,176 | 4 → 4 | 20 → 23 |
| Addressed by name later | 1,632 / 1,632 | 0 → 1 | 9 → 10 |
| Second sentence | 1,088 / 1,088 | 2 → 11 | 30 → 39 |
| All prompts with loud background noise | 2,720 / 2,720 | 6 → 14 | 31 → 53 |
| All prompts with louder competing speech | 2,720 / 2,720 | 1 → 1 | 35 → 38 |

The first row pairs “*Computer*, dim the lights” with “Did he say *Computer*?” across all 17 names. Repeating a name in a question fooled the game much more often than most other sentences did. These are deliberately difficult contrasts. Ordinary room traffic has a different mix of sounds.

The [continuous speech control](CONVERSATIONS.md) also got worse. On the same 10.51 hours of read English, the [original](replays/stream-shipped.json) produced four wakes (0.38 per hour) and the [variant](replays/stream-ungated.json) produced 13 (1.24 per hour). *Tuckle* accounted for six of the nine extra wakes. *Iterate* produced none in either stream. This is too little speech to estimate a rare event rate precisely. We kept the live settings.

Recount the decisions without downloading voices or models.

```sh
cd tools/bootstrap
python paired.py replays/shipped.json replays/ungated.json --condition clean room
python paired.py replays/shipped.json replays/ungated.json --condition noise speech --word iterate
```

## After training on continuous phrases

We replaced the *Computer*, *Iterate* and *Jeeves* pack with the experimental [Pauses export](BOUNDARY.md). The same 14 other detectors were listening. The table includes prompts for the three retrained names and counts a false positive if **any** detector fired on a mention.

| Speech | Calls / mentions | Timely calls, live → Pauses | False positives, live → Pauses |
| --- | ---: | ---: | ---: |
| Name first | 96 / 96 | 90 → 74 | 34 → 34 |
| Short greeting or hesitation | 384 / 384 | 3 → 148 | 5 → 6 |
| Direct address inside a sentence | 288 / 288 | 0 → 39 | 0 → 29 |
| Second sentence | 192 / 192 | 1 → 8 | 7 → 7 |
| Severe noise and competing speech combined | 960 / 960 | 4 → 3 | 13 → 13 |

The first four rows use the clean and room mixes. On [continuous speech](replays/stream-pauses.json) there were seven wakes in 10.51 hours, up from four. *Iterate* accounted for all three additional wakes. Gains on greetings came with losses on bare names and new false positives. Severe degradation remains difficult.

```sh
python paired.py replays/shipped.json replays/pauses.json --word computer iterate jeeves --condition clean room
```

## Teaching a detector to accept invitations

We [changed what a quarter of each training batch contained](BOUNDARY.md#what-if-every-lets-get-iterate-counts) and replayed both exports in the full game. Each prompt here uses one of the three retrained names. Each line has 16 development voices in two conditions, quiet and simulated room sound. The other 14 detectors kept listening.

| Reading | Trials | Timely responses with Control | Timely responses with Invite |
| --- | ---: | ---: | ---: |
| “Let’s get *name* on the case” | 96 | 1 | 24 |
| “Let’s get *name* on the slide” | 96 | 3 | 24 |
| Name first | 96 | 76 | 75 |
| Short greeting or hesitation | 384 | 156 | 37 |
| Direct address later in a sentence | 288 | 40 | 12 |
| Second sentence | 192 | 8 | 2 |

These are independent readings with a different mix from the [matched *Iterate* recordings](BOUNDARY.md). We leave the two invitation lines unscored. On the other 960 calls, *Invite* got 126 timely responses to *Control*’s 280. Any activation counted as a false wake for the paired mentions, with 69 for *Invite* and 78 for *Control*. Severe noise and competing speech left just 0 and 4 timely responses respectively on a further 960 calls.

The extra activations clustered around similar openings. On 10.51 hours of unrelated continuous speech, the live set woke four times, [Control](replays/stream-control.json) seven times and [Invite](replays/stream-invite.json) six times. That one-event difference is too small to call an improvement. *Invite* caught 119 fewer greetings than *Control*. Both caught fewer bare names than the live set, which caught 90 of 96. We kept the live detectors.

```sh
python paired.py replays/control.json replays/invite.json --condition clean room --word computer iterate jeeves
```

## Compare detectors on exactly the same sound

This is a development benchmark for the 17-name game. It uses synthetic callers and separate development voices, rooms and competing speech. We use it to learn which kinds of call need work. It cannot establish reliable performance in a home. The release tests and the long background streams remain separate.

Use the [conversation replay setup](CONVERSATIONS.md#reproduce-the-comparison) with development speech and acoustics. Reserve about 2.3 GiB for the two groups of voice files. Build each voice once. Keep the generated PCM local. The index records the measured sample positions, count, text and SHA-256 for each voice file. Use the same directory for all replays. The replay command checks the digest and all cues before returning results.

```sh
for voices in first other; do
  flag=""
  if [ "$voices" = other ]; then flag="--other-voices"; fi
  python tools/bootstrap/conversations.py --situations build $flag > "$WAKE_WORK/build-$voices.json"
  python tools/bootstrap/conversations.py --situations replay $flag > "$WAKE_WORK/live-$voices.json"
  python tools/bootstrap/conversations.py --situations replay $flag \
    --substitute originals="$THREE_HEAD_CANDIDATE" > "$WAKE_WORK/alternate-$voices.json"
done
```

Keep a compact record of each decision. The second command takes the same fixed recordings with the replacement detector.

```sh
python tools/bootstrap/paired.py --save live.json "$WAKE_WORK/live-first.json" "$WAKE_WORK/live-other.json"
python tools/bootstrap/paired.py --save alternate.json "$WAKE_WORK/alternate-first.json" "$WAKE_WORK/alternate-other.json"
python tools/bootstrap/paired.py live.json alternate.json
python tools/bootstrap/paired.py live.json alternate.json --condition clean room --word iterate
```

The event file lists a digest per speaker and a sparse map of activations. Its keys are zero-based indices into `TURNS` in [paired.py](paired.py). Each activation gives the offset in 16 kHz samples from the end of the name and the detector that fired. An absent index means silence. The comparison checks every speaker and audio digest. Gains count calls that became timely. Losses count calls that stopped being timely. New and avoided false positives count mentions where the game changed between silence and any activation. The last six columns count how often the intended name fired on each continuation, without assigning a label.

Use `--voice-index` with one index from 0 to 7 to build or replay just one voice in a group. Repeat `--substitute` for additional groups. Supported groups are `originals`, `names`, `friends` and `tuckle`. A pack must contain exactly the expected names. Check each reported pack hash against the candidate before comparing. A run without substitutions uses the unprefixed heads from the public packs checked out alongside the code.

## What counts

The “Case” and “Slide” columns count readings of “Let’s get *Iterate* on the …” and equivalent lines for the other names. Columns A and B count readings where the intended name fired at any time. The last four columns count only single, timely activations. A late response could already be using the next word. For a strict test of what the device can know by the deadline, use the [identical-prefix comparison](BOUNDARY.md).

One useful control keeps every weight, threshold, averaging window and verifier unchanged. Add `--no-onset` to a replay to set the attenuation for recent speech to zero in memory. This tests the effect of the pause rule alone. The resulting bundle hashes differ from those in the game.

For a separate check, run `python tools/bootstrap/conversations.py --continuous`, then repeat with `--no-onset`. Each run plays the complete development streams without resetting between sentences. The output includes duration, waveform hashes and counts by detector. Check the hashes and duration before comparing. These are background activations per hour on recorded speech. A false positive per deliberately difficult mention has a different denominator.

Each voice reads 10 calls and 10 mentions per name, plus two unscored probes. The [prompt list](situations.py) includes a bare command, four starters, three direct addresses and two second sentences. Each second sentence follows “I’m on my way.” The gap is 240 ms for the bare name and 640 ms for the greeting. The name is scored at the end of its own phones even if there is more speech. Strip stress for alignment only. Keep a linking r or glide when the synthesizer adds it. Require the cue through the name to fit in 1.92 seconds. Retry a reading that exceeds that bound before measuring any detector.

The four versions of a reading share the caller audio.

| Condition | What changes |
| --- | --- |
| Clean | The caller alone |
| Room | Reverberation and noise, with the caller 16 dB louder than the noise |
| Noise | Equal foreground and noise levels, 290–2,800 Hz bandpass, saturation and 8-bit quantization |
| Speech | Another voice 3 dB louder than the caller, with the same bandwidth and distortion as Noise |

Levels refer to the cue interval before saturation. The caller and contrast use the same random seed for a given voice, name and prompt type. They can differ in duration. These synthetic trials are paired measurements, so the four conditions do not multiply the number of independent speakers.

A timely success is exactly one activation on the right name from 140 ms before to 150 ms after the name ends. We separately count whether the right detector fired at all and whether any other detector fired. For a mention, any activation is a false wake. For the two “Let’s get …” probes we report how often the device woke, without assigning a right answer. Each event records its offset in 16 kHz samples from the end of the name. Include every voice, including speakers who recorded no hits. No simulated trial is submitted as player feedback.
