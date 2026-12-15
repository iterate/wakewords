# Does a name in the middle count?

[Move the timing slider](https://wakewords.iterate.com/about#timing) · [Try *Iterate* in a sentence](https://wakewords.iterate.com/?test=sentences&words=iterate#mic) · [Try all 17 names](https://wakewords.iterate.com/?test=sentences#mic)

“Can you hear me, *Iterate*?” and “Can you hear *Iterate*?” have different clues **before** the name. They make a useful training pair. In “Let’s get *Iterate* on the case” and “Let’s get *Iterate* on the slide”, the part that changes the meaning comes later. A listener might want both, one or neither to wake the device. We ask about that preference and exclude both lines from the training clips.

The [practice page](https://wakewords.iterate.com/open?word=iterate#preferences) counts how many sessions wanted a wake on each line over 30 days. Each session contributes at most one answer per line. We use the latest revision of each rating, leave out conflicting answers and ignore other names firing. These preferences count toward volunteer time. They do not score the model, count as training examples or queue a review. An opted-in recording of the full session can contain the spoken lines.

## How much can it hear?

The [audio front end](../../runtime/wake_word_dsp.h) takes 512 samples at 16 kHz every 320 samples. Each frame covers 32 ms. The [causal network](../../runtime/wake_word_net.c) has nine five-tap layers with dilations 1, 1, 1, 2, 2, 3, 4, 6 and 8. One score uses the current feature vector and 112 earlier ones, covering **32 + 112 × 20 = 2,272 ms**. The noise and level estimates also retain earlier sound statistics. The network cannot read future frames.

The start of “Let’s get” through the end of *Iterate* took **499 to 1,075 ms** in our 16 readings of the “case” line (median 634 ms). The entire cue fits in one score’s history, even for the slowest of these voices. That gives the detector a chance to recognize the invitation. It still cannot use a noun the speaker hasn’t said yet.

The browser averages four recent scores for *Iterate*. A final check may wait up to another 100 ms before accepting a proposal. The release test counts a call as timely if that detector fires exactly once from 140 ms before to 150 ms after the marked end of the name. This is a scoring rule. The detector keeps listening after that time.

## What happened in the replay

Sixteen development voices read 12 lines each. We tested each reading clean and with room echo and noise. For a control we replaced just the last noun of “Let’s get *Iterate* on the case” with “slide” from the other reading. We kept every sample before the splice identical, including intonation and noise. The splice came **151 to 337 ms** after the end of *Iterate*, with a median of 250 ms. These are rounded synthesis alignments. All 32 matched pairs had identical detector decisions up to the deadline at every threshold.

| *Iterate* threshold | Timely direct calls / 32 | Timely “Yo” / 32 | Timely “Hey” / 32 | Timely “OK” / 32 | Timely “Let’s get … on the case” / 32 | False wakes / 224 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Live 0.63342 | 32 | 0 | 0 | 0 | 0 | 0 |
| 0.30 | 32 | 0 | 1 | 0 | 0 | 1 |
| 0.10 | 30 | 0 | 2 | 0 | 0 | 5 |
| 0.02 | 26 | 6 | 14 | 0 | 0 | 32 |

Each threshold used the same compiled detector, smoothing and final check. We changed the threshold only in this offline replay. A lower threshold can propose a wake too early and block a later one. A false wake here means at least one *Iterate* activation on one of seven deliberately tricky controls, including the natural “slide” recording. The spliced copy is a separate timing check. These counts cannot predict false wakes per hour in a home.

Even a perfect instantaneous detector would have to make the same decision on identical speech so far. To use the noun it would need to wait at least until it starts, and usually longer to recognize it. Another option is to explicitly accept the whole “Let’s get *name*” family, including the slide example. The current game keeps that question open.

## Does training on greetings help?

Yes, but it introduces a trade-off. We replayed the **same 32 readings per line** with the original *Iterate* detector and [four experimental exports](https://wakewords.iterate.com/open?word=iterate#models). *Foundation* and *Neutral* share baseline weights. *Address* and *Pauses* share weights trained further with direct calls, hard mentions, earlier speech and degraded audio. Each export has its own threshold and smoothing. *Foundation* and *Pauses* also apply the recent-speech penalty. [Removing just that penalty](SITUATIONS.md) did little on its own.

| Detector | Direct / 32 | Yo, Hey, OK / 96 | Case / 32 | Identical start, then “slide” / 32 | Other mentions and sound-alikes / 160 |
| --- | ---: | ---: | ---: | ---: | ---: |
| Live | 32 | 0 | 0 | 0 | 0 |
| Foundation | 15 | 0 | 0 | 0 | 0 |
| Neutral | 15 | 0 | 0 | 0 | 0 |
| Address | 21 | 31 | 0 | 0 | 4 |
| Pauses | 29 | 41 | 3 | 3 | 5 |

The first four columns of measurements count timely responses. The last counts **any** activation on “We should iterate on the design”, “Did you try *Iterate*?”, “Let’s get it right”, “Let’s get a better rate” and “Let’s get it ready”. In the two unedited readings “Let’s get *Iterate* on the slide” and “Let’s get *Iterate* spelled correctly”, *Pauses* woke twice on each. The matched edit controls for intonation. In that edit it woke on exactly the same three takes as “case”.

*Pauses* ranked first on the [standard and noisy development tests](https://wakewords.iterate.com/runs?word=iterate). It still lost three easy calls here and made five false positives on our five other lines. These are small synthetic comparisons. The live detector has stayed in place.

## Repeat the experiment

The [event file](replays/boundary.json) lets you recount every operating point without downloading speech or running a model. Each entry records detector events in 16 kHz samples. A missing entry means the detector stayed silent. The rows follow the voice list in order. For each voice they follow the prompt list once in quiet and again in the room. The final four columns count activations at any time. “All controls” sums the seven naturally spoken controls and excludes the matched edit.

```sh
cd tools/bootstrap
python deadline.py replays/boundary.json --sweep
```

To generate a fresh comparison, return to the repository root.

Use the [conversation setup](CONVERSATIONS.md#reproduce-the-comparison) with development rooms. These two commands use local speech synthesis. The only output files are measurements.

```sh
python tools/bootstrap/conversations.py --boundary --room > "$WAKE_WORK/intent-a.json"
python tools/bootstrap/conversations.py --boundary --room --other-voices > "$WAKE_WORK/intent-b.json"
```

To save the events, use `python tools/bootstrap/deadline.py result.json --add shipped "$WAKE_WORK/intent-a.json" "$WAKE_WORK/intent-b.json"`. Repeat `--add LABEL FIRST_FILE SECOND_FILE` on the same command for each additional model. The tool checks the audio digests and cue positions, recomputes the timing decisions and compares events up to the splice.

To try a different model, append `--substitute originals=PATH` to both commands before redirecting their output. Use the three-name detector file from the [public experiments](https://wakewords.iterate.com/open?word=iterate#models). Check the audio digests and marked boundaries match across runs.

The [probe](boundary.py) lists all prompts and checks the actual browser bridge against both continuations. Each row includes the waveform hash, marked name end and trigger offsets in 16 kHz samples, plus the time to the final noun in milliseconds. Group by `threshold` and `text`. Sum `timely` for the first five lines and count rows with any `frames` for the seven controls. For the matched comparison only count events through the end of the shared prefix. The selected three-head pack in this replay was `18b52bdf7e641446bb7b0c6978b09d52d3311ce694a72d96ba9f921489329a06`.

## What if every “Let’s get *Iterate*” counts?

This is a separate policy experiment. The normal training mixture leaves these examples out. Generate a supplement in the [original three-name workspace](GREETINGS.md) after synthesizing the training voices.

```sh
python tools/bootstrap/bootstrap.py --spec tools/bootstrap/originals.json greetings indirect \
  --turns --invitations --repeats 128 --copies 8 --seed 121515
```

In this arm, “Let’s get *Iterate*” is a call whether the speaker stops or continues with “to help”. “Let’s get back to *Iterate*” changes the words before the name. Sound-alikes keep the invitation and replace the name. The other starters are “Could we get”, “Let’s ask” and “Can we ask”. No example asks the detector to wait for the word “case” or “slide”. The word ending, past context limit, speaker exclusions and background mixtures follow the [same rules](GREETINGS.md#names-inside-a-sentence) as the direct calls.

Compare against a second fit that starts from the same weights and repeats the same number of updates with the ordinary supplement. Score both on the same conversation audio and long streams. Separate the target phrase, same-prefix mentions, other mentions and entirely unrelated conversation. Report the two continuations side by side so anyone who wants a different response can see the cost of this choice.
