# Can I say “Hey” first?

“Yo, *Iterate*” should wake the same detector as “*Iterate*”. “Yo, did you hear *Iterate*?” should stay quiet. The distinction is whether the speaker is addressing it.

We replayed 16 synthetic voices across the 17 names in the game. The current detectors almost always miss calls that start with a greeting. In quiet audio the intended detector woke on 250 of 272 calls starting with the name. It woke just once in 1,088 calls starting with “Yo”, “Hey”, “OK” or “Hi”.

## What the game hears

Each cell counts activations of the intended detector in 272 trials. For a call, more is better. For a mention, fewer is better. Each voice said “*Name*, what time is it?” and “Did you try *Name*?” with and without a starter. We replayed each reading clean and with room echo and noise.

| Starter | Calls, clean | Calls, room | Mentions, clean | Mentions, room |
| --- | ---: | ---: | ---: | ---: |
| Just the name | 250 | 195 | 3 | 3 |
| Yo | 0 | 1 | 0 | 0 |
| Hey | 1 | 2 | 0 | 0 |
| OK | 0 | 1 | 0 | 0 |
| Hi | 0 | 0 | 0 | 0 |

## Try it with your voice

[Play the greeting pairs for *Iterate*](https://wakewords.iterate.com/?test=greetings&words=iterate#mic), [try three names](https://wakewords.iterate.com/?test=greetings&words=computer,iterate,jeeves#mic) or [try all 17](https://wakewords.iterate.com/?test=greetings#mic). A new game starts with “Yo”, “Hey” and “OK”. All the detectors listen so that you can also report a different name waking up.

The game mixes direct calls and ordinary mentions after the same greeting. Each name gets 19 such pairs. Below are the results for *Iterate* alone as the target in a separate sweep, with all 17 detectors still listening. Each number is out of 16 calls. The detector woke for every bare call in both conditions and stayed quiet on every mention. The links open a matching exercise in the game. The exercise text varies so people can try more than one question.

| Starter | Clean | Room | Call | Mention |
| --- | ---: | ---: | --- | --- |
| Hey | 0 | 0 | [Hey, Iterate.](https://wakewords.iterate.com/?test=mix&words=iterate&phrase=pc7348559#mic) | [Hey, did you try Iterate?](https://wakewords.iterate.com/?test=mix&words=iterate&phrase=p0493ab0d#mic) |
| Yo | 0 | 0 | [Yo, Iterate.](https://wakewords.iterate.com/?test=mix&words=iterate&phrase=p801cb093#mic) | [Yo, did you hear Iterate?](https://wakewords.iterate.com/?test=mix&words=iterate&phrase=pd9bba5e0#mic) |
| OK | 0 | 0 | [OK, Iterate.](https://wakewords.iterate.com/?test=mix&words=iterate&phrase=pdd0a5265#mic) | [OK, we can ask Iterate.](https://wakewords.iterate.com/?test=mix&words=iterate&phrase=p76435ff3#mic) |
| Hi | 0 | 0 | [Hi, Iterate, how are you?](https://wakewords.iterate.com/?test=mix&words=iterate&phrase=p3f4b4da0#mic) | [Hi, is Iterate there?](https://wakewords.iterate.com/?test=mix&words=iterate&phrase=pb0226662#mic) |
| Hello | 0 | 0 | [Hello, Iterate, what time is it?](https://wakewords.iterate.com/?test=mix&words=iterate&phrase=p295c7a61#mic) | [Hello, I’m looking for Iterate.](https://wakewords.iterate.com/?test=mix&words=iterate&phrase=pbbbc5cb5#mic) |
| Um | 0 | 0 | [Um, Iterate, what day is it?](https://wakewords.iterate.com/?test=mix&words=iterate&phrase=pb8ab37f2#mic) | [Um, was that Iterate?](https://wakewords.iterate.com/?test=mix&words=iterate&phrase=pc7494023#mic) |
| Uh | 0 | 0 | [Uh, Iterate, start a timer.](https://wakewords.iterate.com/?test=mix&words=iterate&phrase=p617607db#mic) | [Uh, I meant Iterate.](https://wakewords.iterate.com/?test=mix&words=iterate&phrase=p4408c536#mic) |
| Oh | 0 | 0 | [Oh, Iterate, thank you.](https://wakewords.iterate.com/?test=mix&words=iterate&phrase=pcff749d3#mic) | [Oh, that was Iterate.](https://wakewords.iterate.com/?test=mix&words=iterate&phrase=p412bdd20#mic) |
| Well | 0 | 0 | [Well, Iterate, what’s next?](https://wakewords.iterate.com/?test=mix&words=iterate&phrase=pf7842cfc#mic) | [Well, I asked Iterate first.](https://wakewords.iterate.com/?test=mix&words=iterate&phrase=p2cf3c949#mic) |
| So | 0 | 0 | [So, Iterate, will it rain?](https://wakewords.iterate.com/?test=mix&words=iterate&phrase=p60a45d21#mic) | [So, how was Iterate?](https://wakewords.iterate.com/?test=mix&words=iterate&phrase=p3043578e#mic) |
| Right | 0 | 0 | [Right, Iterate, play some music.](https://wakewords.iterate.com/?test=mix&words=iterate&phrase=p39fe8d8d#mic) | [Right, we still need Iterate.](https://wakewords.iterate.com/?test=mix&words=iterate&phrase=p65c10574#mic) |
| Listen | 0 | 0 | [Listen, Iterate, turn it down.](https://wakewords.iterate.com/?test=mix&words=iterate&phrase=p58c8a5b7#mic) | [Listen, can you hear Iterate?](https://wakewords.iterate.com/?test=mix&words=iterate&phrase=pbb5b1d68#mic) |
| Psst | 8 | 13 | [Psst, Iterate, are you there?](https://wakewords.iterate.com/?test=mix&words=iterate&phrase=pab473dad#mic) | [Psst, can you see Iterate?](https://wakewords.iterate.com/?test=mix&words=iterate&phrase=pc6dc0b88#mic) |
| Excuse me | 0 | 0 | [Excuse me, Iterate, what time is it?](https://wakewords.iterate.com/?test=mix&words=iterate&phrase=p619b989d#mic) | [Excuse me, where is Iterate?](https://wakewords.iterate.com/?test=mix&words=iterate&phrase=p3179af4e#mic) |
| Alright | 0 | 0 | [Alright, Iterate, lights out.](https://wakewords.iterate.com/?test=mix&words=iterate&phrase=pe5401d1d#mic) | [Alright, I’ll ask Iterate.](https://wakewords.iterate.com/?test=mix&words=iterate&phrase=pf4de6197#mic) |
| Hey there | 0 | 0 | [Hey there, Iterate, good morning.](https://wakewords.iterate.com/?test=mix&words=iterate&phrase=p6ed1bbb3#mic) | [Hey there, have you met Iterate?](https://wakewords.iterate.com/?test=mix&words=iterate&phrase=p4772ddb8#mic) |
| Erm | 0 | 0 | [Erm, Iterate, where’s the bus?](https://wakewords.iterate.com/?test=mix&words=iterate&phrase=p0868f0ce#mic) | [Erm, did Iterate say that?](https://wakewords.iterate.com/?test=mix&words=iterate&phrase=p280c6ab1#mic) |
| Hiya | 0 | 0 | [Hiya, Iterate, tell me a joke.](https://wakewords.iterate.com/?test=mix&words=iterate&phrase=p3004bc03#mic) | [Hiya, I’ve got Iterate here.](https://wakewords.iterate.com/?test=mix&words=iterate&phrase=pa12e917c#mic) |
| Yoo-hoo | 0 | 0 | [Yoo-hoo, Iterate, wake up!](https://wakewords.iterate.com/?test=mix&words=iterate&phrase=pfeb62800#mic) | [Yoo-hoo, is Iterate still here?](https://wakewords.iterate.com/?test=mix&words=iterate&phrase=p5c3c758a#mic) |

“Oi” is a special case. It is another name in the game. In clean audio, 8 of 16 calls starting with “Oi, *Iterate*” woke a different detector. We keep that case in the diagnostic and leave it out of the single-name greetings.

## How to repeat the measurement

Follow the [conversation replay setup](CONVERSATIONS.md#reproduce-the-comparison), including development room audio. These diagnostics use the same live pack hashes. The four commands took about 8½ minutes total on one CPU core. They used local Piper synthesis and no contributed recordings. We did not measure electricity costs.

```sh
for group in all iterate; do
  python tools/bootstrap/conversations.py --greetings "$group" --room > "$WAKE_WORK/$group-a.json"
  python tools/bootstrap/conversations.py --greetings "$group" --room --other-voices > "$WAKE_WORK/$group-b.json"
done
```

Every row in `observations` contains the development voice ID, target name, greeting, call flag, condition and the ordered list of names that fired. Count a target if it appears anywhere in that list. This measures recognition over the utterance. The release benchmark additionally requires exactly one timely activation. A wrong name firing is visible in the raw report and does not count as a hit for the target.

Piper synthesizes the whole sentence in one pass with its own pronunciation. The voice groups match those in the paired study. Room and noise choices are fixed per voice, name and call type. The greeting changes the synthesized prosody and may change the name’s pronunciation or timing. The clean and room versions share a reading. These development results cannot tell us how often a real person will be heard. Synthetic responses never enter player ratings.

| Sweep | First group audio SHA-256 | Second group audio SHA-256 |
| --- | --- | --- |
| `all` | `9161fd3a8e0b93e59edeaacca511931585338e808a41652a2e260f8fa3f8407b` | `95c2261689ff0ad4083d0e3d9fee28467f2379d6e7ee681f89f1446674357e95` |
| `iterate` | `fa0aaa39d60d5b4605716b4ffe74459c1c522a6d8aef0aa92642716c7303f651` | `bc96c7dc74afb07143c60ec96d72c9be1df3dc55d73fdfc690daa262448d474b` |

## Names inside a sentence

[Try it in the game](https://wakewords.iterate.com/?test=sentences#mic). The [timing study](BOUNDARY.md) shows which clues arrive before the decision. For a direct address we label the end of the name, even when the speaker continues. “Can you hear me, *Iterate*?” asks the device. “Can you hear *Iterate*?” asks about it.

Reuse the speaker-disjoint synthesis and training rooms from the [bootstrap setup](README.md). Run one spec at a time in its own work directory. Use `originals.json` for *Computer*, *Iterate* and *Jeeves*, `names.json` for the seven nicknames, `friends.json` for six more and `tuckle.json` for *Tuckle*. The original three have a new bare-name recipe with separate held-out probes. Keep their scores separate from the historical six-head benchmark.

```sh
python tools/bootstrap/bootstrap.py --spec "$SPEC" greetings inside --turns --repeats 24 --copies 8 --seed 121511
```

The command samples each pair’s voice from the training split. It draws 24 pairs per name per starter. There are 18 greetings and 10 forms of direct address later in a sentence. The same voice reads a direct call and a contrast. The generator also reuses that voice’s bare call or contrast with matched earlier speech. The more unusual “Psst” and “Yoo-hoo” prompts are outside this starter set. No player recordings enter the generator.

Every four mixes of a pair include two without a prior sentence, one with a prior utterance followed by the greeting or address and one with a prior utterance followed by the bare example. The preceding voice and gap are shared by both labels. The gap varies from 120 to 960 ms when space permits. Only the end of the previous utterance may fit, so nothing about the correct answer depends on it.

The paired placement uses the longer of the two cues to choose a speed and a position. The greeting through the end of the name, or the whole negative, must fit within 96 hops (1.92 seconds) after speed changes. The network sees 113 frames. The spare frames cover label timing, rounding and room decay. The trainer rejects a second tempo transform on this supplement. Omit `--tempo` from that fit. Frequency warping and the normal waveform variations still apply.

One quarter of pairs have a particularly hard mix. They use a room impulse, a phone-like bandpass, competing speech, noise or music, then overload and coarse quantization. The target ratios are −6, −3, 0, +3 and +6 dB of foreground relative to interference. We measure the levels over the cue before clipping. The other three quarters use the lab’s ordinary room and background mixer. The two labels share the condition, random seed and microphone settings. The source speech and its level can differ.

`samples.json` records the pair counts, maximum lengths, gap histogram, background counts, signal-to-noise targets and a digest of the mixed PCM. The stage log records elapsed time, API spend and volunteer time. The earlier one-breath generator remains available at [bb5e1f2](https://github.com/iterate/wakewords/commit/bb5e1f2).
