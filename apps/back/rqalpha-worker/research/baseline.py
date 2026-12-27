"""Render reports and CSVs directly from the audited batch outputs."""

import csv
import json
import shutil
import sys
from collections import Counter
from pathlib import Path

import numpy as np

from .__main__ import write
from .panel import Panel
from .signals import RULES


def read(file):
    return json.loads(file.read_text(encoding="utf8"))


def f(n):
    return "—" if n is None else f"{n:+.2f}"


def table(columns, rows):
    lines = [
        "|" + "|".join(columns) + "|",
        "|" + "|".join(["---"] * len(columns)) + "|",
    ]
    return "\n".join(
        lines + ["|" + "|".join(str(x) for x in row) + "|" for row in rows]
    )


def save(out, name, blocks):
    (out / name).write_text("\n\n".join(blocks) + "\n", encoding="utf8")


def export(out, name, rows):
    with (out / name).open("w", encoding="utf-8-sig", newline="") as stream:
        w = csv.writer(stream)
        w.writerows(rows)


def baseline(root, out):
    out.mkdir(exist_ok=True, parents=True)
    folder = root / "final1553"
    coverage = read(folder / "coverage.json")
    panel = Panel(root, 1553)
    gaps = [["日期", "股票", "项目"]]
    for i, j in zip(*np.where(panel.traded & ~(panel.mv > 0))):
        gaps.append([panel.days[i], panel.codes[j], "总市值"])
    export(out, "01-缺失.csv", gaps)
    rows = []
    for year in sorted(set(d[:4] for d in coverage)):
        days = [r for d, r in coverage.items() if d.startswith(year)]
        a = Counter()
        for row in days:
            a.update(row)
        rows.append(
            [
                year,
                len(days),
                a["traded"],
                a["eligible"],
                a["missing_cap"],
                a["unknown_name"],
                a["missing_adjusted"],
                a["missing_limit"],
            ]
        )
    revisions = read(folder / "revisions.json")
    counts = Counter(r[2] for r in revisions)
    export(
        out,
        "01-修订.csv",
        [["日期", "股票", "项目", "原始收盘或倍率", "新收盘或倍率"], *revisions],
    )
    save(
        out,
        "01-数据质量.md",
        [
            "# 阶段 1　历史行情审计",
            "以 2026-12-25 为截点，自 2020-01-02 起共 1,693 个交易日。前 140 日做预热，长窗口在 2020-08-03 空仓开始。2020 至 2023 年取本地备份，970 日逐日核对生产库有成交行数和五项汇总。其余年份取数据库只读导出。行情以元、手、千元、市值万元、自由流通换手百分数保存。未成交日不按零收益计入样本。持仓停牌按末次收盘估值，恢复可卖后再退出。",
            table(
                "年份 日期 成交行 身份可用 缺市值 身份不明 缺复权 缺限价".split(), rows
            ),
            "缺总市值只影响匹配与复盘市值过滤。详见[逐股缺口](01-缺失.csv)。身份可用已排除历史 ST、退市整理、新股等，不等同于最终入选。没有逐日停牌公告的无行情日按不可交易处理，无法逐条区分缺报或停牌。",
            "原始日线外补齐历史名称、ST 名册、复权、除权除息及八个指数。历史代码按[中航代码变更](https://static.cninfo.com.cn/finalpage/2025-02-15/1222544408.PDF#page=1)及[天马新材上市资料](https://www.bse.cn/disclosure/2022/2022-09-22/1663843329_555377.pdf#page=1)核对。北证 50 只有部分历史，行业成分和公告风险没有完整的当时版本，未用现在的分类代替。",
            f"五个日期有 {counts['daily']} 条收盘或成交量与 Tushare 日线不一致。保持网站原数据，研究副本用同日原始记录替换。识别 {counts['basis']} 次相邻有效行情的复权倍率偏差超过 0.1 个百分点。所有研究收益按当日昨收参考价与上次成交收盘衔接，避免基准切换产生虚假涨跌。参考价链与官方送转、现金到账存在精度差，资金回放仍独立计权息。详见[研究修订](01-修订.csv)。",
            "原始 117 日快照无差异。研究口径变化见各窗口 differences.json。先用相同原始数据重放，再只切换研究价格，最近 117 日内 21 个日期和策略组合发生变化，属于复权计算口径差异，不覆盖线上快照。",
            "依据[换股登记](https://static.cninfo.com.cn/finalpage/2025-09-04/1224636675.PDF#page=1)和[新增股份上市公告](https://static.cninfo.com.cn/finalpage/2025-09-12/1224653315.PDF#page=29)，中国重工在 2025-09-16 以 0.1339 比例折成中国船舶，账本保留原信号码，零股按引擎四舍五入。送股未上市时整笔顺延。宝丰能源按[中小股东方案](https://static.cninfo.com.cn/finalpage/2024-07-18/1220664182.PDF#page=4)每股 0.3158 元，顺丰 2024-11-07 两笔合计 1.4 元，排除重复汇总。未按持股时长另扣红利税。",
        ],
    )
    detail = out / "明细"
    detail.mkdir(exist_ok=True)
    results = {}
    summary = [
        "# 阶段 2　12 个版本全量基准",
        "三段均截至 2026-12-25，窗口彼此重叠。各自从十万元开始，按网站费用、最多五只、次日开盘。统一执行保持选股与择时，按成交额降序固定持有五天。基准费率为佣金 0.025%，最低 5 元，过户费 0.001%，卖出印花税 0.05%，单边滑点 0.1%。",
        "信号按收盘形成。五日超额按同日、同上市板块、相同总市值及成交额五分位的非命中股票比较，每格至少五个对照，先求日均再等权。前五增益只在候选至少五只的同一批日期比较。可买率排除末日，开盘无成交或封涨停不算可买。收益、回撤、可买率为百分数，增益为百分点。",
    ]
    review = [
        "# 复盘候选与策略交集",
        "仅合并九个原版，按同日同股去重，按总市值严格小于 200 亿元形成观察范围。形态、突破回踩、均线分为三族。历史减持等风险公告没有完整当时版本，市值筛选后的风险状态全部列为未知，不作已通过风险审核的结论。",
    ]
    for n in (250, 500, 1553):
        folder = root / f"final{n}"
        info = read(folder / "manifest.json")
        assert not read(folder / "errors.json")
        data = read(folder / "study.json")
        rv = read(folder / "review.json")
        original = read(root / f"series{n}" / "study.json") if n <= 500 else {}
        results[n] = data
        part = detail / str(n)
        part.mkdir(exist_ok=True)
        for name in (
            "study",
            "review",
            "manifest",
            "differences",
            "coverage",
            "revisions",
            "errors",
            "unfiltered",
            "signals",
            *[r.id for r in RULES],
            *[r.id + "-uniform" for r in RULES if r.optimized],
        ):
            shutil.copyfile(folder / (name + ".json"), part / (name + ".json"))
        if original:
            write(part / "网站口径.json", original)
        header = "版本 信号日 入选 到期 匹配 可买率 五日超额 前五增益 净收益 回撤 统一收益".split()
        t = []
        for rule in RULES:
            r = data[rule.id]
            s, c, u = r["stats"], r["current"], r["uniform"]
            assert abs(c["ledgerDiff"]) < 0.011 and abs(u["ledgerDiff"]) < 0.011
            t.append(
                [
                    rule.label,
                    s["days"],
                    s["hits"],
                    s["matured"],
                    s["matched"],
                    f(s["buyRate"]),
                    f(s["excess"]),
                    f(r["ranking"]["5"]["lift"]),
                    f(c["totalReturn"]),
                    f(c["drawdown"]),
                    f(u["totalReturn"]),
                ]
            )
        export(out, f"02-{n}日.csv", [header, *t])
        summary.extend(
            [
                f"## {n} 日，从 {info['start']} 起",
                table(header, t),
                f"[批次配置](明细/{n}/manifest.json)　[信号与账户指标](明细/{n}/study.json)　[全部入选明细](明细/{n}/signals.json)",
            ]
        )
        scope = rv["universe"]["小于200亿元"]
        review.extend(
            [
                f"## {n} 个交易日",
                f"入选 {rv['universe']['全部']['hits']} 个股票日，市值缺失 {rv['missingCap']} 个，筛选后 {scope['hits']} 个。无法核实的历史风险同为 {scope['hits']} 个。",
                table(
                    ["名单", "股票日", "匹配日", "五日超额", "中位数"],
                    [
                        [k, v["hits"], v["matchedDays"], f(v["excess"]), f(v["median"])]
                        for k, v in rv["universe"].items()
                    ],
                ),
                table(
                    ["排序", "前3增益", "前5增益", "前10增益"],
                    [
                        [k, *[f(v[str(i)]["lift"]) for i in [3, 5, 10]]]
                        for k, v in rv["rank"].items()
                    ],
                ),
            ]
        )
        cross = [
            [
                "甲",
                "乙",
                "同日同股",
                "占甲百分比",
                "占乙百分比",
                "交集超额",
                "仅甲超额",
                "仅乙超额",
                "交集匹配日",
            ]
        ]
        for item in rv["pairs"]:
            a, b, c = item["一起"], item["仅前者"], item["仅后者"]
            h = a["hits"]
            cross.append(
                [
                    item["first"],
                    item["second"],
                    h,
                    f(100 * h / (h + b["hits"])),
                    f(100 * h / (h + c["hits"])),
                    f(a["excess"]),
                    f(b["excess"]),
                    f(c["excess"]),
                    a["days"],
                ]
            )
        export(out, f"02-交叉{n}.csv", cross)
        review.append(f"[36 组交集明细](02-交叉{n}.csv)")
    review.insert(
        1,
        "500 日内，跳空三连阳的 3,019 次入选全部命中连续三日收阳。应保留形态标签，避免同族重复加分。现行小流通市值优先的前五相对全名单低 1.09 个百分点。保留既有观察和保存流程，排序仅作浏览便利，不能解释为收益优先级。",
    )
    summary.insert(
        1,
        "500 日连续缺口的日均匹配超额为 +1.16 个百分点，次日实际可买样本从开盘到第五日收盘均值为 −1.18%。放量突破 B 五日超额接近零，长期资金结果却高于统一执行，应继续拆解排序与退出。九原版在长窗口的默认资金收益均为负。",
    )
    save(out, "02-基准回测.md", summary)
    save(out, "02-复盘候选.md", review)
    byrule = out / "逐策略"
    byrule.mkdir(exist_ok=True)
    for j, r in enumerate(RULES, 1):
        rows = []
        for n, d in results.items():
            v = d[r.id]
            s, c = v["stats"], v["current"]
            rows.append(
                [
                    n,
                    s["first"],
                    s["pending"],
                    s["missing"],
                    f(s["mean"]),
                    f(s["median"]),
                    f(s["trimmed"]),
                    f(s["positive"]),
                    f(s["excess"]),
                    " 至 ".join(map(f, s["interval"])),
                    c["closed"],
                    f(c["fees"]),
                    f(c["invested"]),
                    f(c["totalReturn"]),
                    f(c["drawdown"]),
                ]
            )
        value = results[500][r.id]
        save(
            byrule,
            f"{j:02d}-{r.label}.md",
            [
                f"# {r.label}",
                "## 信号与资金",
                table(
                    "窗口 首次 未到期 缺行情 均值 中位数 截尾均值 上涨率 超额 95%区间 平仓 费用元 仓位 净收益 回撤".split(),
                    rows,
                ),
                "95% 区间用 10 日整块重采样 1,000 次。截尾均值去除两端各 5%。收益和仓位单位为百分数，超额为百分点。",
                "## 500 日路径",
                table(
                    "持有日 样本 均值 中位数 上涨率 隔夜 次开起算 次收起算 最大有利 最大不利".split(),
                    [
                        [
                            h,
                            a["n"],
                            *[
                                f(a[k])
                                for k in (
                                    "mean",
                                    "median",
                                    "win",
                                    "overnight",
                                    "fromOpen",
                                    "fromClose",
                                    "mfe",
                                    "mae",
                                )
                            ],
                        ]
                        for h, a in value["horizons"].items()
                    ],
                ),
                "第一日仅观察，不支持日内往返。最高低价不用于推断盘中成交先后。",
                table(
                    ["市场", "匹配日", "超额"],
                    [
                        [k, a["days"], f(a["excess"])]
                        for k, a in value["environment"].items()
                    ],
                ),
                f"[逐笔成交与净值](../明细/500/{r.id}.json)",
            ],
        )


if __name__ == "__main__":
    baseline(Path(sys.argv[1]), Path(sys.argv[2]))
