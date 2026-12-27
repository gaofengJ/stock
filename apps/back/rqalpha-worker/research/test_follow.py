import unittest
from .follow import compute, VERSION
from . import test_metrics
from .signals import RULES


class TrackingTest(unittest.TestCase):
    def test_freeze_independent_of_later_prices(self):
        panel = test_metrics.ResearchTest().panel()
        panel.cols = {"000001.SZ": 0}
        panel.aliases = {}
        snapshot = compute(panel)
        self.assertEqual(snapshot["version"], VERSION)
        self.assertEqual(set(snapshot["picks"]), {r.id for r in RULES})
        with self.assertRaises(ValueError):
            compute(panel, snapshot)
        snapshot["date"] = panel.days[-6]
        snapshot["picks"]["gapThreeUp"] = [["000001.SZ"], []]
        panel.ac[-1] *= 2
        outcome = compute(panel, snapshot)
        a, b = outcome["metrics"]["gapThreeUp"]
        self.assertGreater(a["mean"], 100)
        self.assertIsNone(b["mean"])
        self.assertEqual(a["mature"], 1)
        self.assertIsNone(a["excess"])
