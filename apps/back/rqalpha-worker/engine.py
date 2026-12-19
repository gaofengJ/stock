"""RQAlpha event adapter. One job at a time per interpreter."""

import datetime as dt
import pandas as pd
import numpy as np
from rqalpha import run_func
from importlib.metadata import version

assert version("rqalpha") == "6.5.1"
from rqalpha.const import TRADING_CALENDAR_TYPE, INSTRUMENT_TYPE, SIDE
from rqalpha.interface import TransactionCost
from rqalpha.model.instrument import Instrument
from rqalpha.core.events import EVENT
from portfolio import Book, valid


class Costs:
    def calc(self, args):
        a, b, c, d = book.costs(args.price, args.quantity, args.side == SIDE.SELL)
        return TransactionCost(a / 100, b / 100, (c + d) / 100)


def iso(d):
    return d.strftime("%Y-%m-%d")


def oid(c):
    return c[:7] + {"SH": "XSHG", "SZ": "XSHE", "BJ": "BJSE"}[c[7:]]


def code(oid):
    return oid[:7] + {"XSHG": "SH", "XSHE": "SZ", "BJSE": "BJ"}[oid[7:]]


class Feed:
    def __init__(self, data):
        self.divs = {}
        self.splits = {}
        for d, events in data["actions"].items():
            ex = int(d.replace("-", ""))
            for c, (amount, rate, record) in events.items():
                if amount:
                    self.divs.setdefault(c, []).append((record, ex, ex, amount, 1))
                if rate:
                    self.splits.setdefault(c, []).append(
                        (ex * 1000000, round(10000 * (1 + rate)), 10000)
                    )
        self.prices = data["prices"]
        self.days = data["days"]
        self.previous = data["previous"]
        self.ins = {
            oid(c): Instrument(
                dict(
                    order_book_id=oid(c),
                    type="CS",
                    symbol=c,
                    exchange=oid(c)[7:],
                    listed_date=data["previous"],
                    de_listed_date="0000-00-00",
                    board_type=(
                        "KSH"
                        if c.startswith(("688", "689"))
                        else ("BJS" if c.endswith("BJ") else "MainBoard")
                    ),
                    market_tplus=1,
                    round_lot=100,
                    status="Active",
                    special_type="Normal",
                )
            )
            for c in data["codes"]
        }

    def get_trading_calendars(self):
        return {
            TRADING_CALENDAR_TYPE.CN_STOCK: pd.to_datetime([self.previous] + self.days)
        }

    def available_data_range(self, frequency):
        return (
            dt.date.fromisoformat(self.days[0]),
            dt.date.fromisoformat(self.days[-1]),
        )

    def get_instruments(self, id_or_syms=None, types=None):
        return (
            self.ins[x]
            for x in (self.ins if id_or_syms is None else id_or_syms)
            if x in self.ins and (not types or self.ins[x].type in types)
        )

    def get_bar(self, instrument, dt, frequency):
        date = iso(dt)
        c = instrument.symbol
        r = self.prices.get(date, {}).get(c)
        if not valid(r):
            prev = next(
                (
                    self.prices[d][c][1]
                    for d in reversed(self.days)
                    if d < date and valid(self.prices[d].get(c))
                ),
                None,
            )
            if prev is None:
                return None
            r = [prev] * 5 + [0, 0, 0, 0]
        return dict(
            datetime=int(date.replace("-", "")) * 1000000,
            open=r[0] / 100,
            close=r[1] / 100,
            high=r[2] / 100,
            low=r[3] / 100,
            prev_close=r[4] / 100,
            volume=r[5],
            total_turnover=r[6],
            limit_up=r[7] / 100 if r[7] else float("inf"),
            limit_down=r[8] / 100,
        )

    def get_open_auction_bar(self, instrument, dt):
        r = self.get_bar(instrument, dt, "1d")
        if not r:
            return None
        r["last"] = r["open"]
        for k in ["close", "high", "low"]:
            del r[k]
        r["volume"] = r["total_turnover"] = float("nan")
        return r

    def get_open_auction_volume(self, *a):
        return float("nan")

    def is_suspended(self, order_book_id, dates):
        return [
            not valid(self.prices.get(iso(d), {}).get(code(order_book_id)))
            for d in dates
        ]

    def is_st_stock(self, o, dates):
        return [False] * len(dates)

    def get_dividend(self, ins):
        if ins.symbol in self.divs:
            return np.array(
                self.divs[ins.symbol],
                dtype=[
                    ("book_closure_date", "i8"),
                    ("ex_dividend_date", "i8"),
                    ("payable_date", "i8"),
                    ("dividend_cash_before_tax", "f8"),
                    ("round_lot", "i4"),
                ],
            )

    def get_split(self, ins):
        if ins.symbol in self.splits:
            return np.array(
                self.splits[ins.symbol],
                dtype=[
                    ("ex_date", "i8"),
                    ("split_coefficient_to", "i8"),
                    ("split_coefficient_from", "i8"),
                ],
            )

    def get_share_transformation(self, *a, **kw):
        return None

    get_yield_curve = get_share_transformation


class Mod:
    def start_up(self, env, mod_config):
        env.set_data_source(Feed(book.data))
        env.set_transaction_cost_decider(INSTRUMENT_TYPE.CS, Costs())

        def fill(event):
            t = event.trade
            book.fill(
                code(t.order_book_id),
                "B" if t.side == SIDE.BUY else "S",
                int(t.last_quantity),
                round(t.last_price * 100),
                round(t.transaction_cost * 100),
            )

        env.event_bus.add_listener(EVENT.TRADE, fill)

    def tear_down(self, *args):
        pass


def load_mod():
    return Mod()


def pos(portfolio):
    return {
        code(p.order_book_id): int(p.quantity)
        for p in portfolio.get_positions()
        if p.quantity
    }


def submit(c, q):
    from rqalpha.api import order_shares

    order_shares(oid(c), q)


def init(context):
    pass


def auction(context, bar_dict):
    p = context.portfolio
    book.open_day(iso(context.now), pos(p), round(100 * p.cash), submit)


def close(context, bar_dict):
    p = context.portfolio
    book.close_day(pos(p), round(100 * p.cash), submit)


def end(context):
    p = context.portfolio
    book.end(pos(p), p.cash, p.total_value)


def run(data):
    global book
    book = Book(data)
    try:
        config = dict(
            base=dict(
                start_date=book.days[0],
                end_date=book.days[-1],
                frequency="1d",
                accounts=dict(stock=book.options["capital"]),
                run_type="b",
                auto_update_bundle=False,
                capital_gain_tax_rate=0,
            ),
            extra=dict(log_level="error"),
            mod=dict(
                website=dict(enabled=True, lib="engine", priority=999),
                sys_progress=dict(enabled=False),
                sys_analyser=dict(enabled=False),
                sys_scheduler=dict(enabled=False),
                sys_simulation=dict(
                    price_limit=True,
                    volume_limit=False,
                    inactive_limit=False,
                    slippage=0,
                    matching_type="current_bar",
                ),
                sys_transaction_cost=dict(enabled=False),
            ),
        )
        run_func(
            init=init,
            open_auction=auction,
            handle_bar=close,
            after_trading=end,
            config=config,
        )
        return book.finish()
    finally:
        book = None
