"""Usage from rqalpha-worker: python -m research INPUT RESULTS --days 250"""

import argparse
import hashlib
import json
from dataclasses import asdict
from pathlib import Path
from time import monotonic

import numpy as np

from .panel import Panel, build, digest
from .replay import replay
from .signals import RULES, Signals


def write(path, value):
    tmp = path.with_suffix(".tmp")
    tmp.write_text(
        json.dumps(value, ensure_ascii=False, allow_nan=False), encoding="utf8"
    )
    tmp.replace(path)


def run(folder, output, n, warmup, corrected=False):
    started = monotonic()
    p = Panel(folder, n, warmup, corrected)
    output.mkdir(parents=True, exist_ok=True)
    s = Signals(p)
    files = [
        Path(__file__).parent / k
        for k in (
            "__main__.py",
            "replay.py",
            "panel.py",
            "signals.py",
            "../engine.py",
            "../portfolio.py",
        )
    ]
    inputs = [
        folder / ("dividend-" + d.replace("-", "") + ".gz") for d in p.days[-n + 1 :]
    ]
    inputs += sorted(
        f
        for f in folder.glob("dividend-detail*.gz")
        if f.name[15:23] >= p.days[-n].replace("-", "")
    )
    inputs += sorted(folder.glob("index_daily-*.gz"))
    source = hashlib.sha256(
        (p.source + "".join(digest(f) for f in inputs)).encode()
    ).hexdigest()
    rules = hashlib.sha256("".join(digest(f) for f in files).encode()).hexdigest()
    job = dict(
        start=p.days[-n],
        end=p.days[-1],
        corrected=corrected,
        warmup=warmup,
        data=source,
        rules=rules,
        profiles=[asdict(r) for r in RULES],
    )
    report = output / "manifest.json"
    if report.exists() and json.loads(report.read_text(encoding="utf8")) != json.loads(
        json.dumps(job)
    ):
        raise ValueError("changed inputs or rules: choose a new output directory")
    write(report, job)
    write(output / "revisions.json", p.revisions)
    write(output / "coverage.json", {d: p.audits[d] for d in p.days})
    write(output / "differences.json", s.compare())
    write(
        output / "signals.json",
        {
            r.id: [[p.codes[j] for j in row] for row in s.ranked(r, p.start)]
            for r in RULES
        },
    )
    write(
        output / "unfiltered.json",
        {
            k: [[p.codes[j] for j in np.flatnonzero(row)] for row in v[p.start :]]
            for k, v in s.raw.items()
        },
    )
    errors = {}
    for rule in RULES:
        for uniform in [False, True] if rule.optimized else [False]:
            name = rule.id + ("-uniform" if uniform else "")
            saved = output / (name + ".json")
            if saved.exists():
                continue
            try:
                result = replay(s, rule, n, uniform=uniform)
                write(saved, result)
                print(
                    name,
                    result["signalCount"],
                    result["summary"]["assets"],
                    round(monotonic() - started, 1),
                    flush=True,
                )
            except (ArithmeticError, ValueError) as e:
                errors[name] = str(e)
                print(name, e, flush=True)
    write(output / "errors.json", errors)
    if errors:
        raise SystemExit(1)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("input", type=Path)
    parser.add_argument("output", type=Path)
    parser.add_argument("--days", type=int, default=250)
    parser.add_argument("--warmup", type=int, default=140)
    parser.add_argument(
        "--build", type=int, nargs="+", help="prepare frozen annual partitions"
    )
    parser.add_argument("--corrected", action="store_true")
    args = parser.parse_args()
    if args.days < 2 or args.warmup < 121:
        parser.error("at least two sessions and 121 prior sessions required")
    for year in args.build or []:
        build(args.input, year)
    run(args.input, args.output, args.days, args.warmup, args.corrected)
