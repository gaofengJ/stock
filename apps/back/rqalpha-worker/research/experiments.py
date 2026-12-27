"""Fixed-budget screens with purged folds, block inference and held-out execution."""

import sys
from math import erfc, sqrt
from pathlib import Path

import numpy as np

from .__main__ import write
from .metrics import Study, avg, capital, interval
from .panel import Panel
from .replay import replay
from .signals import RULES, Signals, lag, roll
from .trials import SEED, STRESS
from .variants import variants

FOLDS = [(0, 200), (200, 260), (260, 320), (320, 380), (380, 500)]


def folds(x):
    return [avg(x[a : b - 5]) for a, b in FOLDS]


def difference(a, b):
    return None if a is None or b is None else a - b


def test(x):
    units = [avg(a) for a in np.array_split(x, len(x) // 10)]
    y = np.array([z for z in units if z is not None])
    if len(y) < 8 or y.std() == 0:
        return 1.0
    return erfc(abs(y.mean()) * sqrt(len(y) / 2) / y.std(ddof=1))


def adjust(rows):
    best = 1.0
    for i, r in enumerate(sorted(rows, key=lambda r: -r["p"])):
        best = min(best, r["p"] * len(rows) / (len(rows) - i))
        r["q"] = best


def experiment(st, base, prior, mask):
    series, n = st.matched(mask)
    added = (mask & ~base)[st.start :]
    removed = (base & ~mask)[st.start :]
    pair = series - prior
    values = folds(series)
    changes = [difference(a, b) for a, b in zip(values, folds(prior))]
    return dict(
        added=int(added.sum()),
        removed=int(removed.sum()),
        count=n,
        hits=int(mask[st.start :].sum()),
        days=int(np.isfinite(series).sum()),
        excess=avg(series),
        trainCount=int(np.isfinite(series[:195]).sum()),
        folds=values,
        delta=changes,
        validation=avg(series[200:375]),
        paired=avg(pair),
        pairedDays=int(np.isfinite(pair).sum()),
        interval=interval(pair),
        short=interval(pair, 5),
        p=test(pair),
        addedMean=avg(st.five[st.start :][added]),
        removedMean=avg(st.five[st.start :][removed]),
    )


def eligible(x, b):
    return (
        x["trainCount"] >= 40
        and x["delta"][0] is not None
        and x["delta"][0] >= 0.1
        and x["trainHits"] >= b / 3
    )


def evaluate(st, r, out):
    base = st.s.masks[r.id]
    prior, _ = st.matched(base)
    counts = int(base[st.start : st.start + 195].sum())
    rows = {}
    leaders = []
    changes = {}
    for i, (name, mask) in enumerate(variants(st.s, r)):
        row = experiment(st, base, prior, mask)
        row["trainHits"] = int(mask[st.start : st.start + 195].sum())
        rows[name] = row
        changes[str(i)] = np.flatnonzero((mask ^ base)[st.start :]).astype("int32")
        if eligible(row, counts):
            leaders.append((row["delta"][0], name, mask))
            leaders.sort(key=lambda x: -x[0])
            leaders = leaders[:2]
    if len(rows) > 24:
        raise ValueError(f"budget exceeded {r.id}")
    np.savez_compressed(out / (r.id + "-changes.npz"), **changes)
    results = dict(rows=rows, baseline=folds(prior), selected=None)
    if leaders:
        _, name, mask = leaders[0]
        results["selected"] = name
        if len(leaders) > 1:
            results["joint"] = dict(
                names=[x[1] for x in leaders],
                stats=experiment(st, base, prior, mask & leaders[1][2]),
            )
        results["capital"] = {}
        for key, params, m in [
            ("candidate", {}, mask),
            ("stress", STRESS, mask),
            ("originalStress", STRESS, base),
        ]:
            frame = replay(st.s, r, 500, mask=m, params=params)
            results["capital"][key] = capital(frame)
            write(out / (r.id + "-" + key + ".json"), frame)
    return results


def bucket(st, r):
    p, s = st.p, st.s
    m = s.masks[r.id] & st.opportunity
    train = m.copy()
    train[st.start + 195 :] = False
    fields = {
        "涨幅": p.change,
        "量比": s.ratio,
        "20日强度": st.rps,
        "换手": p.turn,
        "成交额": p.amount,
        "市值": p.mv,
        "10日波动": s.volatility / 100,
        "距20日高点": 100 * (p.ac / lag(roll(p.ah, 20, "max")) - 1),
    }
    groups = {}
    for name, data in fields.items():
        t = data[train & np.isfinite(data)]
        if not t.size:
            continue
        bounds = np.unique(np.quantile(t, [0.2, 0.4, 0.6, 0.8]))
        values = []
        ix = np.where(m & np.isfinite(data))
        bins = np.searchsorted(bounds, data[ix])
        y = st.five[ix]
        for i in range(len(bounds) + 1):
            active = (bins == i) & (ix[0] >= st.start + 200)
            values.append(
                dict(
                    hits=int(active.sum()),
                    mature=int(np.isfinite(y[active]).sum()),
                    mean=avg(y[active]),
                )
            )
        groups[name] = dict(bounds=bounds.tolist(), buckets=values)
    return groups


def proposals(st):
    s, p = st.s, st.p
    br = s.masks["volumeBreakout"]
    amplitude = (p.ah - p.al) / lag(p.ac)
    quiet = lag(roll(amplitude, 5)) < 0.8 * lag(roll(amplitude, 20))
    yield "整理后首次突破", RULES[6], br, br & ~lag(br) & quiet
    pull = s.masks["breakoutPullback"]
    ma = roll(p.ac, 5)
    board = st.group // 36
    stronger = np.zeros_like(p.valid)
    for b in range(4):
        active = (board == b) & p.valid & np.isfinite(st.rps)
        for i in range(p.start, len(active)):
            if active[i].any():
                stronger[i] = stronger[i] | (
                    active[i] & (st.rps[i] > np.median(st.rps[i, active[i]]))
                )
    trend = pull & stronger & (ma > lag(ma))
    yield "强势趋势首次回踩", RULES[7], pull, trend & ~lag(trend)
    both = s.masks["gapTwoUp"] | s.masks["gapThreeUp"]
    recovery = (s.width >= 45) & (lag(s.width) < 45)
    yield "宽度修复缺口", RULES[1], both, both & recovery[:, None]


def proposal_tests(st, out):
    candidates = {}
    for name, r, m, mask in proposals(st):
        ref = st.matched(m)[0]
        x = experiment(st, m, ref, mask)
        comps = {"原型": m, "同日原型": m & mask.any(1)[:, None], "新规则": mask}
        if r.key == "breakoutPullback":
            comps["五线顺上"] = st.s.masks["fiveMaUp"]
            comps["回踩且五线"] = m & comps["五线顺上"]
        if r.key == "gapTwoUp":
            comps.update({q.label: st.s.masks[q.id] for q in RULES[:2]})
            days = np.flatnonzero(m.any(1) & (np.arange(len(m)) >= st.start))
            sample = np.random.default_rng(SEED).choice(
                days, int(mask[st.start :].any(1).sum()), replace=False
            )
            comps["同频随机"] = m & np.isin(np.arange(len(m)), sample)[:, None]
        x["controls"] = {}
        for label, a in comps.items():
            frame = replay(st.s, r, 500, mask=a)
            sr = st.summary(a)
            sr.pop("daily")
            x["controls"][label] = {"capital": capital(frame), "signal": sr}
            write(out / (name + "-" + label + ".json"), frame)
        candidates[name] = x
    return candidates


def run(root, out):
    folder = out / "factor"
    folder.mkdir(exist_ok=True)
    s = Signals(Panel(root, 500, corrected=True))
    st = Study(s)
    results = {}
    for rule in RULES:
        r = evaluate(st, rule, folder)
        r["buckets"] = bucket(st, rule)
        results[rule.id] = r
        print(rule.id, len(r["rows"]), r["selected"], flush=True)
        write(out / "experiments.partial.json", results)
    adjust([v for r in results.values() for v in r["rows"].values()])
    write(out / "experiments.json", results)
    write(out / "new.json", proposal_tests(st, folder))


if __name__ == "__main__":
    run(Path(sys.argv[1]), Path(sys.argv[2]))
