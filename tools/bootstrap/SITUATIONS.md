# When a wake word comes later

[Try the game](https://wakewords.iterate.com/?test=sentences#mic) · [Timing study](BOUNDARY.md) · [Training mixtures](GREETINGS.md#names-inside-a-sentence)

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

One useful control keeps every weight, threshold, averaging window and verifier unchanged. Add `--no-onset` to a replay to set the attenuation for recent speech to zero in memory. This tests the effect of the pause rule alone. The resulting bundle hashes differ from those in the game.

For a separate check, run `python tools/bootstrap/conversations.py --continuous`, then repeat with `--no-onset`. Each run plays the complete development streams without resetting between sentences. The output includes duration, waveform hashes and counts by detector. Check the hashes and duration before comparing. These are background activations per hour on recorded speech. A false positive per deliberately difficult mention has a different denominator.

Each voice reads 10 calls and 10 mentions per name, plus two questions about personal preference. The [prompt list](situations.py) includes a bare command, four starters, three direct addresses and two second sentences. Each second sentence follows “I’m on my way.” The gap is 240 ms for the bare name and 640 ms for the greeting. The name is scored at the end of its own phones even if there is more speech. Strip stress for alignment only. Keep a linking r or glide when the synthesizer adds it. Require the cue through the name to fit in 1.92 seconds. Retry a reading that exceeds that bound before measuring any detector.

The four versions of a reading share the caller audio.

| Condition | What changes |
| --- | --- |
| Clean | The caller alone |
| Room | Reverberation and noise, with the caller 16 dB louder than the noise |
| Noise | Equal foreground and noise levels, 290–2,800 Hz bandpass, saturation and 8-bit quantization |
| Speech | Another voice 3 dB louder than the caller, with the same bandwidth and distortion as Noise |

Levels refer to the cue interval before saturation. The caller and contrast use the same random seed for a given voice, name and prompt type. They can differ in duration. These synthetic trials are paired measurements, so the four conditions do not multiply the number of independent speakers.

A timely success is exactly one activation on the right name from 140 ms before to 150 ms after the name ends. We separately count whether the right detector fired at all and whether any other detector fired. For a mention, any activation is a false wake. For the two “Let’s get …” questions we report how often the device woke, without assigning a right answer. Each event records its offset in 16 kHz samples from the end of the name. Include every voice, including speakers who recorded no hits. No simulated trial is submitted as player feedback.
