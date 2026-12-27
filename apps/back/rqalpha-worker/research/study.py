"""Cross-section, comparison portfolios and review universe report."""

import itertools
import json
import sys
from pathlib import Path

import numpy as np
from .metrics import Study, avg, capital
from .panel import Panel
from .signals import RULES, Signals, lag
from .__main__ import write


def performance(study, mask, score):
    summary = study.summary(mask)
    segments = study.environments(summary)
    series = summary.pop("daily")
    return dict(
        stats=summary,
        horizons=study.horizons(mask),
        ranking={k: study.ranking(mask, score, k) for k in (3, 5, 10)},
        environment=segments,
        segments=[avg(x) for x in np.array_split(series, 4)],
    )


def review(study):
    s, p = study.s, study.p
    masks = [s.masks[r.id] for r in RULES[:9]]
    hits = sum(m.astype("int8") for m in masks)
    universe = hits > 0
    scope = universe & (p.mv > 0) & (p.mv < 2000000)
    results = {}
    family = sum(
        np.logical_or.reduce([masks[j] for j in g]).astype("int8")
        for g in ((0, 1, 2, 3, 4, 5), (6, 7), (8,))
    )
    groups = {
        "跨策略族": scope & (family >= 2),
        "同族多重": scope & (family == 1) & (hits >= 2),
        "全部": universe,
        "单一命中": hits == 1,
        "多重命中": hits >= 2,
        "三种以上": hits >= 3,
    }
    for cap in (50, 100, 200, 300):
        groups[f"小于{cap}亿元"] = universe & (p.mv > 0) & (p.mv < cap * 10000)
    for j, r in enumerate(RULES[:9]):
        groups["去除" + r.label] = scope & (hits > masks[j].astype("int8"))
    for k, mask in groups.items():
        result = study.summary(mask)
        result.pop("daily")
        results[k] = result
    pairs = []
    for a, b in itertools.combinations(RULES[:9], 2):
        left, right = s.masks[a.id], s.masks[b.id]
        cells = {}
        for k, m in [
            ("一起", left & right),
            ("仅前者", left & ~right),
            ("仅后者", right & ~left),
        ]:
            d, size = study.matched(m)
            cells[k] = dict(
                hits=int(m[p.start :].sum()),
                count=size,
                days=int(np.isfinite(d).sum()),
                excess=avg(d),
            )
        pairs.append(dict(first=a.label, second=b.label, **cells))
    scores = {
        "流通市值升序": -p.float_mv,
        "流通市值降序": p.float_mv,
        "命中数": hits,
        "成交额": p.amount,
        "涨幅": p.change,
        "换手率": p.turn,
        "较低涨幅": -p.change,
        "相对强度": study.rps,
        "放量倍数": s.ratio,
        "随机对照": np.random.default_rng(427).random(p.valid.shape),
    }
    ranking = {
        name: {k: study.ranking(scope, x, k) for k in [3, 5, 10]}
        for name, x in scores.items()
    }
    return dict(
        universe=results,
        rank=ranking,
        pairs=pairs,
        missingCap=int((universe & ~(p.mv > 0))[p.start :].sum()),
    )


def study_run(folder, out, n, warmup=140):
    job = json.loads((out / "manifest.json").read_text(encoding="utf8"))
    p = Panel(folder, n, warmup, job.get("corrected", False))
    s = Signals(p)
    st = Study(s)
    report = {}
    for rule in RULES:
        mask = s.masks[rule.id]
        r = performance(st, mask, s.score(rule))
        for label, suffix in [
            ("current", ""),
            ("uniform", "-uniform" if rule.optimized else ""),
        ]:
            file = out / (rule.id + suffix + ".json")
            if file.exists():
                r[label] = capital(json.loads(file.read_text(encoding="utf8")))
        if rule.optimized:
            r["volatility"] = {
                "missing": int((s.vol_missing & mask)[p.start :].sum()),
                "clipped": int((s.vol_clipped & mask)[p.start :].sum()),
            }
            base = s.masks[rule.key]
            r["paired"] = {}
            for label, test in [
                ("共有", mask & base),
                ("仅优化", mask & ~base),
                ("仅原版", base & ~mask),
                ("未过择时", s.raw[rule.id] & ~mask),
            ]:
                item = st.summary(test)
                item.pop("daily")
                r["paired"][label] = item
            before = st.summary(s.raw[rule.id])
            before.pop("daily")
            r["before"] = before
        report[rule.id] = r
        print(rule.label, r["stats"]["hits"], r["stats"]["excess"], flush=True)
    write(out / "study.json", report)
    write(out / "review.json", review(st))


if __name__ == "__main__":
    study_run(
        Path(sys.argv[1]),
        Path(sys.argv[2]),
        int(sys.argv[3]),
        int(sys.argv[4]) if len(sys.argv) > 4 else 140,
    )
