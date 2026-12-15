# Which lines fooled the detector twice?

We played **379 lines** that should stay quiet through all 17 detectors together. Each of 16 Piper development voices read each line once. We replayed it clean and with echo and background noise. That made 12,128 trials. The game woke on 236 of 6,064 clean trials and 290 of 6,064 room trials.

The table shows hard examples chosen from this search. “Compute it twice” woke *Computer* for 15 voices. The *Tuckle* detector woke for four voices saying “Circle the answer.” Even an opening sentence on its own can do it. *Bimpse* woke for six voices saying “I’m stuck.”

Each link opens a single prompt for that name. Read it naturally. Tell the game whether it was right. These are synthetic observations. We need people to learn which failures happen in ordinary use.

| Detector | Try the line | First group | Second group |
| --- | --- | ---: | ---: |
| *Computer* | [Compute it twice.](https://wakewords.iterate.com/?test=mix&words=computer&phrase=pd27a654b#mic) | 7/8 | 8/8 |
| *Iterate* | [Iterates.](https://wakewords.iterate.com/?test=mix&words=iterate&phrase=p7ca339b5#mic) | 8/8 | 7/8 |
| *Iterate* | [Iterated.](https://wakewords.iterate.com/?test=mix&words=iterate&phrase=p65a31580#mic) | 5/8 | 2/8 |
| *Itty* | [Did he call?](https://wakewords.iterate.com/?test=mix&words=itty&phrase=p7d179b06#mic) | 2/8 | 4/8 |
| *Itty* | [Did he say sir?](https://wakewords.iterate.com/?test=mix&words=itty&phrase=p99d18e00#mic) | 3/8 | 3/8 |
| *Itty* | [Did Itty call back?](https://wakewords.iterate.com/?test=mix&words=itty&phrase=pfdaa2f59#mic) | 2/8 | 2/8 |
| *Bifbof* | [If Bob calls, tell me.](https://wakewords.iterate.com/?test=mix&words=bifbof&phrase=p1aff67b2#mic) | 3/8 | 5/8 |
| *Pibler* | [The blimp is blue.](https://wakewords.iterate.com/?test=mix&words=pibler&phrase=p96ee8b3e#mic) | 4/8 | 5/8 |
| *Pibler* | [The blimp is back.](https://wakewords.iterate.com/?test=mix&words=pibler&phrase=p39098ff5#mic) | 4/8 | 4/8 |
| *Pibler* | [People are here.](https://wakewords.iterate.com/?test=mix&words=pibler&phrase=p8ef5f8d9#mic) | 3/8 | 2/8 |
| *Bimpse* | [I’m stuck.](https://wakewords.iterate.com/?test=mix&words=bimpse&phrase=p7abeb9e6#mic) | 3/8 | 3/8 |
| *Naptu* | [Map to the station.](https://wakewords.iterate.com/?test=mix&words=naptu&phrase=p5bbe5115#mic) | 4/8 | 6/8 |
| *Naptu* | [Nap time already?](https://wakewords.iterate.com/?test=mix&words=naptu&phrase=p94499e9e#mic) | 3/8 | 4/8 |
| *Naptu* | [Neptune looks blue.](https://wakewords.iterate.com/?test=mix&words=naptu&phrase=p4d9f37b3#mic) | 4/8 | 3/8 |
| *Sir* | [Syrup on top.](https://wakewords.iterate.com/?test=mix&words=sir&phrase=p315ca793#mic) | 7/8 | 6/8 |
| *Sir* | [Search for a song.](https://wakewords.iterate.com/?test=mix&words=sir&phrase=pd53ae32a#mic) | 3/8 | 5/8 |
| *Sir* | [Circle the answer.](https://wakewords.iterate.com/?test=mix&words=sir&phrase=pf065e755#mic) | 3/8 | 4/8 |
| *Oi* | [Boy, was I tired.](https://wakewords.iterate.com/?test=mix&words=oi&phrase=pbad39c83#mic) | 3/8 | 4/8 |
| *Clippy* | [Clip these pages.](https://wakewords.iterate.com/?test=mix&words=clippy&phrase=p4217541e#mic) | 4/8 | 7/8 |
| *Clippy* | [Clip it here.](https://wakewords.iterate.com/?test=mix&words=clippy&phrase=p9f173cae#mic) | 3/8 | 5/8 |
| *Clippy* | [Cliff, be careful.](https://wakewords.iterate.com/?test=mix&words=clippy&phrase=p38d184aa#mic) | 3/8 | 4/8 |
| *Alfred* | [Alfie, come back.](https://wakewords.iterate.com/?test=mix&words=alfred&phrase=p50bba184#mic) | 5/8 | 2/8 |
| *Tuckle* | [Circle the answer.](https://wakewords.iterate.com/?test=mix&words=tuckle&phrase=p45495e73#mic) | 2/8 | 2/8 |

## How the game uses the results

One voice counts once for a given line and detector, even when both versions triggered. We required at least two distinct voices from each group of eight. Of 27 matches, we kept up to three per detector, ranked by the number of voices with ties broken by text. We used two groups from the development split. We never sampled the blind test set.

A single-name game introduces a call and a mention first. It can then ask you to try one of these contrasts. A second detector sometimes wakes on a line written for another name. That detector gets its own link to the line. The [training agent](../../web/public/training.md) receives the two counts separately from human feedback. It can request another attempt or propose a similar control. A synthetic wake never casts a vote or submits a recording.

## Reproduce the search

Start with [the conversation replay setup](CONVERSATIONS.md#reproduce-the-comparison), including the development acoustics. Use Node.js and the same Python environment. At the repository root run

```sh
python tools/bootstrap/conversations.py --negatives --room > "$WAKE_WORK/first.json"
python tools/bootstrap/conversations.py --negatives --room --other-voices > "$WAKE_WORK/second.json"
node tools/bootstrap/probes.mjs "$WAKE_WORK/first.json" "$WAKE_WORK/second.json" > "$WAKE_WORK/probes.js"
cmp "$WAKE_WORK/probes.js" web/public/js/probes.js
```

The input list contains the game’s built-in one-sentence negatives and the six short openings. We omit [greeting pairs](GREETINGS.md), agent suggestions and the repeated noun templates beginning with “I see”, “I said”, “They found” or “What about”. We sort and deduplicate the text before rendering. Every utterance starts with 800 ms of silence and ends with 500 ms. The room replay uses the same acoustic procedure as the [pause study](CONVERSATIONS.md). Each reading starts with a fresh detector.

Each report includes the exact list, participating voice IDs, detector digests, per-trial hits and a fingerprint of the audio. Our two fingerprints were `e2ed7fa3c19554dae8726e47a21039d3a6eaa196467cee829bc9b1acfd1e3abb` and `6fecc96aab268222f970e2f4d22269bdf0b7875ea674d3b241ec584f83c03e3d`. The two local runs took 346 and 327 seconds on a single CPU core. There were no paid requests or volunteer recordings in this measurement. Electricity was unmetered.
