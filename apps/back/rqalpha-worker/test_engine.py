"""Small deterministic tapes exercised through real RQAlpha events and account settlement."""

import unittest
from engine import run

CODE = "600000.SH"
DAYS = [
    "2025-03-03",
    "2025-03-04",
    "2025-03-05",
    "2025-03-06",
    "2025-03-07",
    "2025-03-10",
    "2025-03-11",
]


def tape(**options):
    return dict(
        days=DAYS,
        previous="2025-02-28",
        options=dict(
            dict(
                capital=10000,
                positions=2,
                holding=5,
                entry="open",
                commission=0,
                minimum=0,
                stamp=0,
                transfer=0,
                slippage=0,
                cashMode="skip",
                takeProfit=0,
                stopLoss=0,
            ),
            **options
        ),
        codes=[CODE],
        prices={
            d: {CODE: [1000, 1000, 1100, 900, 1000, 100000, 1000000, 1100, 900]}
            for d in DAYS
        },
        top=[[CODE]] + [[] for _ in DAYS[1:]],
        actions={},
    )


class BacktestTest(unittest.TestCase):
    def test_optimized_breakout_stop_uses_signal_volatility_and_waits_for_open(self):
        job = tape(holding=3)
        job["volatilityBps"] = {DAYS[0]: {CODE: 400}}
        job["dynamicExit"] = [1.5, 2, 1]
        job["prices"][DAYS[1]][CODE][1] = 940
        job["prices"][DAYS[2]][CODE][4] = 940
        job["prices"][DAYS[2]][CODE][0] = 900
        result = run(job)
        self.assertEqual(result["skips"][0]["date"], DAYS[2])
        sale = result["trades"][1]
        self.assertEqual((sale["date"], sale["reason"]), (DAYS[3], "波动止损"))
        del job["dynamicExit"]
        sale = run(job)["trades"][1]
        self.assertEqual(sale["reason"], "持有到期")

    def test_optimized_shadow_trails_peak_of_closing_profits(self):
        job = tape()
        job["dynamicExit"] = [0.75, 1, 0.5]
        job["volatilityBps"] = {DAYS[0]: {CODE: 400}}
        for i, close in enumerate([1040, 1060, 1040], 1):
            job["prices"][DAYS[i]][CODE][1] = close
            job["prices"][DAYS[i + 1]][CODE][4] = close
        job["prices"][DAYS[4]][CODE][0] = 1015
        sale = run(job)["trades"][1]
        self.assertEqual((sale["date"], sale["reason"], sale["price"]),
                         (DAYS[4], "移动止盈", 10.15))

    def test_optimized_empty_signals_leave_account_in_cash(self):
        job = tape()
        job.update(codes=[], top=[[] for _ in DAYS], prices={d: {} for d in DAYS},
                   dynamicExit=[1.5, 2, 1], volatilityBps={})
        result = run(job)
        self.assertEqual(result["trades"], [])
        self.assertEqual(result["summary"]["assets"], 10000)

    def test_next_open_fifth_close_costs_and_clean_next_run(self):
        job = tape(
            commission=0.025, minimum=5, stamp=0.05, transfer=0.001, slippage=0.1
        )
        result = run(job)
        buy, sell = result["trades"]
        self.assertEqual(
            (buy["date"], buy["signal"], buy["quantity"], buy["fee"]),
            (DAYS[1], DAYS[0], 500, 10.05),
        )
        self.assertEqual(
            (sell["date"], sell["fee"], sell["pnl"]), (DAYS[5], 12.55, -22.6)
        )
        self.assertEqual(result["summary"]["assets"], 9977.4)
        job.update(codes=[], prices={d: {} for d in DAYS}, top=[[] for d in DAYS])
        flat = run(job)
        self.assertEqual(flat["trades"], [])
        self.assertEqual(flat["summary"]["assets"], 10000)
        self.assertIsNone(flat["summary"]["winRate"])

    def test_threshold_at_close_can_only_exit_on_next_open(self):
        for close, reason in [(1001, "止盈"), (999, "止损")]:
            job = tape(takeProfit=0.1, stopLoss=0.1)
            job["prices"][DAYS[1]][CODE][1] = close
            job["prices"][DAYS[2]][CODE][4] = close
            buy, sell = run(job)["trades"]
            self.assertEqual(
                (buy["date"], sell["date"], sell["reason"]), (DAYS[1], DAYS[2], reason)
            )

    def test_suspension_and_limit_down_defer_exit(self):
        job = tape(holding=2, entry="close")
        job["prices"][DAYS[1]][CODE][0] = 980
        job["prices"][DAYS[2]][CODE] = [0] * 9
        job["prices"][DAYS[3]][CODE][1] = 900
        job["prices"][DAYS[4]][CODE][4] = 900
        result = run(job)
        buy, sell = result["trades"]
        self.assertEqual((buy["price"], sell["date"]), (10, DAYS[4]))
        self.assertEqual(result["daily"][2]["assets"], 10000)
        self.assertEqual(len(result["skips"]), 2)

    def test_limit_up_and_affordability(self):
        job = tape(positions=1, minimum=5)
        self.assertEqual(run(job)["skips"][0]["reason"], "可用资金不足")
        job["options"]["cashMode"] = "reduce"
        self.assertEqual(run(job)["trades"][0]["quantity"], 900)
        job["prices"][DAYS[1]][CODE][0] = 1100
        self.assertEqual(run(job)["skips"][0]["reason"], "涨停")

    def test_replay_ex_dividend_once(self):
        job = tape()
        job["prices"][DAYS[2]][CODE][4] = 990
        self.assertEqual(run(job), {"missing": [(DAYS[2], CODE)]})
        job["actions"] = {DAYS[2]: {CODE: [0.1, 0, 20250304]}}
        result = run(job)
        self.assertEqual(result["actions"][0]["cash"], 50)
        self.assertEqual(result["trades"][1]["pnl"], 50)
        self.assertEqual(result["summary"]["assets"], 10050)

    def test_open_attribution_includes_payment_and_remaining_share_value(self):
        job = tape(holding=20)
        job["prices"][DAYS[2]][CODE][4] = 990
        job["actions"] = {DAYS[2]: {CODE: [0.1, 0, 20250304]}}
        result = run(job)
        self.assertEqual(result["openPositions"][CODE], dict(marketValue=5000, pnl=50))
        self.assertEqual(result["daily"][-1]["cash"] + 5000, result["summary"]["assets"])
        self.assertEqual(run(tape())["openPositions"], {})

    def test_split_adjusts_sell_quantity(self):
        job = tape()
        job["prices"][DAYS[2]][CODE][4] = 833
        job["actions"] = {DAYS[2]: {CODE: [0, 0.2, 20250304]}}
        result = run(job)
        self.assertEqual(result["actions"][0]["shares"], 100)
        self.assertEqual(result["trades"][1]["quantity"], 600)
        self.assertEqual(result["summary"]["assets"], 11000)
