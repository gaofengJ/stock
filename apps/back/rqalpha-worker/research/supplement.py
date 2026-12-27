"""Fetch only historical data available to the configured Tushare account."""

import argparse
import gzip
import json
import os
import time
import urllib.request
from pathlib import Path

from .panel import CORRECTIONS, lines


def get(api, params, fields):
    payload = json.dumps(
        dict(
            api_name=api,
            token=os.environ["TUSHARE_CONF_TOKEN"],
            params=params,
            fields=fields,
        )
    ).encode()
    request = urllib.request.Request(
        "https://api.tushare.pro",
        data=payload,
        headers={"Content-Type": "application/json"},
    )
    with urllib.request.urlopen(request, timeout=30) as response:
        result = json.load(response)
    if result.get("code") != 0:
        raise ValueError(f"{api} returned code {result.get('code')}")
    data = result["data"]
    if len(data["items"]) >= (2000 if api == "dividend" else 6000):
        raise ValueError(f"{api} returned a potentially truncated page")
    if not data["items"] and api not in ("dividend", "bak_basic"):
        raise ValueError(f"{api} returned no rows")
    return [dict(zip(data["fields"], row, strict=True)) for row in data["items"]]


def supplement(folder, begin):
    meta = dict(lines(folder / "metadata.gz"))
    days = [d.replace("-", "") for (d,) in meta["cal"] if d >= begin]
    available = {
        d.replace("-", "")
        for d, task, status, *_ in meta["runs"]
        if task == "strategy-factor" and status == "success"
    }

    def save(api, name, params, fields):
        output = folder / f"{api}-{name}.gz"
        if output.exists():
            return
        rows = get(api, params, fields)
        if any(
            any(
                r.get(key) != value
                for key, value in params.items()
                if key in ("ex_date", "trade_date", "ts_code")
            )
            for r in rows
        ):
            raise ValueError(f"{api} response did not match {name}")
        tmp = output.with_suffix(".part")
        tmp.write_bytes(
            gzip.compress(json.dumps(rows, ensure_ascii=False).encode(), mtime=0)
        )
        tmp.replace(output)
        time.sleep(0.35)

    for code in sorted({c for _, c, _ in meta["index"]}):
        save(
            "index_daily",
            code,
            dict(ts_code=code, start_date=days[0], end_date=days[-1]),
            "trade_date,ts_code,open,close,high,low,pct_chg,pre_close",
        )
    for date in CORRECTIONS:
        d = date.replace("-", "")
        if d in days:
            save(
                "daily",
                d,
                dict(trade_date=d),
                "ts_code,trade_date,open,close,high,low,pre_close,vol,amount,pct_chg",
            )
    for d in reversed(days):
        save(
            "dividend",
            d,
            dict(ex_date=d),
            "ts_code,div_proc,record_date,ex_date,pay_date,cash_div_tax,stk_div,div_listdate,end_date,imp_ann_date",
        )
        save("bak_basic", d, dict(trade_date=d), "ts_code,name,trade_date")
        catalog = folder / f"bak_basic-{d}.gz"
        if not json.loads(gzip.decompress(catalog.read_bytes())):
            save("stock_st", d, dict(trade_date=d), "ts_code,trade_date,name")
        if d not in available:
            save(
                "stk_factor_pro",
                d,
                dict(trade_date=d),
                "ts_code,trade_date,open_hfq,close_hfq,high_hfq,low_hfq",
            )


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("folder", type=Path)
    parser.add_argument("begin")
    args = parser.parse_args()
    supplement(args.folder, args.begin)
