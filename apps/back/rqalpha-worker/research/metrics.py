"""Matched event studies. Labels are never exposed to the rules producing masks."""

import numpy as np
import pandas as pd

from .signals import lag


def future(x, n):
    y = np.full(x.shape, np.nan)
    y[:-n] = x[n:]
    return y


def avg(x):
    a = np.asarray(x)
    a = a[np.isfinite(a)]
    return float(a.mean()) if a.size else None


def quantile(x, q):
    a = np.asarray(x)
    a = a[np.isfinite(a)]
    return float(np.quantile(a, q)) if a.size else None


def day_means(x, mask):
    good = mask & np.isfinite(x)
    n = good.sum(axis=1)
    return np.divide(
        np.where(good, x, 0).sum(axis=1), n, out=np.full(len(n), np.nan), where=n > 0
    )


def interval(series, block=10, seed=427):
    # Resample whole session blocks rather than individual, correlated stocks.
    n = len(series) // block
    if n < 4:
        return [None, None]
    v = series[-n * block :].reshape(n, block)
    counts = np.isfinite(v).sum(axis=1)
    if np.count_nonzero(counts) < 4:
        return [None, None]
    row = np.random.default_rng(seed).integers(0, n, (1000, n))
    den = counts[row].sum(axis=1)
    num = np.nansum(v, axis=1)[row].sum(axis=1)
    return np.quantile(num[den > 0] / den[den > 0], [0.025, 0.975]).tolist()


def bins(a, valid, n=5):
    # Cross-sectional percentiles use information at this close only.
    ranked = pd.DataFrame(np.where(valid, a, np.nan)).rank(axis=1, pct=True).to_numpy()
    return np.nan_to_num(np.ceil(ranked * n), nan=0).astype("int16")


def aggregates(x, good, group, ng):
    rows = np.where(good)
    ix = rows[0] * ng + group[rows]
    count = np.bincount(ix, minlength=len(x) * ng).reshape(-1, ng)
    total = np.bincount(ix, weights=x[rows], minlength=len(x) * ng).reshape(-1, ng)
    return count, total


class Study:
    def __init__(self, s):
        self.s, self.p = s, s.p
        p = self.p
        self.start = p.start
        self.days = p.days[p.start :]
        self.n = len(self.days)
        board = np.array(
            [
                3
                if c.endswith("BJ")
                else 2
                if c.startswith("68")
                else 1
                if c.startswith("30")
                else 0
                for c in p.codes
            ],
            dtype="int16",
        )
        good = p.valid & (p.mv > 0) & ~p.one_price
        self.group = board[None, :] * 36 + bins(p.mv, good) * 6 + bins(p.amount, good)
        self.ng = 144
        self.control = good
        self.five = self.returns(5)
        self.count, self.total = aggregates(
            self.five, good & np.isfinite(self.five), self.group, self.ng
        )
        self.can_buy = p.traded & (p.open < p.upper)
        self.can_buy[:-1] = self.can_buy[1:].copy()
        self.can_buy[-1] = False
        self.prices = p.ac / p.close
        self.index5 = (future(p.index, 5) / p.index - 1) * 100
        self.move20 = (p.index / lag(p.index, 20) - 1) * 100
        self.rps = (p.ac / lag(p.ac, 20) - 1) * 100
        self.opportunity = np.zeros_like(p.valid)
        self.opportunity[p.start :] = True

    def returns(self, n):
        return (future(self.p.ac, n) / self.p.ac - 1) * 100

    def matched(self, mask):
        good = mask & self.control & np.isfinite(self.five)
        counts, totals = aggregates(self.five, good, self.group, self.ng)
        n = self.count - counts
        delta = np.divide(
            self.total - totals,
            n,
            out=np.full_like(totals, np.nan, dtype=float),
            where=n >= 5,
        )
        i, j = np.where(good & self.opportunity)
        vals = self.five[i, j] - delta[i, self.group[i, j]]
        ok = np.isfinite(vals)
        denom = np.bincount(i[ok], minlength=len(mask))
        totals = np.bincount(i[ok], weights=vals[ok], minlength=len(mask))
        daily = np.divide(
            totals, denom, out=np.full(len(mask), np.nan), where=denom > 0
        )
        return daily[self.start :], int(ok.sum())

    def summary(self, mask):
        mask = mask & self.opportunity
        d, k = self.matched(mask)
        x = self.five[mask]
        x = x[np.isfinite(x)]
        dates = mask.any(axis=1)
        day = day_means(self.five, mask)
        active = int(np.count_nonzero(np.isfinite(day)))
        first = mask & ~lag(mask)
        cooling = mask.copy()
        for i in range(1, 6):
            cooling &= ~lag(mask, i)
        reduced = np.sort(x)
        trim = int(len(x) * 0.05)
        return dict(
            hits=int(mask.sum()),
            days=int(dates.sum()),
            first=int(first.sum()),
            matured=int(x.size),
            pending=int(mask[-5:].sum()),
            missing=int(mask[:-5].sum() - x.size),
            positive=avg((x > 0) * 100),
            median=quantile(x, 0.5),
            mean=avg(x),
            low=quantile(x, 0.05),
            high=quantile(x, 0.95),
            dayMean=avg(day),
            indexExcess=avg(day - self.index5),
            matched=k,
            matchedDays=int(np.isfinite(d).sum()),
            excess=avg(d),
            interval=interval(d),
            daysUsed=active,
            buyRate=avg(self.can_buy[:-1][mask[:-1]] * 100),
            trimmed=avg(reduced[trim : len(x) - trim]),
            firstMean=avg(self.five[first]),
            afterCooldown=int(cooling.sum()),
            cooledMean=avg(self.five[cooling]),
            benchmarks={
                k: avg(day - (future(b, 5) / b - 1) * 100)
                for k, b in self.p.benchmarks.items()
            },
            daily=d,
        )

    def horizons(self, mask):
        p = self.p
        mask = mask & self.opportunity
        rows, cols = np.where(mask)
        base = p.ac[rows, cols]
        index = np.minimum(rows + 1, len(mask) - 1)
        op = p.open[index, cols] * self.prices[index, cols]
        cl = p.ac[index, cols]
        valid = self.can_buy[rows, cols] & (rows < len(mask) - 1)
        hi, lo = np.full(len(rows), -np.inf), np.full(len(rows), np.inf)
        result = {}
        for h in range(1, 21):
            ready = rows + h < len(mask)
            time = np.minimum(rows + h, len(mask) - 1)
            hi = np.maximum(hi, p.ah[time, cols])
            lo = np.minimum(lo, p.al[time, cols])
            if h not in (1, 3, 5, 10, 20):
                continue
            end = p.ac[time, cols]
            usable = ready & np.isfinite(end) & np.isfinite(base)
            y = (end[usable] / base[usable] - 1) * 100
            buy = usable & valid
            at_close = usable & (p.close[index, cols] < p.upper[index, cols])
            result[h] = dict(
                n=int(len(y)),
                mean=avg(y),
                median=quantile(y, 0.5),
                win=avg((y > 0) * 100),
                rise=avg((y >= 5) * 100),
                fall=avg((y <= -5) * 100),
                overnight=avg((op[buy] / base[buy] - 1) * 100),
                fromOpen=avg((end[buy] / op[buy] - 1) * 100),
                fromClose=avg((end[at_close] / cl[at_close] - 1) * 100)
                if h > 1
                else None,
                mfe=avg((hi[buy] / op[buy] - 1) * 100),
                mae=avg((lo[buy] / op[buy] - 1) * 100),
            )
        return result

    def ranking(self, mask, score, k=5):
        # Compare the same sessions in both legs. Signals with no valid day-5 return stay missing.
        top = np.full(self.n, np.nan)
        base = np.full(self.n, np.nan)
        for t in range(self.start, len(mask) - 5):
            ix = np.flatnonzero(mask[t])
            if len(ix) < k:
                continue
            order = np.argsort(-score[t, ix], kind="stable")
            y = self.five[t, ix]
            a, b = avg(y[order[:k]]), avg(y)
            if a is not None and b is not None:
                top[t - self.start] = a
                base[t - self.start] = b
        return dict(
            days=int(np.isfinite(top).sum()),
            top=avg(top),
            all=avg(base),
            lift=avg(top - base),
        )

    def environments(self, summary):
        x = summary["daily"]
        mv = self.move20[self.start :]
        wd = self.s.width[self.start :]
        groups = {
            "上涨": mv > 3,
            "震荡": np.abs(mv) <= 3,
            "下跌": mv < -3,
            "宽度低于45%": wd < 45,
            "宽度45%至55%": (wd >= 45) & (wd < 55),
            "宽度至少55%": wd >= 55,
            "情绪通过": self.s.sentiment[self.start :],
            "情绪未通过": ~self.s.sentiment[self.start :],
        }
        return {
            name: dict(days=int(np.isfinite(x[m]).sum()), excess=avg(x[m]))
            for name, m in groups.items()
        }


def capital(frame):
    daily = frame["daily"]
    realized = sum(row["pnl"] or 0 for row in frame["trades"])
    floating = sum(v["pnl"] for v in frame["openPositions"].values())
    nav = frame["summary"]["assets"]
    from collections import Counter

    gains = sorted(
        [t["pnl"] for t in frame["trades"] if (t["pnl"] or 0) > 0], reverse=True
    )
    longest = current = 0
    for row in daily:
        current = current + 1 if row["drawdown"] < 0 else 0
        longest = max(longest, current)
    return dict(
        drawdownDays=longest,
        topShare=100 * sum(gains[:5]) / sum(gains) if gains else None,
        turnover=sum(t["quantity"] * t["price"] for t in frame["trades"])
        / (2 * avg([r["assets"] for r in daily])),
        causes=dict(Counter(t["reason"] for t in frame["skips"])),
        **frame["summary"],
        realized=round(realized, 2),
        floating=round(floating, 2),
        invested=avg(
            [100 * (1 - r["cash"] / r["assets"]) for r in daily if r["assets"] > 0]
        ),
        idleDays=sum(not r["positions"] for r in daily),
        skipped=len(frame["skips"]),
        traded=len(frame["trades"]),
        actions=len(frame["actions"]),
        ledgerDiff=round(nav - frame["options"]["capital"] - realized - floating, 2),
    )
