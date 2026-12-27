"""Daily signal projections. Rows are sessions, columns are immutable security codes."""

from dataclasses import dataclass

import numpy as np
import pandas as pd


@dataclass(frozen=True)
class Rule:
    key: str
    label: str
    holding: int = 5
    rank: str = "amount"
    exit: tuple = ()

    @property
    def optimized(self):
        return self.rank != "amount"

    @property
    def id(self):
        return self.key + ("-optimized" if self.optimized else "")


RULES = [
    Rule("gapThreeUp", "跳空三连阳"),
    Rule("gapTwoUp", "跳空二连阳"),
    Rule("gapThreeHighTurnover", "跳空三日高换手"),
    Rule("threeDaysHighVol", "连续三日收阳"),
    Rule("continuousGap", "连续两次向上缺口"),
    Rule("shadowWrap", "上影反包"),
    Rule("volumeBreakout", "放量突破"),
    Rule("breakoutPullback", "缩量回踩"),
    Rule("fiveMaUp", "五线顺上"),
    Rule("volumeBreakout", "放量突破 B", 3, "lowChange", (1.5, 2, 1)),
    Rule("shadowWrap", "上影反包优化版", 5, "lowChange", (0.75, 1, 0.5)),
    Rule("breakoutPullback", "缩量回踩优化版", 3, "volumeMultiple"),
]


def lag(x, n=1):
    if n == 0:
        return x
    out = np.empty_like(x)
    out[:n] = False if x.dtype == bool else np.nan
    out[n:] = x[:-n]
    return out


def roll(a, n, op="mean"):
    return getattr(pd.DataFrame(a).rolling(n), op)().to_numpy()


def every(a, n):
    result = a.copy()
    for k in range(1, n):
        result &= lag(a, k)
    return result


def above(x, y):
    return x - y > np.maximum(np.maximum(np.abs(x), np.abs(y)), 1) * 1e-10


def candlesticks(
    p, key, *, turnover=5, amount=50000, zone=0.5, gap=0, shadow=3, higher_amount=True
):
    # All shape conditions are applied before ranking, including the oldest shape day.
    candle = p.valid & ~p.one_price & (p.amount > amount)
    if turnover is not None:
        candle &= p.turn > turnover
    zone_ok = p.close + 1e-9 >= p.low + (p.high - p.low) * zone
    bull = p.close > p.open
    continuous = lag(p.close) == p.prev
    if key == "threeDaysHighVol":
        return every(candle & bull, 3) & every(continuous, 2) & zone_ok
    n = 3 if key in ("gapThreeUp", "gapThreeHighTurnover") else 2
    mask = every(candle & continuous, n) & lag(p.valid, n) & zone_ok
    if key == "continuousGap":
        return mask & every(p.low > lag(p.high) * (1 + gap / 100), 2)
    low = lag(p.high, n)
    mask &= lag(p.low, n - 1) > low * (1 + gap / 100)
    for j in range(n - 1):
        mask &= lag(p.low, j) > low
    if key == "gapThreeHighTurnover":
        return mask & (lag(p.amount, 2) > lag(p.amount, 3)) if higher_amount else mask
    if key == "shadowWrap":
        wick = p.high - np.maximum(p.close, p.open)
        return (
            mask
            & lag(wick > p.prev * shadow / 100 + 1e-9)
            & bull
            & (p.close > lag(p.high))
        )
    return mask & every(bull, n)


def breakouts(
    p, close, high, *, days=20, volume_days=5, multiple=1.5, amount=50000, zone=0.5
):
    valid = p.valid & ~p.one_price & (p.amount > amount)
    valid &= p.close + 1e-9 >= p.low + (p.high - p.low) * zone
    price = lag(roll(high, days, "max"))
    ratio = p.vol / lag(roll(p.vol, volume_days))
    return valid & above(close, price) & (ratio + 1e-10 >= multiple), price


def pullbacks(
    p,
    close,
    low,
    breakout,
    price,
    *,
    days=10,
    below=2,
    upper=3,
    shrink=0.8,
    amount=50000,
    zone=0.5,
    bullish=True,
    rebound=True,
):
    # The latest breakout, even if only yesterday, invalidates all older setups.
    valid = p.valid & ~p.one_price & (p.amount > amount)
    valid &= p.close + 1e-9 >= p.low + (p.high - p.low) * zone
    if bullish:
        valid &= p.close > p.open
    if rebound:
        valid &= above(close, lag(close))
    remaining = valid & ~lag(breakout)
    result = np.zeros_like(valid)
    min_close = close.copy()
    volume = np.zeros_like(p.vol)
    for n in range(2, days + 1):
        min_close = np.minimum(min_close, lag(close, n - 1))
        volume += lag(p.vol, n - 1)
        hit = lag(breakout, n)
        rows, cols = np.where(remaining & hit)
        prior = rows - n, cols
        ix = rows, cols
        level = price[prior]
        floor = level * (1 - below / 100) - 1e-9
        result[ix] = (
            (low[ix] >= floor)
            & (low[ix] <= level * (1 + upper / 100) + 1e-9)
            & (min_close[ix] >= floor)
            & above(close[ix], level)
            & (volume[ix] / (n - 1) <= p.vol[prior] * (shrink + 1e-10))
        )
        remaining &= ~hit
    return result


def five_ma(p, *, first=True, periods=(5, 10, 20, 60, 120), amount=50000, zone=0.5):
    state = np.ones_like(p.valid)
    last = None
    for n in periods:
        ma = roll(p.ac, n)
        state &= above(ma, lag(ma))
        if last is not None:
            state &= above(last, ma)
        last = ma
    if first:
        state &= ~lag(state) & np.isfinite(lag(ma, 2))
    return (
        state
        & p.valid
        & ~p.one_price
        & (p.amount > amount)
        & (p.close + 1e-9 >= p.low + (p.high - p.low) * zone)
    )


def market(p, close):
    valid = p.valid
    width = roll(close, 10)
    count = (valid & np.isfinite(width)).sum(axis=1)
    width = np.divide(
        (valid & (close > width * (1 + 1e-10))).sum(axis=1) * 100.0,
        count,
        out=np.full(len(count), np.nan),
        where=count > 0,
    )
    up = valid & (p.close == p.upper)
    prev = lag(up)
    nup = up.sum(axis=1)
    down = (valid & (p.close == p.lower)).sum(axis=1)
    broken = (valid & (p.high == p.upper) & ~up).sum(axis=1)
    premium = np.array(
        [
            np.median(c[u] / v[u] - 1) > 1e-11 if u.any() else False
            for c, v, u in zip(p.close, p.prev, valid & prev)
        ]
    )
    height = every(up, 4).any(axis=1)
    votes = np.sum(
        [
            nup >= lag(roll(nup, 20, "median")).ravel(),
            down <= lag(roll(down, 20, "median")).ravel(),
            broken * 100 <= 35 * (nup + broken),
            height,
        ],
        axis=0,
    )
    return width, premium | (votes == 4), p.index > roll(p.index, 10).ravel()


class Signals:
    def __init__(self, p):
        self.p = p
        self.masks = {r.id: candlesticks(p, r.key) for r in RULES[:6]}
        br, price = breakouts(p, p.ac, p.ah)
        self.masks[RULES[6].id] = br & (p.turn > 5)
        self.masks[RULES[7].id] = pullbacks(p, p.ac, p.al, br, price)
        self.masks[RULES[8].id] = five_ma(p)
        # The web optimized scanner reanchors prices after each discontinuity.
        ratio = p.ac / p.close
        for i in range(1, len(ratio)):
            same = (
                (p.prev[i] == p.close[i - 1])
                & np.isfinite(ratio[i - 1])
                & np.isfinite(ratio[i])
            )
            ratio[i, same] = ratio[i - 1, same]
        close, high, low = p.close * ratio, p.high * ratio, p.low * ratio
        self.optimized_prices = (close, high, low)
        self.width, self.sentiment, self.market_up = market(p, close)
        br, price = breakouts(p, close, high)
        pull = pullbacks(p, close, low, br, price)
        self.raw = {
            RULES[9].id: br,
            RULES[10].id: candlesticks(p, "shadowWrap", turnover=None) & (p.change < 8),
            RULES[11].id: pull & (p.change >= 5) & (p.close != p.upper),
        }
        for rule in RULES[9:]:
            gate = (
                (self.width >= 45) & self.sentiment & self.market_up
                if rule.key == "volumeBreakout"
                else self.width >= 55
            )
            self.masks[rule.id] = self.raw[rule.id] & gate[:, None]
        self.ratio = p.vol / lag(roll(p.vol, 5))
        vol = roll((high - low) / lag(close), 10) * 10000
        self.vol_missing = ~np.isfinite(vol)
        self.vol_clipped = (vol < 200) | (vol > 600)
        self.volatility = np.clip(
            np.rint(np.nan_to_num(vol, nan=400)), 200, 600
        ).astype(np.int16)

    def score(self, rule):
        return {
            "amount": self.p.amount,
            "lowChange": -self.p.change,
            "volumeMultiple": self.ratio,
        }[rule.rank]

    def ranked(self, rule, start, score=None, mask=None):
        scores = self.score(rule) if score is None else score
        mask = self.masks[rule.id] if mask is None else mask
        out = []
        for i in range(start, len(mask)):
            selected = np.flatnonzero(mask[i])
            out.append(selected[np.argsort(-scores[i, selected], kind="stable")])
        return out

    def compare(self):
        p = self.p
        table = {}
        for day, snap in p.meta["signals"]:
            if day < p.days[p.start] or day > p.days[-1]:
                continue
            i = p.days.index(day)
            for rule in RULES[:9]:
                expected = {v["code"] for v in snap["items"] if rule.key in v["keys"]}
                result = {p.codes[c] for c in np.flatnonzero(self.masks[rule.id][i])}
                if expected != result:
                    table[day + "/" + rule.id] = dict(
                        added=sorted(result - expected),
                        missing=sorted(expected - result),
                    )
        return table
