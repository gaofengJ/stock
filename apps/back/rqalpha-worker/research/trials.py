"""Predefined execution contrasts on a single immutable historical window."""

import json
import sys
from collections import Counter
from pathlib import Path

import numpy as np

from .__main__ import write
from .metrics import Study, capital
from .panel import Panel
from .replay import replay
from .signals import RULES, Signals, lag, roll

SEED = 427
STRESS = dict(slippage=0.2, commission=0.05, minimum=10)


def scores(st):
    p, s = st.p, st.s
    return {
        "成交额": p.amount,
        "换手率": p.turn,
        "较低涨幅": -p.change,
        "涨幅": p.change,
        "小流通市值": -p.float_mv,
        "相对强度": st.rps,
        "突破幅度": p.ac / lag(roll(p.ah, 20, "max")),
        "量比": s.ratio,
        "随机": np.random.default_rng(SEED).random(p.valid.shape),
    }


def conditions(st, r, sc):
    s = st.s
    yield "次日收盘", dict(entry="close"), None, None
    yield "双倍佣金滑点", STRESS, None, None
    yield "昨额万一", dict(participation=0.0001), None, None
    yield "前20递补", dict(refill=True), None, None
    yield "资金不足减量", dict(cashMode="reduce"), None, None
    yield "开盘卖出后收盘补位", dict(entry="close", reuse=True), None, None
    yield "收盘止损5%", dict(stopLoss=5, dynamicExit=()), None, None
    yield "波动退出", dict(dynamicExit=(1, 2, 1)), None, None
    for h in (2, 3, 5, 10, 20):
        yield f"固定{h}日", dict(holding=h, dynamicExit=()), None, None
    for name in ("成交额", "较低涨幅", "量比", "随机"):
        yield name + "排序", {}, None, sc[name]
    base = s.masks[r.id]
    raw = s.raw.get(r.id, base)
    if r.optimized:
        yield "全时段", {}, raw, None
        selected = base.any(1)
    else:
        selected = (s.width >= 55) & base.any(1)
        yield "宽度55%", {}, base & selected[:, None], None
    eligible = np.flatnonzero(raw.any(1) & (np.arange(len(raw)) >= s.p.start))
    choose = np.random.default_rng(SEED).choice(
        eligible, int(selected[s.p.start :].sum()), replace=False
    )
    yield "同频随机日", {}, raw & np.isin(np.arange(len(raw)), choose)[:, None], None


def execute(folder, out):
    p = Panel(folder, 500, corrected=True)
    s = Signals(p)
    st = Study(s)
    sc = scores(st)
    path = out / "execution"
    path.mkdir(exist_ok=True)
    results = {}
    for r in RULES:
        rows = {}
        m = s.masks[r.id]
        for name, params, mask, score in conditions(st, r, sc):
            f = path / (r.id + "_" + name + ".json")
            if not f.exists():
                frame = replay(s, r, 500, params=params, mask=mask, scores=score)
                write(f, frame)
            else:
                frame = json.loads(f.read_text(encoding="utf8"))
            rows[name] = capital(frame)
        baseline = json.loads((out / (r.id + ".json")).read_text(encoding="utf8"))
        limits = Counter()
        for i, day in enumerate(baseline["daily"][:-1]):
            slots = 5 - len(day["positions"])
            selected = baseline["selected"][i]
            available = [c for c in selected if c not in day["positions"]]
            limits["已持有"] += len(selected) - len(available)
            limits["无空位"] += max(0, len(available) - slots)
            limits["未进前五"] += max(0, int(m[p.start + i].sum()) - 5)
        results[r.id] = dict(
            conditions=rows,
            opportunities=dict(limits),
            ranking={
                k: {n: st.ranking(m, v, n) for n in (3, 5, 10)} for k, v in sc.items()
            },
        )
        print(r.id, len(rows), flush=True)
        write(out / "execution.json", results)


if __name__ == "__main__":
    execute(Path(sys.argv[1]), Path(sys.argv[2]))
