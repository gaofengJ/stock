"""Build a website Replay and execute the very same RQAlpha adapter as website jobs."""

from .panel import records


def actions_for(p, days, codes):
    events = {}
    for i, d in enumerate(days[1:], 1):
        token = d.replace("-", "")
        source = p.folder / f"dividend-{token}.gz"
        for r in records(source):
            c = p.aliases.get(r["ts_code"], r["ts_code"])
            if c not in codes or r["div_proc"] != "实施" or r["ex_date"] != token:
                continue
            cash, bonus = float(r["cash_div_tax"] or 0), float(r["stk_div"] or 0)
            if not cash and not bonus:
                continue
            if (
                r["record_date"] != days[i - 1].replace("-", "")
                or (cash and r["pay_date"] != token)
                or (bonus and r["div_listdate"] != token)
            ):
                continue
            info = [cash, bonus, int(r["record_date"])]
            existing = events.setdefault(d, {}).setdefault(c, info)
            if existing != info:
                raise ValueError(f"conflicting actions for {c} {d}")
    return events


def make_input(s, rule, n, uniform=False, params=None, mask=None, scores=None):
    p = s.p
    days = p.days[-n:]
    first = len(p.days) - n
    options = dict(
        capital=100000,
        positions=5,
        holding=5 if uniform else rule.holding,
        rank="amount" if uniform else rule.rank,
        entry="open",
        cashMode="skip",
        minAmount=0,
        takeProfit=0,
        stopLoss=0,
        commission=0.025,
        minimum=5,
        stamp=0.05,
        transfer=0.001,
        slippage=0.1,
    )
    options.update(params or {})
    ranks = s.ranked(rule, first, p.amount if uniform else scores, mask)
    top, active, prices, volatility = [], set(), {}, {}
    # Only load bars that might actually be used, including delayed exits.
    until = {}
    for i, (day, selected) in enumerate(zip(days, ranks)):
        k = first + i
        cols = selected[: options["positions"]]
        top.append([p.codes[j] for j in cols])
        volatility[day] = {p.codes[j]: int(s.volatility[k, j]) for j in cols}
        for j in cols:
            until[j] = i + options["holding"]
        bars = {}
        for j, horizon in list(until.items()):
            code = p.codes[j]
            active.add(code)
            if not p.traded[k, j]:
                continue
            raw = (
                p.open[k, j],
                p.close[k, j],
                p.high[k, j],
                p.low[k, j],
                p.prev[k, j],
                p.vol[k, j],
                p.amount[k, j] * 10,
                p.upper[k, j],
                p.lower[k, j],
            )
            if not all(x > 0 for x in raw):
                raise ValueError(f"incomplete price {day} {code}")
            bars[code] = [round(x * 100) for x in raw]
            if i >= horizon and p.close[k, j] > p.lower[k, j]:
                del until[j]
        prices[day] = bars
    data = dict(
        previous=p.days[first - 1],
        days=days,
        prices=prices,
        options=options,
        codes=sorted(active),
        top=top,
        actions=actions_for(p, days, active),
    )
    if rule.exit and not uniform:
        data.update(dynamicExit=rule.exit, volatilityBps=volatility)
    return data, ranks


def replay(s, rule, n, **kwargs):
    import engine

    data, ranks = make_input(s, rule, n, **kwargs)
    frame = engine.run(data)
    if "missing" in frame:
        raise ValueError("unresolved rights " + str(frame["missing"]))
    for d in frame["daily"]:
        if any(
            not s.p.listed[c][0] <= d["date"] < s.p.listed[c][1] for c in d["positions"]
        ):
            raise ValueError("non-listed holding " + d["date"])
    if (
        abs(
            sum(t["pnl"] or 0 for t in frame["trades"])
            + sum(v["pnl"] for v in frame["openPositions"].values())
            - frame["summary"]["assets"]
            + data["options"]["capital"]
        )
        > 0.011
    ):
        raise ArithmeticError("cash ledger did not reconcile")
    frame.update(
        options=data["options"],
        signalCount=sum(map(len, ranks)),
        selected=data["top"],
        days=data["days"],
        version=rule.id,
    )
    return frame
