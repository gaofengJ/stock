import unittest
import numpy as np
from engine import run
from test_engine import CODE, DAYS, tape
from .experiments import adjust, folds, eligible
from .variants import variants
from .signals import Signals, RULES
from .test_signals import sample


class ExperimentTest(unittest.TestCase):
    def test_purge(self):
        y = np.zeros(500)
        y[195:200] = 100
        y[255:260] = 100
        self.assertEqual(folds(y), [0] * 5)
        self.assertTrue(
            eligible(dict(trainCount=40, trainHits=40, delta=[0.11, -1]), 120)
        )

    def test_bh(self):
        xs = [{"p": x} for x in (0.5, 0.01, 0.03)]
        adjust(xs)
        np.testing.assert_allclose([x["q"] for x in xs], [0.5, 0.03, 0.045])

    def test_all_default_paths(self):
        p = sample(160)
        p.ah, p.al, p.mv, p.change = p.high, p.low, p.amount, p.turn
        s = Signals(p)
        for r in RULES:
            rows = list(variants(s, r))
            self.assertLessEqual(len(rows), 24)
            self.assertEqual(len(dict(rows)), len(rows))

    def test_suspended_cash_ex_reference(self):
        job = tape()
        job["actions"] = {DAYS[2]: {CODE: [0.5, 0, 20250304]}}
        del job["prices"][DAYS[2]][CODE]
        job["prices"][DAYS[3]][CODE][4] = 950
        self.assertNotIn("missing", run(job))

    def test_auction_refill_and_size(self):
        job = tape(positions=1, refill=True)
        second = "600001.SH"
        job["codes"].append(second)
        for bars in job["prices"].values():
            bars[second] = bars[CODE].copy()
        job["top"][0].append(second)
        job["prices"][DAYS[1]][CODE][0] = 1100
        self.assertEqual(run(job)["trades"][0]["code"], second)
        job["options"]["participation"] = 0.0001
        self.assertEqual(run(job)["trades"], [])
