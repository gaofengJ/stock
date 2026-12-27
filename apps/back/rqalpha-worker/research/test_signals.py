import unittest
from types import SimpleNamespace

import numpy as np

from .panel import names
from .signals import RULES, breakouts, candlesticks, five_ma, market, pullbacks


def sample(n=150):
    v = np.arange(1, n + 1, dtype=float)[:, None]
    return SimpleNamespace(
        valid=v > 0,
        one_price=v < 0,
        turn=0 * v + 6,
        amount=0 * v + 50001,
        open=v,
        close=v + 0.5,
        low=v - 0.1,
        high=v + 0.7,
        prev=v - 0.5,
        upper=2 * v,
        lower=v / 2,
        vol=v * 10,
        ac=v + 0.5,
        index=v[:, 0],
    )


class SignalsTest(unittest.TestCase):
    def test_registry(self):
        self.assertEqual(len(set(r.id for r in RULES)), 12)
        self.assertEqual(sum(r.optimized for r in RULES), 3)

    def test_gap_reference_and_strict_turnover(self):
        p = sample(4)
        p.turn[0] = 1
        self.assertTrue(candlesticks(p, "gapThreeUp")[-1, 0])
        p.turn[1] = 5
        self.assertFalse(candlesticks(p, "gapThreeUp")[-1, 0])
        self.assertTrue(candlesticks(p, "gapThreeUp", turnover=None)[-1, 0])
        self.assertTrue(candlesticks(p, "gapTwoUp")[-1, 0])

    def test_new_means_first_after_complete_warmup(self):
        p = sample()
        self.assertFalse(five_ma(p).any())
        self.assertTrue(five_ma(p, first=False)[-1, 0])
        p.ac[30] = 200
        original = five_ma(p).copy()
        p.ac[-1] = 0.1
        np.testing.assert_array_equal(original[:-1], five_ma(p)[:-1])

    def test_latest_breakout_and_volume_threshold(self):
        p = sample(40)
        p.vol[:] = 100
        p.vol[-3] = 150
        b, price = breakouts(p, p.ac, p.high)
        self.assertTrue(b[-3, 0])
        p.low[-1] = price[-3]
        self.assertTrue(pullbacks(p, p.ac, p.low, b, price)[-1, 0])
        b[-2] = True
        self.assertFalse(pullbacks(p, p.ac, p.low, b, price)[-1, 0])

    def test_market_clock_uses_previous_sessions(self):
        p = sample(40)
        width, _, up = market(p, p.ac)
        self.assertTrue(up[-1])
        self.assertEqual(width[-1], 100)
        self.assertTrue(np.isnan(width[0]))

    def test_delisting_and_name_gaps(self):
        meta = {
            "identity": [
                (
                    "identity",
                    dict(
                        names=[
                            dict(tsCode="A", startDate="02", endDate="03", name="ST甲")
                        ]
                    ),
                )
            ]
        }
        state = names(meta, ["01", "02", "03", "04"], ["A"], {"A": ("01", "03")}, {})
        self.assertEqual(state[:, 0].tolist(), [-1, 2, 0, 0])
