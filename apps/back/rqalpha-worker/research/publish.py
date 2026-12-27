"""Generate the private experiments archive and the public aggregate data product."""

import hashlib
import shutil
import sys
from pathlib import Path

from .baseline import export, f, read, save, table, write
from .experiments import FOLDS
from .signals import RULES

DECISIONS = [
    "保留三日确认作形态标签。降低振幅上限在三个验证段中有两段反向，暂不设硬门槛。",
    "末日缩量在三段验证中均未提高超额，保留二日确认。与三日确认并列观察。",
    "换手率超过 20% 的高波动段值得标记。三段均改善但未通过多重校正，保留 5% 下限。",
    "取消换手下限可降低亏损，验证期方向不稳。作为覆盖标签，避免与跳空三连阳重复加分。",
    "少数极端赢家拉高均值，开盘可参与性弱。振幅筛选仅观察，暂停将单纯缺口当作优先信号。",
    "上影放宽至 2% 增加覆盖，资金仍大幅亏损，保留 3% 对照。重点跟踪冲高回落。",
    "不建议将成交额当作突破质量。保留原版作对照，优先复核择时与较低涨幅排序。",
    "中间量收紧到 60% 未带来跨期改善，保留 80% 与原有企稳条件。",
    "最近 500 日收益不能跨期复现。保留首次状态，持续满足留作对照。",
    "保留择时、低涨幅优先与动态退出。费用压力明显，尚需独立数据验证。",
    "降低上影阈值在前段和更早历史不稳定。保留原预设，优先积累有效日期。",
    "7% 反弹下限在近 500 日改善，但更早区间恶化，维持 5% 并跟踪。",
]
FORMULAS = [
    "向上缺口起三日收阳，后两日低点均高于缺口前高。",
    "缺口日及次日收阳，次日低点高于缺口前高。",
    "三日保留缺口，首日成交额较前一日增加，三日自由换手均大于 5%。",
    "三日均收阳，不要求逐日涨价或额外量比。",
    "连续两日最低高于前一日最高，不要求收阳。",
    "跳空日上影超过昨收 3%，次日收阳突破前高且保留缺口。",
    "收盘突破此前 20 日高点，成交量至少为前 5 日均量 1.5 倍，自由换手大于 5%。",
    "10 日内最近放量突破后至少隔一日，低点在突破位下 2% 至上 3%，中间均量不超突破日 80%，收阳收复突破位且上涨。",
    "5、10、20、60、120 日均线依次多头且全部上行，取首次。",
    "放量突破取消换手门槛，要求上证站上 10 日线、宽度至少 45% 且情绪通过。动态退出按 1.5、2、1 倍波动。",
    "上影反包取消换手门槛，涨幅低于 8%，宽度至少 55%。动态退出按 0.75、1、0.5 倍波动。",
    "缩量回踩当日涨幅至少 5% 且未封涨停，宽度至少 55%。",
]


def render(root, out):
    folder = root / "final500"
    trials, execution, validation, older, new = [
        read(folder / (k + ".json"))
        for k in ("experiments", "execution", "validation", "older", "new")
    ]
    datasets = {
        str(n): read(root / f"final{n}" / "study.json") for n in (250, 500, 1553)
    }
    frozen = read(folder / "manifest.json")
    site = read(root / "series500" / "study.json")
    days = read(folder / "volumeBreakout.json")["days"]
    aggregate = dict(
        cutoff=frozen["end"],
        id="R1-" + frozen["end"].replace("-", ""),
        source=frozen["data"],
        rules=frozen["rules"],
        rows=[],
    )
    path = out / "明细" / "500"
    for k in ("experiments", "execution", "validation", "older", "new"):
        shutil.copyfile(folder / (k + ".json"), path / (k + ".json"))
    for k in ("execution", "validation", "older", "factor"):
        shutil.copytree(folder / k, path / k, dirs_exist_ok=True)
    summary = []
    allrows = [
        [
            "版本",
            "实验项",
            "新增",
            "剔除",
            "入选",
            "匹配",
            "有效日",
            "超额",
            "训练增量",
            "验证一",
            "验证二",
            "验证三",
            "历史复核",
            "同日配对",
            "下界",
            "上界",
            "q",
        ]
    ]
    capital = [
        [
            "版本",
            "执行条件",
            "净收益",
            "回撤",
            "平仓",
            "费用",
            "平均仓位",
            "空仓日",
            "未成交",
        ]
    ]
    rules = []
    failures = []
    ranking = []
    controls = []
    links = []
    for i, r in enumerate(RULES):
        key = r.id
        study = datasets["500"][key]
        x = trials[key]
        val = validation[key]
        execs = execution[key]
        early = older[key]
        name = x["selected"]
        cand = x["rows"][name]
        c = x["capital"]["candidate"]
        rank = {
            "amount": "成交额降序",
            "lowChange": "涨幅升序",
            "volumeMultiple": "量比降序",
        }[r.rank]
        rules.append([r.label, FORMULAS[i], rank, r.holding])
        conditions = execs["conditions"]
        report = out / "逐策略" / f"{i + 1:02d}-{r.label}.md"
        links.append(f"[{r.label}](逐策略/{report.name})")

        def dt(v):
            return f(v["totalReturn"])

        def dd(v):
            return f(v["drawdown"])

        summary.append(
            [
                r.label,
                name,
                *map(f, cand["delta"]),
                f"{cand['q']:.3f}",
                dt(study["current"]),
                dt(c),
                dt(early["base"]["capital"]),
                dt(early["candidate"]["capital"]),
            ]
        )
        for label, a in x["rows"].items():
            allrows.append(
                [
                    r.label,
                    label,
                    a["added"],
                    a["removed"],
                    a["hits"],
                    a["count"],
                    a["days"],
                    a["excess"],
                    *a["delta"],
                    a["paired"],
                    *a["interval"],
                    a["q"],
                ]
            )
        for label, a in conditions.items():
            capital.append(
                [
                    r.label,
                    label,
                    a["totalReturn"],
                    a["drawdown"],
                    a["closed"],
                    a["fees"],
                    a["invested"],
                    a["idleDays"],
                    a["skipped"],
                ]
            )
        for label, a in execs["ranking"].items():
            ranking.append(
                [
                    r.label,
                    label,
                    *[a[str(j)]["lift"] for j in [3, 5, 10]],
                    a["5"]["days"],
                ]
            )
        controls.append(
            [
                r.label,
                dt(study["current"]),
                dt(study["uniform"]),
                dt(conditions["次日收盘"]),
                dt(conditions["双倍佣金滑点"]),
                dt(conditions["前20递补"]),
                dt(conditions["随机排序"]),
                dt(conditions["同频随机日"]),
            ]
        )
        failures.append([r.label, *[f(v["rate"]) for v in val["outcomes"].values()]])
        detail = report.read_text(encoding="utf8").split("## 因子与复核")[0].strip()
        segs = [
            [
                a["from"],
                a["end"],
                dt(a["base"]),
                dt(a["candidate"]),
                dd(a["base"]),
                dd(a["candidate"]),
            ]
            for a in val["sessions"]
        ]
        items = [
            detail,
            "## 因子与复核",
            FORMULAS[i] + f" 按{rank}，最多持有 {r.holding} 日。",
            DECISIONS[i],
            f"训练期首选 {name}，三段及历史复核的超额增量依次为 {'、'.join(map(f, cand['delta'][1:]))} 个百分点。同日配对 95% 区间为 {' 至 '.join(map(f, cand['interval']))}，校正后 q 为 {cand['q']:.4f}。",
            table(
                "单项实验 新增 剔除 匹配日 超额 训练增量 末段增量".split(),
                [
                    [
                        k,
                        v["added"],
                        v["removed"],
                        v["days"],
                        f(v["excess"]),
                        f(v["delta"][0]),
                        f(v["delta"][-1]),
                    ]
                    for k, v in x["rows"].items()
                ],
            ),
            table("起始 截止 原预设 候选 原回撤 候选回撤".split(), segs),
            f"更早 500 日原预设 {dt(early['base']['capital'])}%，候选 {dt(early['candidate']['capital'])}%。最近 500 日候选 {dt(c)}%，压力费用下 {dt(x['capital']['stress'])}%，相同压力的原预设 {dt(x['capital']['originalStress'])}%。",
        ]
        if x.get("joint"):
            joint = x["joint"]
            items.append(
                f"训练期前两项 {' 与 '.join(joint['names'])} 同时满足时命中 {joint['stats']['hits']} 次，匹配超额 {f(joint['stats']['excess'])}。联合条件只缩窄两个实验的交集。"
            )
        if r.optimized:
            items += [
                table(
                    "范围 入选 匹配日 超额".split(),
                    [
                        [k, v["hits"], v["matchedDays"], f(v["excess"])]
                        for k, v in study["paired"].items()
                    ],
                ),
                f"择时前 {study['before']['hits']} 次。入选后波动缺失 {study['volatility']['missing']} 次，截取到 2% 至 6% 边界 {study['volatility']['clipped']} 次。仅配置动态退出时使用。",
            ]
        items += [
            "## 排序与执行",
            table(
                "排序 日期 前3增益 前5增益 前10增益".split(),
                [
                    [k, v["5"]["days"], *[f(v[str(n)]["lift"]) for n in [3, 5, 10]]]
                    for k, v in execs["ranking"].items()
                ],
            ),
            table(
                "条件 净收益 回撤 平仓 仓位 费用".split(),
                [
                    [k, dt(v), dd(v), v["closed"], f(v["invested"]), f(v["fees"])]
                    for k, v in conditions.items()
                ],
            ),
            "未下单和未成交分别统计。"
            + "，".join(
                f"{k} {v} 次"
                for k, v in {
                    **execs["opportunities"],
                    **study["current"]["causes"],
                }.items()
            )
            + "。",
            "## 失败与反向比较",
            table(
                "标签 样本 比例 代表日期与股票".split(),
                [
                    [
                        k,
                        v["n"],
                        f(v["rate"]),
                        "、".join(
                            f"{d} {code} {f(y)}%" for d, code, y in v["cases"][:2]
                        ),
                    ]
                    for k, v in val["outcomes"].items()
                ],
            ),
            table(
                ["特征", "可比组", "强组减弱组"],
                [[k, v["groups"], f(v["spread"])] for k, v in val["contrast"].items()],
            ),
        ]
        save(report.parent, report.name, items)
        windows = {}
        for n, data in datasets.items():
            t = data[key]
            h = t["stats"]
            windows[n] = dict(
                days=h["days"],
                hits=h["hits"],
                matched=h["matched"],
                buy=h["buyRate"],
                excess=h["excess"],
                lift=t["ranking"]["5"]["lift"],
                net=t["current"]["totalReturn"],
                risk=t["current"]["drawdown"],
                uniform=t["uniform"]["totalReturn"],
                pending=h["pending"],
                low=h["interval"][0],
                high=h["interval"][1],
                opened=t["horizons"]["5"]["fromOpen"],
            )
        aggregate["rows"].append(
            dict(
                id=key,
                label=r.label,
                formula=FORMULAS[i],
                order=rank,
                holding=r.holding,
                assessment=DECISIONS[i],
                windows=windows,
                candidate=name,
                folds=cand["delta"][1:],
                q=cand["q"],
                candidateNet=c["totalReturn"],
                stress=conditions["双倍佣金滑点"]["totalReturn"],
                original=site[key]["current"]["totalReturn"],
                prior=early["base"]["capital"]["totalReturn"],
                priorCandidate=early["candidate"]["capital"]["totalReturn"],
            )
        )
    write(out / "R1.json", aggregate)
    export(out, "03-因子实验.csv", allrows)
    export(out, "04-交易实验.csv", capital)
    export(
        out,
        "04-排序实验.csv",
        [["版本", "排序", "前3增益", "前5增益", "前10增益", "前5日期数"], *ranking],
    )
    save(
        out,
        "03-因子与参数.md",
        [
            "# 阶段 3　因子与参数",
            "先按[登记标准](03-实验登记.md)从训练区间筛选，所有历史都已接触。首轮共 237 组单项，连续分组按前 195 个可成熟信号日定边界，后 300 日复查。适用时另对首两项取交集。所有变体保留原始资格、身份、非一字涨停要求。形态日成交额严格超过 5,000 万元，末日收盘在振幅上半区，形态原版每天自由流通换手超过 5%。趋势默认成交额和收盘条件作用于信号日及回踩引用的突破日。",
            table(["版本", "条件", "排序", "最长持有日"], rules),
            "### 阅读结果",
            "逐项明细列出命中变化、各段增量和校正值。连续分组界限及分组收益保存在 experiments.json 的 buckets。无新增且无剔除的变体在本区间没有独立区分力。详见[全部实验](03-因子实验.csv)和[逐股证据](03-逐股证据.csv.gz)。",
            "　".join(links),
        ],
    )
    save(
        out,
        "04-交易与失败归因.md",
        [
            "# 阶段 4　交易与失败归因",
            "所有对照独立运行 500 日，不做事后最优组合。费用加倍指单边滑点和佣金加倍，最低佣金升至 10 元。参与率压力以昨日成交额万分之一为上限。递补最多向后查至第 20 名。同频日按有信号且通过门槛的日期数随机抽取，实际成交日和仓位可能不同。",
            table(
                "策略 预设 统一 次收 双倍成本 递补 随机排序 同频日".split(), controls
            ),
            "放量突破 B 的选股池不变，只切换成交额排序，收益从 +31.5% 降至 −11.5%。单独关闭择时降到 −36.2%。固定三日仍为正，表明本期增量主要集中在过滤和排序。单独对照不能相加。",
            table(["策略", *val["outcomes"].keys()], failures),
            "比例以五日已有收盘样本为分母，事件可能重叠。跌回信号前高以下仅在突破类中解释为假突破。强弱对照仅在同一交易日、板块、市值与成交额分位组中比较五日涨跌至少 5% 的两组。代表股票、日期、量比等见逐策略报告。",
            "[228 项资金实验](04-交易实验.csv)　[108 项排序实验](04-排序实验.csv)　[逐笔成交](明细/500/execution)",
        ],
    )
    newrows = [
        [
            k,
            v["hits"],
            v["days"],
            f(v["excess"]),
            f(v["paired"]),
            dt(v["controls"]["原型"]["capital"]),
            dt(v["controls"]["新规则"]["capital"]),
        ]
        for k, v in new.items()
    ]
    save(
        out,
        "05-历史复核与新策略.md",
        [
            "# 阶段 5　历史复核",
            "三段各 60 日及末段 120 日分别空仓开始，每段末日按市值计未平仓。信号在每段末剔除五天，表中训练、三段和末段为匹配超额相对原预设变化，单位为百分点。其后为当期与更早 500 日的连续资金净收益百分数。",
            table(
                "版本 候选 训练 一 二 三 末段 q 当前 候选收益 早期 早期候选".split(),
                summary,
            ),
            "单项校正使用 237 项配对检验，10 日块均值双侧正态近似，BH 控制多重比较。稀疏样本依赖分块，不据单个 q 值升版。连续三日收阳放开换手虽在全窗改善，三段平均增量为负。缩量回踩优化版 7% 下限更早年份反向，不能依近 500 日选择。没有一项满足全部升级条件。",
            "## 三个预登记新假设",
            table("假设 信号 匹配日 超额 同日差 原型净收益 新净收益".split(), newrows),
            "均保留研究结果，无一启用。[交集和资金对照](明细/500/new.json)",
            "## 未见数据",
            "从 2026-12-25 之后新增交易日开始，累计满 60 个交易日做首次独立更新。末五日未到期单列，未授权自动切换任何规则。",
        ],
    )
    audit = dict(
        seed=427,
        folds=[[days[a], days[b - 1]] for a, b in FOLDS],
        source=frozen["data"],
        version=frozen["rules"],
        statuses={
            "base": 45,
            "single": len(allrows) - 1,
            "execution": len(capital) - 1,
            "flat": 96,
            "earlier": 24,
            "new": len(new),
        },
        hashes={
            k.name: hashlib.sha256(k.read_bytes()).hexdigest()
            for k in sorted(Path(__file__).parent.glob("*.py"))
        },
    )
    write(out / "研究清单.json", audit)


if __name__ == "__main__":
    render(Path(sys.argv[1]), Path(sys.argv[2]))
