"""Fast data-contract checks. No lab checkout or speech engine required."""
import json
from pathlib import Path
import sys
import unittest

ROOT = Path(__file__).resolve().parents[1] / "tools/bootstrap"
sys.path.insert(0, str(ROOT))
from bootstrap import check_phones, excluded_near


class SpeechInputs(unittest.TestCase):
    def test_unknown_phones_cannot_silently_change_a_word(self):
        spec = {"sir": {"phones": ["sˈɜː", "sˈɝ"]}}
        with self.assertRaisesRegex(ValueError, "sir.*ɝ"):
            check_phones(spec, "voice", set("sˈɜː"))
        check_phones(spec, "voice", set("sˈɜː"), lambda text: text.replace("ɝ", "ɜː"))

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


if __name__ == "__main__":
    unittest.main()
