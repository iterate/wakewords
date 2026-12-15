# What happens after another sentence?

15 December 2026 · [Play](https://wakewords.iterate.com/) · [Replay script](conversations.py)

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

## What changed the result?

The runtime lowers a score when speech immediately precedes it. In a separate local build we removed just that penalty by setting `gain[profile] = 256;` immediately after the `onset_gain` call in [wake_word_net.c](../../runtime/wake_word_net.c). At 0.6 seconds, misses fell from 324 to 134 but false wakes rose from 28 to 42. At 0.2 seconds it still missed 799 of 816. The penalty explains only part of the problem. The game keeps the original detectors and thresholds.

Piper generated each sentence separately. We joined them with controlled silence and ran the stream without a reset between sentences. A speaker’s lead-in is reused across names. Two voices saying “I’m stuck.” woke *Bimpse* before the second sentence in the shortest condition. Those two lead-ins account for all 68 early triggers in that condition. The repeats are correlated. These are controlled diagnostics, and they cannot establish a human error rate or false wakes per hour. We used no volunteer recordings and did no fitting.

## Reproduce the comparison

Follow [Set up](README.md#set-up) through the environment and input checks. Only the Piper voices are needed. Skip the speech and music archives. From the repository root, run

```sh
(cd "$WAKE_LAB" && python -c 'import synthesize; synthesize.download()')
python tools/bootstrap/conversations.py > "$WAKE_WORK/conversations.json"
```

The report includes the four game bundle digests, speaker slots, counts for every name and the SHA-256 of the concatenated per-trial PCM hashes. Our audio fingerprint was `64c5b8015a05b47a63316af63b91ba39d30772bce91e2fd7c5ff8bef144b4a78` for both builds. The main run took 273 seconds on one Linux CPU core. We also replayed 288 trials for six target names with the shipped browser WASM. All 110 trigger names and timestamps agreed with the native replay. There was no paid speech or training call. Local electricity was unmetered.
