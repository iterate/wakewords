"""Fast data-contract checks. No lab checkout or speech engine required."""
from hashlib import sha256
import json
import random
from tempfile import TemporaryDirectory
from pathlib import Path
import sys
import unittest

ROOT = Path(__file__).resolve().parents[1] / "tools/bootstrap"
sys.path.insert(0, str(ROOT))
from bootstrap import check_phones, excluded_near, check_context
from exchanges import pool, exchange
from greetings import STARTS, INSIDE, INVITATIONS, CUE_HOPS, aligned, schedule, placement, cue_span, line_for
from freeze import results
import receipts


class SpeechInputs(unittest.TestCase):
    def test_training_clock_is_private_and_enforced(self):
        with TemporaryDirectory() as tmp:
            p = Path(tmp)
            args = ["first", "--epochs", "5"]
            item = dict(start="2026-12-15T10:00:00+00:00", args=args, recipe="a"*64)
            self.assertEqual(receipts.reservation(p, item), {})
            manifest = p / "first.manifest.json"
            receipts.save(manifest, dict(spec=item["recipe"], command=["train", *args]))
            at = receipts.ms(item["start"]) + 321
            slot = dict(after=at, until=at+90000, next=at+1890000, private="omit",
                        recipe=sha256(manifest.read_bytes()).hexdigest())
            receipts.save(p / "first.slot.json", slot)
            public = receipts.reservation(p, item)["slot"]
            self.assertEqual(set(public), {"after","until","next","recipe"})
            for late in (dict(start="2026-12-15T10:01:31+00:00"),
                         dict(start="2026-12-15T09:59:59+00:00"),
                         dict(args=["first","--epochs","7"]), dict(recipe="b"*64)):
                with self.assertRaises(ValueError):
                    receipts.reservation(p, dict(item, **late))
            receipts.save(p / "first.slot.json", dict(slot, next=slot["next"]-1))
            with self.assertRaises(ValueError):
                receipts.reservation(p, item)

    def test_unknown_phones_cannot_silently_change_a_word(self):
        spec = {"sir": {"phones": ["sˈɜː", "sˈɝ"]}}
        with self.assertRaisesRegex(ValueError, "sir.*ɝ"):
            check_phones(spec, "voice", set("sˈɜː"))
        check_phones(spec, "voice", set("sˈɜː"), lambda text: text.replace("ɝ", "ɜː"))

    def test_exchange_keeps_one_training_voice_and_keeps_mentions_negative(self):
        rows = [dict(speaker=s, kind=k, word="sir", text=t, split="train", start=0,
                     end=100 if k == "cmd" else -1, length=400)
                for s in ("a", "b") for k, t in [("cmd", "Sir, stop."), ("near", "Serve."), ("mid", "I said sir.")]]
        groups = pool(rows)
        rng = random.Random(13)
        for _ in range(24):
            lead, call, other = exchange(groups["sir"], rng)
            self.assertEqual({lead["speaker"], call["speaker"], other["speaker"]}, {lead["speaker"]})
            self.assertNotEqual(lead["text"], other["text"])
            self.assertEqual((lead["end"], call["end"], other["end"]), (-1, 100, -1))
        self.assertFalse(pool(rows[:2]))
        for change in [dict(split="dev"), dict(split="test"), dict(end=42)]:
            with self.assertRaises(ValueError):
                pool([*rows, dict(rows[-1], **change)])

    def test_one_speaker_per_greeting_pair(self):
        def rows(speaker):
            return [dict(speaker=speaker, engine="piper", kind=k, word="sir", text=t, split="train",
                         start=0, end=100 if k == "cmd" else -1, length=400)
                    for k, t in [("cmd", "Sir, stop."), ("near", "Serve."), ("mid", "I said sir.")]]

        source = rows("piper/voice/1") + rows("piper/voice/2")
        def plan(entries, split="train"):
            return schedule(entries, ["sir"], 2, random.Random(14), lambda speaker: split)

        jobs = plan(source)
        self.assertEqual(jobs, plan(source))
        self.assertEqual(len(jobs), 2*len(STARTS))
        self.assertNotIn("Oi", STARTS)
        for lead in STARTS:
            subset = [j for j in jobs if j[2].rstrip(", ") == lead]
            self.assertEqual({j[2] for j in subset}, {lead+" ", lead+", "})
            self.assertEqual(len({j[0] for j in subset}), 2)
        for speaker, word, prefix, calls, quiet in jobs:
            self.assertEqual({r["speaker"] for r in calls+quiet}, {speaker})
            self.assertTrue(all(r["end"] >= 0 for r in calls))
            self.assertTrue(all(r["end"] == -1 for r in quiet))
        for split in ("test", "dev"):
            with self.assertRaises(ValueError):
                plan(source, split)
        with self.assertRaises(ValueError):
            plan(rows("piper/en_GB-cori/0"))
        with self.assertRaises(ValueError):
            plan([dict(r, split="test") for r in source])

    def test_invitations_have_no_decision_after_the_name(self):
        self.assertFalse(set(INVITATIONS).intersection(STARTS + tuple(INSIDE)))
        for lead in INVITATIONS:
            for gap in (" ", ", "):
                def make(kind, body="Iterate."):
                    return line_for(lead+gap, "iterate", dict(text=body, kind=kind), kind in ("solo", "cmd"))

                cue = lead + " Iterate"
                self.assertEqual(make("solo").rstrip(".?"), cue)
                self.assertEqual(make("cmd").rstrip(".?"), cue + " to help")
                self.assertIn("Iterate", make("mid"))
                self.assertNotIn(cue, make("mid"))
                self.assertEqual(make("near", "At a rate."), lead + " at a rate.")

    def test_greeting_does_not_inherit_the_name_label(self):
        class Voice:
            def phonemize(self, text):
                return [list(text)]
        voice = Voice()
        self.assertTrue(aligned(voice, "Hey, Sir, stop.", "Sir"))
        self.assertTrue(aligned(voice, "Yo Sir.", "Sir"))
        for text in ("Sir, stop.", "OK, Miss.", "Yo Siren.", "Hey notSir."):
            self.assertFalse(aligned(voice, text, "Sir"))

    def test_decision_window(self):
        seed = random.Random(34972)
        for _ in range(500):
            lengths = [seed.randint(1200, 34560) for i in range(2)]
            speed, at, gap = placement(lengths, 144 * 320, 320, True, seed)
            self.assertLessEqual(round(max(lengths) / speed), CUE_HOPS * 320)
            self.assertLessEqual(at + round(max(lengths) / speed), 134 * 320)
            self.assertTrue(6 <= gap // 320 <= 48 and gap < at)
        with self.assertRaises(ValueError):
            placement([34562, 4000], 144 * 320, 320, True, seed)
        row = dict(start=1000, end=10700, stop=35000, text="Tuckle, help.")
        self.assertEqual(cue_span(row, True), (360, 10340))
        self.assertEqual(cue_span(row, False), (360, 34640))
        for starter in INSIDE:
            for call in [True, False]:
                text = line_for(starter+", ", "tuckle", row, call)
                self.assertTrue(text.index("Tuckle") > 0)
                self.assertNotIn("on the case", text)
        with TemporaryDirectory() as folder:
            p = Path(folder)
            (p / "test").mkdir()
            (p / "test" / "samples.json").write_text(json.dumps(dict(cueHops=CUE_HOPS)))
            check_context(["hi", "--supplement=test", "--delay", "2"], p, 113)
            for args, width in [(["--samples", "test", "--tempo"], 113), (["--supplement=test"], 95)]:
                with self.assertRaises(ValueError):
                    check_context(args, p, width)

    def test_hard_mix_receipt(self):
        spec = dict(pairs=4, copies=4, cueHops=CUE_HOPS, longestMs=[1200, 1900],
                    contexts=dict(greeting=8, greetingSecond=4, bareSecond=4),
                    backgrounds=dict(noise=4), snrDb={"-3": 4}, gapHops={"22": 8})
        self.assertEqual(receipts.contexts(spec, True)["longestMs"], [1200, 1900])
        for bad in [dict(longestMs=[1950, 1000]), dict(snrDb={"unknown": 4}), dict(backgrounds={}),
                    dict(contexts=dict(greeting=16)), dict(gapHops={"55": 8})]:
            with self.assertRaises(ValueError):
                receipts.contexts(dict(spec, **bad), True)

    def test_greeting_receipts_separate_readings_from_mixes(self):
        with TemporaryDirectory() as tmp:
            root = Path(tmp)
            (root / "spec.json").write_text('{"sir":{}}')
            bank = root / "runs" / "calls"
            bank.mkdir(parents=True)
            entry = dict(start="2026-01-02T12:00:00Z", end="2026-01-02T12:00:03Z", action="greetings",
                         args=["calls"], success=True, volunteerSeconds=0, seconds=3, recipe="a"*64)
            (root / "stages.jsonl").write_text(json.dumps(entry)+"\n")
            def read(**override):
                spec = dict(count=32, words=["sir"], seed=3, conversations=True, music=True, paired=False,
                            focus=[], starters=["Hi","Yo"], speakers=2, pairs=4, copies=4, repeats=2,
                            labels=dict(cmd=4, mid=4), pcmSHA256="a"*64, mixerSHA256="b"*64)
                (bank / "samples.json").write_text(json.dumps(dict(spec, **override)))
                return receipts.stages([root])[0]["settings"]
            self.assertEqual(read()["count"], 32)
            self.assertEqual(read()["pairs"], 4)
            for bad in (dict(copies=1), dict(speakers=5), dict(labels=dict(mid=8)), dict(starters=["Hi","Hi"])):
                with self.assertRaises(ValueError):
                    read(**bad)
            entry["args"] += ["--turns", "--invitations"]
            (root / "stages.jsonl").write_text(json.dumps(entry)+"\n")
            extra = dict(repeats=1, starters=list(INVITATIONS), cueHops=CUE_HOPS, longestMs=[1250, 1600],
                         contexts=dict(greeting=8, greetingSecond=4, bareSecond=4),
                         backgrounds=dict(speech=4), snrDb={"-6": 4}, gapHops={"6": 8})
            self.assertEqual(read(**extra)["starters"], list(INVITATIONS))
            with self.assertRaisesRegex(ValueError, "invitation"):
                read(**dict(extra, starters=["Hi", "Yo", "Yes", "No"]))

    def test_cross_head_negatives_and_probe_suffixes(self):
        excluded = excluded_near(json.loads((ROOT / "friends.json").read_text()))
        def reject(text, split="train", kind="near"):
            return excluded(dict(word="sir", split=split, kind=kind, text=text))
        for text in ("MOM!", "Mom, please.", "Oi stop!", "mommy please.", "Mommy please please.",
                     "oil change, turn it on.", "SIRLOIN please?"):
            self.assertTrue(reject(text), text)
        for text in ("moment.", "oil.", "my mom called.", "server.", "I called Oi."):
            self.assertFalse(reject(text), text)
        self.assertFalse(reject("mommy please.", "test"))
        self.assertFalse(reject("Mom.", kind="solo"))
        self.assertFalse(reject("Mom, stop!", kind="cmd"))


class FrozenComparisons(unittest.TestCase):
    """A later experiment can't move the deadline on the previous detector's test."""

    def setUp(self):
        temp = TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        old = receipts.PUBLIC
        self.addCleanup(setattr, receipts, "PUBLIC", old)
        receipts.PUBLIC = self.root / "public"
        self.tasks, self.choices = [], []
        models = []
        for i, name in enumerate(("first", "second", "third"), 1):
            key = sha256(name.encode()).hexdigest()
            folder = self.root / name
            folder.mkdir()
            (folder / "candidate.ikww").write_bytes(name.encode())
            report = dict(name=name, sha256=key, split="dev", cohort="same",
                          tests={"sir": [3, 2, 1, 3, 2, 1]}, counts={"sir": [i, 2, 1, i, 2, 1]},
                          streams={"dialogue": dict(events=0, hours=10)})
            receipts.save(folder / "dev.json", report)
            receipts.save(folder / "stress.json", dict(report, microphones={
                "snr_6": {"sir": {"hit": i, "miss": 3-i, "reject": 3}}}))
            models.append(results(folder))
            self.choices.append(self.root / f"{name}.json")
            receipts.save(self.choices[-1], dict(release=key, frozenAt=self.time(i), models=models))
            receipts.save(folder / "test.json", dict(report, split="test"))
            for flags in ([], ["--stress"]):
                self.tasks.append(dict(action="report", run=name, args=[name, "--split", "dev", *flags],
                                       end=self.time(i-1, 50), success=True))
            self.tasks.append(dict(action="report", run=name, args=[name, "--split", "test", "--sha256", key],
                                   start=self.time(i, 2), success=True))
        self.publish(0)

    @staticmethod
    def time(hour, sec=0):
        return f"2026-01-01T{hour:02d}:00:{sec:02d}+00:00"

    def publish(self, index):
        path = self.choices[index]
        prior = receipts.read(self.choices[index-1]) if index else None
        return receipts.publish_choice(path, self.root, receipts.read(path)["release"], self.tasks, prior)

    def compare(self, *indexes):
        def snapshot(model):
            return dict(model=model, sha256=sha256(model.encode()).hexdigest())
        return receipts.comparison([self.choices[i] for i in indexes], self.choices[0],
                                   self.root, ["sir"], self.tasks, snapshot)

    def test_replay_uses_first_decision_for_each_detector(self):
        first = self.compare()
        previous = self.compare(1)
        combined = self.compare(1, 2)
        self.assertEqual(combined["models"][0]["selection"], first["selection"])
        self.assertEqual(combined["models"][1]["selection"], previous["selection"])
        self.assertEqual(combined["selected"], self.tasks[-1]["args"][-1])
        self.assertEqual(receipts.read(receipts.PUBLIC / previous["selection"]), receipts.read(self.choices[1]))
        self.assertEqual(self.compare(1, 2), combined)
        with self.assertRaisesRegex(ValueError, "pin the export"):
            self.compare(2)
        with self.assertRaisesRegex(ValueError, "extend"):
            self.compare(1, 1)

    def test_later_cohorts_cannot_fill_in_old_results(self):
        (self.root / "first/test.json").unlink()
        decisions = self.compare(1, 2)
        self.assertNotIn("test", decisions["models"][0]["scores"]["sir"])
        self.assertIn("test", decisions["models"][1]["scores"]["sir"])
        file = self.root / "third/test.json"
        receipts.save(file, dict(receipts.read(file), cohort="different"))
        with self.assertRaisesRegex(ValueError, "different test slices"):
            self.compare(1, 2)

    def test_no_retroactive_decisions(self):
        for i in (0, 1):
            self.publish(i)
            path = self.choices[i]
            original = receipts.read(path)
            receipts.save(path, dict(original, frozenAt=self.time(i+1, 1)))
            with self.assertRaisesRegex(ValueError, "rewrite"):
                self.publish(i)
            receipts.save(path, original)
        self.tasks[-2]["end"] = self.time(3, 1)
        with self.assertRaisesRegex(ValueError, "before the decision"):
            self.publish(2)
        self.tasks[-2]["end"] = self.time(2, 59)
        self.tasks[-1]["start"] = self.time(2, 40)
        with self.assertRaisesRegex(ValueError, "pin the export"):
            self.publish(2)
        self.tasks[-1]["start"] = self.time(3, 10)
        self.tasks[-1]["args"][-1] = self.tasks[5]["args"][-1]
        with self.assertRaisesRegex(ValueError, "pin the export"):
            self.publish(2)


class SituationTests(unittest.TestCase):
    def test_about_uses_measured_voice_timing(self):
        import re
        data = json.loads((ROOT / "replays/boundary.json").read_text())
        cues = data["inputs"]["cues"]
        self.assertEqual(cues[4::13], cues[12::13])
        self.assertEqual(cues[4::26], cues[17::26])
        samples = sorted(gap * 16 for _,gap in cues[4::26])
        script = (ROOT.parents[1] / "web/public/js/about.js").read_text()
        self.assertEqual(json.loads(re.search(r"const endings=(\[.*?\]);", script)[1]), samples)
        self.assertEqual([sum(t < ms*16 for t in samples) for ms in (150,250,350)], [0,8,16])

    def test_deadline_controls(self):
        from deadline import summarize, timely
        self.assertTrue(timely(16000, [13760]))
        self.assertTrue(timely(16000, [18400]))
        self.assertFalse(timely(16000, [18401]))
        self.assertFalse(timely(16000, [16000, 16001]))
        self.assertFalse(timely(None, [16000]))
        cues = [[16000, None] for _ in range(13)]
        cues[4] = cues[12] = [16000, 250]
        # Same decision through the noun. A late wake on a control still counts.
        events = {"4": [16320], "12": [16320], "5": [20160], "11": [22400]}
        self.assertEqual(summarize(cues, events), [0,0,0,0,1,1,1,0,1,2])
        # Even if both were timely, the same audio must yield the same time.
        with self.assertRaisesRegex(ValueError, "future audio"):
            summarize(cues, {**events, "12":[16640]})
        self.assertEqual(summarize(cues, {"12":[20160]})[4:6], [0,0])
        cues[4] = cues[12] = [16000, 150]
        with self.assertRaisesRegex(ValueError, "later splice"):
            summarize(cues, events)

    def test_published_pause_control(self):
        from paired import paired
        first, second = (json.loads((ROOT / "replays" / (name+".json")).read_bytes())
                         for name in ("shipped","ungated"))
        self.assertEqual(len(first["audio"]), 16)
        self.assertEqual(first["cohort"], sha256(json.dumps(first["audio"], sort_keys=True).encode()).hexdigest())
        self.assertEqual(set(first["packs"]), {"originals","names","friends","tuckle"})
        self.assertTrue(all(second["packs"][k] != v for k,v in first["packs"].items()))
        for sample in (first, second):
            self.assertEqual(set(sample["events"]), set(sample["audio"]))
        pair = paired(first, second, keys=["yo","hey","ok","hesitation"], conditions=["clean","room"])
        self.assertEqual((pair["calls"], pair["mentions"]), (2176,2176))
        self.assertEqual((pair["first","calls"],pair["gain","calls"],pair["loss","calls"]), (4,0,0))
        self.assertEqual((pair["first","mentions"],pair["second","mentions"]), (20,23))
        streams = []
        for sample, name, n in [(first,"shipped",4), (second,"ungated",13)]:
            run = json.loads((ROOT / "replays" / ("stream-"+name+".json")).read_bytes())
            self.assertEqual(run["packs"], [sample["packs"][k] for k in ("originals","names","friends","tuckle")])
            self.assertEqual(n, sum(r["continuous"]["hits"] for r in run["results"].values()))
            streams.append({k:(r["pcm"],r["hours"]) for k,r in run["results"].items()})
        self.assertEqual(streams[0], streams[1])

    def test_pairing_keeps_silences_and_separates_same_prefix_probes(self):
        from paired import TURNS, paired, voice
        from situations import assess
        empty = [dict(word=w, key=k, call=c, condition=p, index=i, events=[], **assess(w, 0, []))
                 for w, k, c, p, i in TURNS]
        self.assertEqual(voice(empty), {})
        with self.assertRaises(ValueError):
            voice(empty[:-1])
        word = "iterate"
        def index(k, i):
            call = None if k == "opinion" else not i
            return TURNS.index((word, k, call, "clean", i))

        first = dict(cohort="same", generator="same", audio={"a":"one", "b":"two"}, events={"a":{}, "b":{}})
        with self.assertRaisesRegex(ValueError, "same audio"):
            paired(first, dict(first, audio={"a":"one"}))
        turns = empty.copy()
        for key, i, name in [("bare",0,word), ("bare",1,"mom"), ("opinion",0,word), ("opinion",1,word)]:
            j = index(key, i)
            events = [[12,name]]
            turns[j] = dict(turns[j], events=events, **assess(word, 0, events))
        second = dict(first, events={"a":voice(turns), "b":{}})
        counts = paired(first, second, words=[word], keys=["bare","opinion"], conditions=["clean"])
        for k in ("calls","mentions","case","slide"):
            self.assertEqual((counts[k],counts["second",k],counts["gain",k]), (2,1,1))
        self.assertEqual(counts["second","mentions","target"], 0)
        self.assertEqual(counts["second","mentions","other"], 1)
        self.assertEqual(counts["second","slide","timely"], 1)
        # A late wake on the right name cannot establish it woke on the name alone.
        late = [[2401, word]]
        turns[j] = dict(turns[j], events=late, **assess(word, 0, late))
        second = dict(first, events={"a":voice(turns), "b":{}})
        counts = paired(first, second, words=[word], keys=["opinion"], conditions=["clean"])
        self.assertEqual((counts["second","slide"],counts["second","slide","timely"]), (1,0))
        self.assertEqual(counts["second","case","timely"], 1)
        events = [[10, "mom"], [10, "computer"]]
        turns[j] = dict(turns[j], events=events, **assess(word, 0, events))
        self.assertEqual(voice(turns)[str(j)], events)
        turns[j]["any"] = False
        with self.assertRaisesRegex(ValueError, "verdict"):
            voice(turns)

    def test_balanced_direct_pairs_and_unlabelled_opinions(self):
        from situations import CASES, prompts
        words = [w for spec in ("originals", "friends", "names", "tuckle")
                 for w in json.loads((ROOT / (spec+".json")).read_text())]
        self.assertEqual(len(set(words)), 17)
        for word in words:
            deck = list(prompts(word))
            self.assertEqual(len(set(text for _,text,_ in deck)), 2*len(CASES)+2)
            self.assertTrue(all(text.count(word.title()) == 1 for _,text,_ in deck))
            for key in CASES:
                self.assertEqual([vote for k,_,vote in deck if k==key], [True,False])
            self.assertEqual([vote for k,_,vote in deck if k=="opinion"], [None,None])

    def test_timing_includes_boundary_but_never_double_wakes(self):
        from situations import assess
        word = "iterate"
        for t in [-2240,0,2400]:
            self.assertTrue(assess(word, 10000, [(10000+t,word)])["timely"])
        for t in [-2241,2401]:
            self.assertFalse(assess(word, 10000, [(10000+t,word)])["timely"])
        result = assess(word,10000,[(10000,word),(10500,"computer")])
        self.assertTrue(result["fired"] and result["any"] and result["other"])
        self.assertFalse(result["timely"])
        self.assertFalse(assess(word,10000,[])["any"])


if __name__ == "__main__":
    unittest.main()
