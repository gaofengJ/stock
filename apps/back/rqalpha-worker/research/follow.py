"""Read a bounded stream of published market rows. No database or Tushare credentials."""

import json
import sys
from types import SimpleNamespace

import numpy as np

from .metrics import Study, avg
from .panel import FIELDS, names, research_prices, stock_index
from .signals import RULES, Signals, breakouts, candlesticks, lag, pullbacks

VERSION = "R1-20261225"


def live_panel(stream):
    meta = json.loads(next(stream))
    dates = [day for day, _ in meta["sessions"]]
    codes, listed, aliases = stock_index(meta)
    cols = {k: i for i, k in enumerate(codes)}
    p = SimpleNamespace(
        days=dates,
        start=140,
        codes=codes,
        cols=cols,
        aliases=aliases,
        listed=listed,
        revisions=[],
        benchmarks={},
        index=np.array([float(x) for _, x in meta["sessions"]]),
    )
    state = names(meta, dates, codes, listed, aliases)
    fields = np.full((13, len(dates), len(codes)), np.nan)
    for i, day in enumerate(dates):
        d, rows = json.loads(next(stream))
        if d != day or not rows:
            raise ValueError("incomplete market stream")
        for row in rows:
            code = aliases.get(row[0], row[0])
            j = cols[code]
            if listed[code][0] == d:
                state[i, j] = 2
            # Older sessions warm up rolling prices only. Identity is used by
            # the longest setup (30 sessions) and the arrival of the five-day label.
            if state[i, j] < 0 and i >= len(dates) - 31:
                raise ValueError(f"missing historical identity {day} {code}")
            if np.isfinite(fields[0, i, j]) and not np.array_equal(
                fields[:9, i, j], np.asarray(row[1:10], float)
            ):
                raise ValueError("duplicate security conflict")
            fields[:, i, j] = row[1:]
    for k, v in zip(FIELDS[:13], fields):
        setattr(p, k, v)
    p.status = state
    p.ao, p.ac, p.ah, p.al = (x.copy() for x in (p.open, p.close, p.high, p.low))
    research_prices(p)
    p.traded = (p.vol > 0) & (p.amount > 0)
    p.valid = (
        p.traded
        & (p.status == 1)
        & (p.open > 0)
        & (p.close > 0)
        & (p.high > 0)
        & (p.low > 0)
        & (p.prev > 0)
    )
    p.one_price = (p.low == p.upper) & (p.high == p.upper)
    return p


def frozen(s, r):
    # First-place training variants from the locked 500-session run.
    p = s.p
    m = s.masks[r.id]
    if r.key == "gapTwoUp":
        return m & (p.vol < lag(p.vol))
    if r.key == "gapThreeHighTurnover":
        return m & (p.turn <= 20) & (lag(p.turn) <= 20) & (lag(p.turn, 2) <= 20)
    if r.key == "threeDaysHighVol":
        return candlesticks(p, r.key, turnover=None)
    if r.key == "shadowWrap":
        if r.optimized:
            return (
                candlesticks(p, r.key, turnover=None, shadow=2)
                & (p.change < 8)
                & (s.width >= 55)[:, None]
            )
        return candlesticks(p, r.key, shadow=2)
    if r.key == "breakoutPullback":
        if r.optimized:
            return m & (p.change >= 7)
        br, price = breakouts(p, p.ac, p.ah)
        return pullbacks(p, p.ac, p.al, br, price, shrink=0.6)
    return m & (s.volatility <= 500)


def compute(p, record=None):
    if record is None:
        s = Signals(p)
        index = len(p.days) - 1

        def codes(mask):
            return [p.codes[i] for i in np.flatnonzero(mask[index])]

        return dict(
            version=VERSION,
            date=p.days[-1],
            width=round(s.width[-1], 4),
            sentiment=bool(s.sentiment[-1]),
            picks={r.id: [codes(s.masks[r.id]), codes(frozen(s, r))] for r in RULES},
        )
    if record["version"] != VERSION or record["date"] != p.days[-6]:
        raise ValueError("invalid maturity date")
    st = Study(SimpleNamespace(p=p))

    def stats(codes):
        m = np.zeros_like(p.valid)
        m[-6, [p.cols[p.aliases.get(c, c)] for c in codes]] = True
        d, n = st.matched(m)
        values = st.five[m]
        values = values[np.isfinite(values)]
        return dict(
            hits=len(codes),
            mature=len(values),
            matched=n,
            loss=int((values <= -5).sum()),
            mean=avg(values),
            excess=avg(d),
        )

    return dict(
        through=p.days[-1],
        metrics={key: [stats(a), stats(b)] for key, (a, b) in record["picks"].items()},
    )


def main(stream):
    job = json.loads(next(stream))
    p = live_panel(stream)
    output = {}
    if job.get("freeze"):
        output["snapshot"] = compute(p)
    if job.get("record"):
        output["outcome"] = compute(p, job["record"])
    print(json.dumps(output, allow_nan=False))


if __name__ == "__main__":
    main(sys.stdin)
