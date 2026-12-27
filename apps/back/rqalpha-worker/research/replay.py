"""Build a website Replay and execute the very same RQAlpha adapter as website jobs."""

from .panel import records


def distributions(rows, aliases, token):
    # An issuer can pay the annual and first-quarter dividends on one date.
    # A repeated announcement for a single period must only be counted once.
    events = {}
    for r in rows:
        if r["div_proc"] != "实施" or r["ex_date"] != token:
            continue
        c = aliases.get(r["ts_code"], r["ts_code"])
        info = (
            float(r["cash_div_tax"] or 0),
            float(r["stk_div"] or 0),
            r["record_date"],
            r["pay_date"],
            r["div_listdate"],
        )
        if info[0] or info[1]:
            events.setdefault(c, {}).setdefault(r.get("end_date"), set()).add(info)
    return events


REORGANIZATION = ("601989.SH", "600150.SH", "2025-09-05", "2025-09-16", 0.1339)


def payments(c, token, periods):
    # Separate minority payouts and the combined interim + special announcement.
    if (c, token) in {("600989.SH", "20240724"), ("002352.SZ", "20241107")}:
        expected = 0.3158 if c == "600989.SH" else 1.4
        selected = {v for rows in periods.values() for v in rows if v[0] == expected}
        if selected:
            return list(selected)
    if any(len(options) != 1 for options in periods.values()):
        raise ValueError(f"ambiguous payment {c} {token}")
    return [next(iter(options)) for options in periods.values()]


def actions_for(p, days, codes):
    events, locks = {}, {}
    if not hasattr(p, "rights_cache"):
        p.rights_cache = {}
    for i, d in enumerate(days[1:], 1):
        token = d.replace("-", "")
        source = p.folder / f"dividend-{token}.gz"
        detail = p.folder / f"dividend-detail{token}.gz"
        if d not in p.rights_cache:
            rows = records(detail if detail.exists() else source)
            p.rights_cache[d] = distributions(rows, p.aliases, token)
        for c, periods in p.rights_cache[d].items():
            if c not in codes:
                continue
            items = payments(c, token, periods)
            record = days[i - 1].replace("-", "")
            if any(
                reg != record or cash and pay != token or bonus and not listing
                for cash, bonus, reg, pay, listing in items
            ):
                continue
            events.setdefault(d, {})[c] = [
                sum(x[0] for x in items),
                sum(x[1] for x in items),
                int(record),
            ]
            for _, bonus, _, _, listing in items:
                if bonus and listing > token:
                    locks.setdefault(d, {})[c] = max(
                        locks.get(d, {}).get(c, ""), listing
                    )
    return events, locks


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
    old, new, delisted, listing, ratio = REORGANIZATION
    depth = 20 if options.get("refill") else options["positions"]
    actions, locks = actions_for(
        p,
        days,
        {p.codes[j] for selected in ranks for j in selected[:depth]},
    )
    frozen = {}
    for i, (day, selected) in enumerate(zip(days, ranks)):
        k = first + i
        cols = selected[:depth]
        top.append([p.codes[j] for j in cols])
        volatility[day] = {p.codes[j]: int(s.volatility[k, j]) for j in cols}
        for j in cols:
            until[j] = i + options["holding"]
        bars = {}
        for j, horizon in list(until.items()):
            code = p.codes[j]
            active.add(code)
            if code in locks.get(day, {}):
                frozen[code] = locks[day][code]
            original = j
            if code == old and day >= listing:
                j = p.cols[new]
                if day == listing:
                    actions.setdefault(day, {})[old] = [
                        0,
                        ratio - 1,
                        int(days[i - 1].replace("-", "")),
                    ]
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
            if (
                i >= horizon
                and p.close[k, j] > p.lower[k, j]
                and day.replace("-", "") >= frozen.get(code, "")
            ):
                del until[original]
        prices[day] = bars
    data = dict(
        previous=p.days[first - 1],
        days=days,
        prices=prices,
        options=options,
        codes=sorted(active),
        top=top,
        actions=actions,
        lockUntil=locks,
    )
    exit_rule = options.get("dynamicExit", rule.exit if not uniform else ())
    if exit_rule:
        data.update(dynamicExit=exit_rule, volatilityBps=volatility)
    return data, ranks


def replay(s, rule, n, **kwargs):
    import engine

    data, ranks = make_input(s, rule, n, **kwargs)
    frame = engine.run(data)
    if "missing" in frame:
        raise ValueError("unresolved rights " + str(frame["missing"]))
    for d in frame["daily"]:
        if any(
            not s.p.listed[c][0] <= d["date"] < s.p.listed[c][1]
            and not (c == REORGANIZATION[0] and d["date"] >= REORGANIZATION[2])
            for c in d["positions"]
        ):
            raise ValueError("non-listed holding " + d["date"] + str(d["positions"]))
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
