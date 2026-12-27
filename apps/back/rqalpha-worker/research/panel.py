"""Project raw bars and adjusted snapshots onto a stable, historical instrument index."""

import gzip
import hashlib
import json
from pathlib import Path

import numpy as np

FIELDS = "open close high low prev vol amount upper lower turn change mv float_mv ao ac ah al status".split()


def lines(path):
    with gzip.open(path, "rb") as stream:
        for line in stream:
            yield json.loads(line)


def records(path):
    with gzip.open(path, "rb") as stream:
        return json.load(stream)


def digest(path):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def stock_index(meta):
    base = dict(meta["identity"])["identity"]
    alias = dict(meta["aliases"])
    # Exchange notice 2025-028. Both symbols are present in the vendor adjustment feed.
    alias["300114.SZ"] = "302132.SZ"
    listed = {}
    for item in base["stocks"]:
        old = item["tsCode"]
        code = alias.get(old, old)
        if code not in listed or old == code:
            listed[code] = (item["listDate"], item["delistDate"] or "9999-12-31")
    return sorted(listed), listed, alias


def names(meta, dates, codes, listed, aliases):
    # Values distinguish unknown (-1), unlisted (0), eligible (1) and excluded (2).
    time = np.array(dates)
    pos = {v: i for i, v in enumerate(codes)}
    state = np.zeros((len(time), len(codes)), dtype=np.int8)
    for i, code in enumerate(codes):
        start, end = listed[code]
        state[time.searchsorted(start) : time.searchsorted(end), i] = -1
    registry = dict(meta["identity"])
    for item in sorted(registry["identity"]["names"], key=lambda r: r["startDate"]):
        code = aliases.get(item["tsCode"], item["tsCode"])
        if code not in pos:
            continue
        start, end = listed[code]
        lo = time.searchsorted(max(start, item["startDate"]))
        hi = min(
            time.searchsorted(end), time.searchsorted(item["endDate"] or end, "right")
        )
        state[lo:hi, pos[code]] = status(item["name"])
    for i, date in enumerate(dates):
        for row in registry.get("day:" + date, {}).get("names", []):
            col = pos.get(aliases.get(row["tsCode"], row["tsCode"]))
            if col is not None and state[i, col] == -1:
                state[i, col] = status(row["name"])
    # BSE listing notice 2022-144. The name record starts after the listing.
    if "920971.BJ" in pos:
        col = pos["920971.BJ"]
        mask = (time >= "2022-09-27") & (time <= "2023-05-17")
        state[mask & (state[:, col] == -1), col] = 1
    return state


def status(name):
    s = (name or "").strip().upper()
    if not s:
        return -1
    return 2 if s.startswith(("N", "C")) or "ST" in s or "退" in s else 1


def build(folder, year):
    info = folder / f"{year}.json"
    if info.exists():
        return
    meta = dict(lines(folder / "metadata.gz"))
    dates = [d for (d,) in meta["cal"] if d.startswith(str(year))]
    codes, listed, aliases = stock_index(meta)
    cols = {k: j for j, k in enumerate(codes)}
    cols.update({k: cols[v] for k, v in aliases.items() if v in cols})
    state = names(meta, dates, codes, listed, aliases)
    values = np.full((len(FIELDS), len(dates), len(codes)), np.nan)
    raw = folder / f"{year}.gz"
    fingerprint = hashlib.sha256(
        (digest(folder / "metadata.gz") + digest(raw)).encode()
    )
    published = {
        d
        for d, task, result, *_ in meta["runs"]
        if task == "strategy-factor" and result == "success"
    }
    audit, seen = {}, set()
    for key, rows in lines(raw):
        if key.startswith("f"):
            d = key[1:]
            j = dates.index(d)
            if rows and d in published:
                load_factors(rows[0][0], values[:, j], cols, codes, audit[d])
            continue
        j = dates.index(key)
        if key in seen:
            raise ValueError(f"duplicated session {key}")
        seen.add(key)
        detail = audit[key] = dict(traded=len(rows), unknown_code=0, aliases=0)
        arr = values[:, j]
        for row in rows:
            c = cols.get(row[0])
            if c is None:
                detail["unknown_code"] += 1
                continue
            if np.isfinite(arr[0, c]):
                if not np.array_equal(arr[:9, c], np.asarray(row[1:10], dtype=float)):
                    raise ValueError(f"alias conflict {key} {row[0]}")
                detail["aliases"] += 1
                if row[0] != codes[c]:
                    continue
            arr[:13, c] = row[1:14]
        if key not in published:
            factor = folder / ("stk_factor_pro-" + key.replace("-", "") + ".gz")
            src = records(factor)
            fingerprint.update(digest(factor).encode())
            load_factors(
                (
                    [
                        r["ts_code"],
                        r["open_hfq"],
                        r["close_hfq"],
                        r["high_hfq"],
                        r["low_hfq"],
                    ]
                    for r in src
                ),
                arr,
                cols,
                codes,
                detail,
            )
        missing = (state[j] == -1) & (arr[5] > 0)
        catalog = folder / ("bak_basic-" + key.replace("-", "") + ".gz")
        if missing.any() and catalog.exists():
            fingerprint.update(digest(catalog).encode())
            for item in records(catalog):
                k = cols.get(item["ts_code"])
                if k is not None and missing[k]:
                    state[j, k] = status(item["name"])
        st = folder / ("stock_st-" + key.replace("-", "") + ".gz")
        if missing.any() and st.exists():
            fingerprint.update(digest(st).encode())
            for entry in records(st):
                k = cols.get(entry["ts_code"])
                if k is not None and entry["trade_date"] == key.replace("-", ""):
                    state[j, k] = 2
        for k in np.flatnonzero(arr[5] > 0):
            if listed[codes[k]][0] == key:
                state[j, k] = 2
        arr[-1] = state[j]
    if seen != set(dates):
        raise ValueError(f"calendar mismatch {set(dates) ^ seen}")
    for j, d in enumerate(dates):
        a = values[:, j]
        traded = a[5] > 0
        audit[d].update(
            eligible=int((traded & (a[-1] == 1)).sum()),
            unknown_name=int((traded & (a[-1] == -1)).sum()),
            missing_turnover=int((traded & ~np.isfinite(a[9])).sum()),
            missing_cap=int((traded & ~(a[11] > 0)).sum()),
            missing_adjusted=int((traded & ~(a[14] > 0)).sum()),
            missing_limit=int((traded & ~((a[7] > 0) & (a[8] > 0))).sum()),
        )
    np.save(folder / f"{year}.npy", values)
    info.write_text(
        json.dumps(
            dict(codes=codes, days=dates, audit=audit, source=fingerprint.hexdigest())
        ),
        encoding="utf8",
    )
    print(
        year,
        len(dates),
        {k: sum(r.get(k, 0) for r in audit.values()) for k in audit[dates[0]]},
        flush=True,
    )


def load_factors(rows, a, cols, codes, detail):
    old = 0
    for row in rows:
        col = cols.get(row[0])
        if col is None or row[1] is None:
            continue
        if row[0] != codes[col] and np.isfinite(a[14, col]):
            continue
        a[13:17, col] = row[1:5]
        if len(row) > 5 and row[5] and row[5] != codes[col]:
            old += 1
    detail["prior_basis"] = old


CORRECTIONS = {"2020-09-18", "2020-10-23", "2021-11-16", "2021-11-22", "2022-10-31"}


def research_prices(p):
    # Keep the original annual partitions intact for exact comparisons with the site.
    for d in sorted(CORRECTIONS.intersection(p.days)):
        i = p.days.index(d)
        f = p.folder / ("daily-" + d.replace("-", "") + ".gz")
        p.source = hashlib.sha256((p.source + digest(f)).encode()).hexdigest()
        for row in records(f):
            j = p.cols.get(p.aliases.get(row["ts_code"], row["ts_code"]))
            if j is None or not (p.vol[i, j] > 0):
                continue
            if (row["open"], row["high"], row["low"], row["pre_close"]) != (
                p.open[i, j],
                p.high[i, j],
                p.low[i, j],
                p.prev[i, j],
            ):
                raise ValueError(f"unverified daily data {d} {p.codes[j]}")
            if p.close[i, j] != row["close"] or p.vol[i, j] != row["vol"]:
                p.revisions.append(
                    (d, p.codes[j], "daily", p.close[i, j], row["close"])
                )
                p.close[i, j] = row["close"]
                p.change[i, j] = round(row["pct_chg"], 2)
                p.vol[i, j] = row["vol"]
                p.amount[i, j] = row["amount"]
    # Rebase each traded row to its previous traded mark, using only today's
    # published ex-rights reference price. Vendor rebases must not become returns.
    last = np.full(len(p.codes), np.nan)
    vendor = last.copy()
    for i, d in enumerate(p.days):
        traded = (p.vol[i] > 0) & (p.close[i] > 0) & (p.prev[i] > 0) & (p.ac[i] > 0)
        linked = traded & np.isfinite(last)
        adjusted = last[linked] / p.prev[i, linked]
        for j in np.flatnonzero(
            linked & (np.abs(p.ac[i] / vendor - p.close[i] / p.prev[i]) > 0.001)
        ):
            p.revisions.append(
                (
                    d,
                    p.codes[j],
                    "basis",
                    p.ac[i, j] / vendor[j],
                    p.close[i, j] / p.prev[i, j],
                )
            )
        vendor[traded] = p.ac[i, traded]
        for v, w in ((p.ao, p.open), (p.ah, p.high), (p.al, p.low), (p.ac, p.close)):
            v[i, linked] = w[i, linked] * adjusted
        last[traded] = p.ac[i, traded]


class Panel:
    def __init__(self, folder, size, warmup=140, corrected=False):
        self.folder = folder = Path(folder)
        meta = self.meta = dict(lines(folder / "metadata.gz"))
        self.codes, self.listed, self.aliases = stock_index(meta)
        self.cols = {v: i for i, v in enumerate(self.codes)}
        self.days = [r[0] for r in meta["cal"]][-(size + warmup) :]
        if len(self.days) < size + warmup:
            raise ValueError("insufficient warm-up")
        self.start = warmup
        self.audits, slices = {}, []
        hashes = []
        for year in sorted(set(d[:4] for d in self.days)):
            info = json.loads((folder / f"{year}.json").read_text(encoding="utf8"))
            if info["codes"] != self.codes:
                raise ValueError("mixed identity versions")
            self.audits.update(info["audit"])
            hashes.append(info["source"])
            slices.append(np.load(folder / f"{year}.npy", mmap_mode="r"))
        self.source = hashlib.sha256("".join(hashes).encode()).hexdigest()
        for j, k in enumerate(FIELDS):
            setattr(
                self, k, np.concatenate([part[j] for part in slices])[-len(self.days) :]
            )
        self.revisions = []
        if corrected:
            research_prices(self)
        self.benchmarks = {}
        for code in sorted({i for _, i, _ in meta["index"]}):
            prices = {}
            fn = folder / f"index_daily-{code}.gz"
            if fn.exists():
                prices.update({r["trade_date"]: r for r in records(fn)})
            prices.update(
                {d.replace("-", ""): r for d, c, r in meta["index"] if c == code}
            )
            self.benchmarks[code] = np.array(
                [
                    prices.get(d.replace("-", ""), {}).get("close", np.nan)
                    for d in self.days
                ],
                float,
            )
        self.index = self.benchmarks["000001.SH"]
        self.valid = (
            (self.status == 1)
            & (self.vol > 0)
            & (self.amount > 0)
            & (self.open > 0)
            & (self.close > 0)
            & (self.low > 0)
            & (self.high > 0)
            & (self.prev > 0)
        )
        self.traded = (self.vol > 0) & (self.amount > 0)
        self.one_price = (self.low == self.upper) & (self.high == self.upper)


if __name__ == "__main__":
    import sys

    for y in sys.argv[2:]:
        build(Path(sys.argv[1]), y)
