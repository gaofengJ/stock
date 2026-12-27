"""Single-factor interventions defined independently of any future returns."""

import numpy as np

from .signals import (
    RULES,
    breakouts,
    candlesticks,
    every,
    five_ma,
    lag,
    pullbacks,
    roll,
)


def variants(s, rule):
    p = s.p
    key = rule.key
    opt = rule.optimized
    current = s.masks[rule.id]
    shape = key in [r.key for r in RULES[:6]]
    trend = key == "fiveMaUp"
    volume = key == "volumeBreakout"
    close, high, low = s.optimized_prices if opt else (p.ac, p.ah, p.al)
    gate = np.ones((len(close), 1), bool)
    if opt:
        gate = (
            ((s.width >= 45) & s.market_up & s.sentiment) if volume else s.width >= 55
        )[:, None]

    def change(**kwargs):
        amount = kwargs.pop("amount", 50000)
        zone = kwargs.pop("zone", 0.5)
        turn = kwargs.pop("turnover", None if opt else 5)
        if shape:
            mask = candlesticks(
                p, key, turnover=turn, amount=amount, zone=zone, **kwargs
            )
            if opt:
                mask &= p.change < 8
        elif trend:
            mask = five_ma(p, amount=amount, zone=zone, **kwargs)
        elif volume:
            mask, _ = breakouts(p, close, high, amount=amount, zone=zone, **kwargs)
            if turn is not None:
                mask &= p.turn > turn
        else:
            br, price = breakouts(p, close, high, amount=amount, zone=zone)
            mask = pullbacks(
                p, close, low, br, price, amount=amount, zone=zone, **kwargs
            )
            if opt:
                mask &= (p.change >= 5) & (p.close != p.upper)
        return mask & gate

    if not np.array_equal(change(), current):
        raise ValueError(f"baseline mismatch {rule.id}")
    for v in (0, 30000, 100000):
        yield f"成交额>{v // 10}万元", change(amount=v)
    for v in (0, 0.7):
        yield f"收盘位置≥{v * 100:.0f}%", change(zone=v)
    if shape or volume:
        for v in [3, 5, 8] if opt else [None, 3, 8]:
            yield ("不限换手" if v is None else f"换手>{v}%"), change(turnover=v)
    else:
        yield "当日换手>5%", current & (p.turn > 5)
    yield "仅首次命中", current & ~lag(current)
    yield (
        "前20日强于上证",
        current & (close / lag(close, 20) > (p.index / lag(p.index, 20))[:, None]),
    )
    yield "振幅均值≤5%", current & (s.volatility <= 500)
    yield "市值<200亿", current & (p.mv > 0) & (p.mv < 2e6)
    if opt:
        raw = s.raw[rule.id]
        yield "关闭全部择时", raw
        center = 45 if volume else 55
        for v in (center - 5, center + 5):
            allow = s.width >= v
            if volume:
                allow &= s.market_up & s.sentiment
            yield f"宽度≥{v}%", raw & allow[:, None]
        if volume:
            yield "去指数", raw & ((s.width >= 45) & s.sentiment)[:, None]
            yield "去情绪", raw & ((s.width >= 45) & s.market_up)[:, None]
            yield "去宽度", raw & (s.market_up & s.sentiment)[:, None]
        elif shape:
            for v in (6, 10, 100):
                yield (
                    ("取消8%上限" if v == 100 else f"反包涨幅<{v}%"),
                    gate & candlesticks(p, key, turnover=None) & (p.change < v),
                )
        else:
            br, price = breakouts(p, close, high)
            b = pullbacks(p, close, low, br, price) & gate
            yield "允许封涨停", b & (p.change >= 5)
            yield "取消5%下限", b & (p.close != p.upper)
            for v in [3, 7]:
                yield f"回踩涨幅≥{v}%", b & (p.close != p.upper) & (p.change >= v)
    if shape:
        if key != "threeDaysHighVol":
            for v in (0.5, 1):
                yield f"缺口>{v}%", change(gap=v)
        if key in ("gapThreeUp", "gapTwoUp", "threeDaysHighVol"):
            n = 2 if key == "gapTwoUp" else 3
            yield "收盘逐日抬高", current & every(p.close > p.prev, n - 1)
            yield "累计涨幅≤15%", current & (p.close <= 1.15 * lag(p.prev, n - 1))
            yield "末日缩量", current & (p.vol < lag(p.vol))
            yield "末日量比≥1.5", current & (s.ratio >= 1.5)
            yield "实体过半", current & ((p.close - p.open) > 0.5 * (p.high - p.low))
            if key != "threeDaysHighVol":
                yield "距缺口前高>2%", current & (p.low > 1.02 * lag(p.high, n))
                yield (
                    "允许末日回补",
                    lag(
                        candlesticks(p, "gapTwoUp", zone=0)
                        if n == 3
                        else (
                            p.valid
                            & ~p.one_price
                            & (p.turn > 5)
                            & (p.amount > 50000)
                            & (p.close > p.open)
                            & (p.low > lag(p.high))
                            & (p.prev == lag(p.close))
                            & lag(p.valid)
                        )
                    )
                    & (p.close > p.open)
                    & (p.prev == lag(p.close))
                    & p.valid
                    & ~p.one_price
                    & (p.turn > 5)
                    & (p.amount > 50000)
                    & (2 * p.close >= p.high + p.low),
                )
        elif key == "gapThreeHighTurnover":
            yield "不要求首日额增加", change(higher_amount=False)
            yield "三日平均换手>5%", change(turnover=None) & (roll(p.turn, 3) > 5)
            yield "三日换手均≤20%", current & every(p.turn <= 20, 3)
            yield "后两日缩量", current & every(p.vol < lag(p.vol), 2)
        elif key == "continuousGap":
            gap = p.low / lag(p.high) - 1
            yield "二次缺口衰减", current & (gap < lag(gap))
            yield "距涨停>2%", current & (p.upper > p.close * 1.02)
            yield "累计涨幅≤15%", current & (p.close <= (lag(p.prev) * 1.15))
        else:
            for v in (2, 4):
                yield f"上影>{v}%", change(shadow=v)
            yield "突破幅度>1%", current & (p.close > lag(p.high) * 1.01)
            yield "反包放量", current & (p.vol > lag(p.vol))
    elif volume:
        if not opt:
            for v in (10, 40, 60):
                yield f"突破{v}日", change(days=v)
            for v in (10, 20):
                yield f"前{v}日均量", change(volume_days=v)
        for v in (1.2, 2):
            yield f"放量≥{v}倍", change(multiple=v)
        yield "放量≤3倍", current & (s.ratio <= 3)
        yield "突破幅度>1%", current & (close > lag(roll(high, 20, "max")) * 1.01)
    elif trend:
        yield "持续满足", change(first=False)
        yield "收阳", current & (p.close > p.open)
        ma = roll(close, 5)
        yield "站上五日线", current & (close > ma)
        yield "距五日线≤3%", current & (np.abs(close / ma - 1) <= 0.03)
        yield "五日线斜率>1%", current & (ma > lag(ma) * 1.01)
        yield "均线间距>2%", current & (ma > roll(close, 10) * 1.02)
        yield "量比≥1.5", current & (s.ratio >= 1.5)
    else:
        for v in (5, 15):
            yield f"回看{v}日", change(days=v)
        for v in (0.6, 1.0):
            yield f"中间量≤{v:.0%}", change(shrink=v)
        if not opt:
            for v in (1, 3):
                yield f"下容差{v}%", change(below=v)
            for v in (2, 4):
                yield f"上容差{v}%", change(upper=v)
            yield "不要求收阳", change(bullish=False)
            yield "不要求上涨", change(rebound=False)
