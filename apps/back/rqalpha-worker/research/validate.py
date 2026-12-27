"""Flat-start checks, older history, label attribution and daily evidence."""

import copy
import csv
import gzip
import sys
from pathlib import Path

import numpy as np

from .baseline import read, write
from .experiments import FOLDS
from .metrics import Study, avg, capital, future
from .panel import Panel
from .replay import replay
from .signals import RULES, Signals, lag, roll
from .variants import variants


def window(st, last):
    p = copy.copy(st.p)
    s = copy.copy(st.s)
    p.days = p.days[:last]
    s.p = p
    s.masks = {k: v[:last] for k, v in s.masks.items()}
    return s


def failures(st, mask):
    p = st.p
    good = mask & st.opportunity & np.isfinite(st.five)
    y = st.five
    high = np.maximum.reduce([future(p.ah, n) / p.ac - 1 for n in range(1, 6)]) * 100
    op = (future(p.ao, 1) / p.ac - 1) * 100
    ix = np.where(good)
    ix = ix[0], ix[1]
    labels = {
        "低开超过2%": op < -2,
        "冲高回落": (high >= 5) & (y < 0),
        "跌回信号前高以下": future(p.ac, 5) < lag(roll(p.ah, 20, "max")),
        "五日横盘": np.abs(y) < 1,
        "跌幅至少10%": y <= -10,
        "涨幅至少10%": y >= 10,
    }
    res = {}
    for name, x in labels.items():
        group = good & x
        i, j = np.where(group)
        res[name] = dict(
            n=int(group.sum()),
            rate=avg(100 * x[ix]),
            mean=avg(y[group]),
            cases=[
                [p.days[i[k]], p.codes[j[k]], float(y[i[k], j[k]])]
                for k in np.argsort(y[group] if name != "涨幅至少10%" else -y[group])[
                    :4
                ]
            ],
        )
    # Compare tails inside the same session, board, liquidity and size stratum.
    strength = {}
    strong = good & (y >= 5)
    weak = good & (y <= -5)
    idx = np.arange(len(y))[:, None] * st.ng + st.group
    for name, data in {
        "振幅": st.s.volatility / 100,
        "前20日涨幅": st.rps,
        "当日涨幅": p.change,
        "量比": st.s.ratio,
        "换手": p.turn,
    }.items():

        def means(m):
            valid = m & np.isfinite(data)
            count = np.bincount(idx[valid], minlength=len(y) * st.ng)
            total = np.bincount(
                idx[valid], weights=data[valid], minlength=len(y) * st.ng
            )
            return np.divide(
                total, count, out=np.full(len(count), np.nan), where=count > 0
            )

        delta = means(strong) - means(weak)
        strength[name] = dict(groups=int(np.isfinite(delta).sum()), spread=avg(delta))
    return {"outcomes": res, "contrast": strength}


def validate(root, out, report):
    p = Panel(root, 500, corrected=True)
    s = Signals(p)
    st = Study(s)
    trials = read(out / "experiments.json")
    folder = out / "validation"
    folder.mkdir(exist_ok=True)
    results = {}
    for r in RULES:
        selected = trials[r.id]["selected"]
        if selected is None:
            continue
        mask = next(m for name, m in variants(s, r) if name == selected)
        sessions = []
        for i, (start, stop) in enumerate(FOLDS[1:]):
            ss = window(st, p.start + stop)
            item = {"from": ss.p.days[p.start + start], "end": ss.p.days[-1]}
            for label, m in [("base", None), ("candidate", mask)]:
                path = folder / (r.id + str(i) + label + ".json")
                if not path.exists():
                    frame = replay(ss, r, stop - start, mask=m)
                    write(path, frame)
                else:
                    frame = read(path)
                item[label] = capital(frame)
            sessions.append(item)
        results[r.id] = dict(sessions=sessions, **failures(st, s.masks[r.id]))
        write(out / "validation.json", results)
        print(r.id, flush=True)
    evidence(st, out, report, trials)


def evidence(st, out, report, trials):
    p = st.p
    with gzip.open(
        report / "03-逐股证据.csv.gz", "wt", encoding="utf-8-sig", newline=""
    ) as file:
        w = csv.writer(file)
        w.writerow(
            "信号日,股票,策略,排名,排序值,开,高,低,收,昨收,成交额千元,自由换手,总市值万元,流通市值万元,涨幅,量比,宽度,情绪,次开可买,五日收益,训练候选保留".split(
                ","
            )
        )
        for r in RULES:
            pick = trials[r.id]["selected"]
            if pick is None:
                continue
            changes = np.load(out / "factor" / (r.id + "-changes.npz"))[
                str(list(trials[r.id]["rows"]).index(pick))
            ]
            mask = st.s.masks[r.id][p.start :].copy()
            mask.flat[changes] = ~mask.flat[changes]
            scores = st.s.score(r)
            for i, ix in enumerate(st.s.ranked(r, p.start), p.start):
                for k, j in enumerate(ix, 1):
                    w.writerow(
                        [
                            p.days[i],
                            p.codes[j],
                            r.id,
                            k,
                            round(scores[i, j], 5),
                            *[
                                x[i, j]
                                for x in (
                                    p.open,
                                    p.high,
                                    p.low,
                                    p.close,
                                    p.prev,
                                    p.amount,
                                    p.turn,
                                    p.mv,
                                    p.float_mv,
                                    p.change,
                                )
                            ],
                            round(st.s.ratio[i, j], 4),
                            round(st.s.width[i], 3),
                            int(st.s.sentiment[i]),
                            int(st.can_buy[i, j]) if i < len(p.days) - 1 else "",
                            round(st.five[i, j], 5)
                            if np.isfinite(st.five[i, j])
                            else "",
                            int(mask[i - p.start, j]),
                        ]
                    )


def older(root, out):
    # Use the 500 sessions immediately preceding the fitting window, with a fresh 140-day warm-up.
    p = Panel(root, 1000, corrected=True)
    n = len(p.days)
    p.days = p.days[:-500]
    for key, v in vars(p).items():
        if isinstance(v, np.ndarray) and len(v) == n:
            setattr(p, key, v[:-500])
    p.benchmarks = {k: v[:-500] for k, v in p.benchmarks.items()}
    s = Signals(p)
    st = Study(s)
    results = {}
    trials = read(out / "experiments.json")
    folder = out / "older"
    folder.mkdir(exist_ok=True)
    for r in RULES:
        selected = trials[r.id]["selected"]
        if selected is None:
            continue
        mask = next(m for name, m in variants(s, r) if name == selected)
        item = {"from": st.days[0], "end": st.days[-1]}
        for label, m in [("base", s.masks[r.id]), ("candidate", mask)]:
            frame = replay(s, r, 500, mask=m)
            write(folder / (r.id + label + ".json"), frame)
            a = st.summary(m)
            a.pop("daily")
            item[label] = dict(capital=capital(frame), stats=a)
        results[r.id] = item
        write(out / "older.json", results)
        print("earlier", r.id, flush=True)


if __name__ == "__main__":
    root, out, report = map(Path, sys.argv[1:4])
    if "older" not in sys.argv:
        validate(root, out, report)
    older(root, out)
