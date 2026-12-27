import unittest
from types import SimpleNamespace
import numpy as np

from .metrics import Study, interval
from .panel import research_prices
from .replay import payments
from .signals import Signals, RULES
from .test_signals import sample


class ResearchTest(unittest.TestCase):
    def panel(self):
        p = sample(165)
        p.start = 140
        p.days = [str(i) for i in range(165)]
        p.codes = ["000001.SZ"]
        p.ao, p.ah, p.al = [x.copy() for x in (p.open, p.high, p.low)]
        p.mv, p.change = p.amount, p.turn
        p.revisions = []
        p.benchmarks = {}
        p.traded = p.valid
        return p

    def test_vendor_reset_is_not_a_crash(self):
        p = self.panel()
        p.ac[148:] *= 0.01
        research_prices(p)
        np.testing.assert_allclose(p.ac, p.close)
        self.assertEqual(len(p.revisions), 1)

    def test_prefix_and_maturity(self):
        p = self.panel()
        a = Signals(p)
        p.close[-4:] = 50
        b = Signals(p)
        for rule in RULES:
            np.testing.assert_array_equal(a.masks[rule.id][:-4], b.masks[rule.id][:-4])
        report = Study(a).summary(p.valid)
        self.assertEqual(
            (report["hits"], report["matured"], report["pending"]), (25, 20, 5)
        )
        self.assertIsNone(report["excess"])
        self.assertEqual(interval(np.arange(18)), [None, None])

    def test_payment_variants(self):
        def item(value):
            return value, 0, "20241106", "20241107", None

        rows = {"20240630": {item(0.4), item(1.4)}, "20241011": {item(1)}}
        self.assertEqual(payments("002352.SZ", "20241107", rows), [item(1.4)])
        with self.assertRaises(ValueError):
            payments("000001.SZ", "20241107", rows)

    def test_controls_exclude_all_hits(self):
        p = self.panel()
        for name, x in list(vars(p).items()):
            if isinstance(x, np.ndarray) and x.ndim == 2:
                setattr(p, name, np.repeat(x, 7, axis=1))
        p.codes *= 7
        study = Study(Signals(p))
        mask = np.zeros_like(p.valid)
        mask[-6, :2] = True
        study.five[-6, :] = [2.0, 4.0, 1.0, 1.0, 1.0, 1.0, 1.0]
        study.total[-6, study.group[-6, 0]] = 11.0
        x, count = study.matched(mask)
        self.assertAlmostEqual(x[-6], 2)
        self.assertEqual(count, 2)
