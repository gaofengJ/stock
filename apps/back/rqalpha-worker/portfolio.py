"""Daily controls around RQAlpha. Internal prices, order costs and cash are in fen."""

from decimal import Decimal, ROUND_HALF_UP


def valid(r):
    return r and r[0] > 0 and r[1] > 0 and r[5] > 0 and r[6] > 0


class Book:
    def __init__(self, data):
        self.data = data
        self.options = data["options"]
        self.days = data["days"]
        self.limit = self.options["positions"]
        self.profit_bp = round(self.options["takeProfit"] * 100)
        self.loss_bp = round(self.options["stopLoss"] * 100)
        self.last = self.options["capital"] * 100
        self.peak = self.last
        self.i = -1
        self.active = {}
        self.marks = {}
        self.trades = []
        self.daily = []
        self.skips = []
        self.missing = set()
        self.payments = []
        self.rates = {
            k: Decimal(str(self.options[k])) / 100
            for k in ("commission", "stamp", "transfer", "slippage")
        }

    def costs(self, price, number, sell):
        n = round(price * 100) * int(number)

        def fee(key):
            return int(
                (n * self.rates[key]).quantize(Decimal("1"), rounding=ROUND_HALF_UP)
            )

        return (
            max(round(self.options["minimum"] * 100), fee("commission")),
            fee("stamp") if sell else 0,
            fee("transfer"),
            fee("slippage"),
        )

    def skip(self, c, side, reason):
        self.skips.append(dict(date=self.date, code=c, side=side, reason=reason))

    def enter(self, cash, submit, price_index):
        available = self.limit - len(self.active)
        for c in self.picks:
            if available <= 0:
                break
            r = self.rows.get(c)
            prev = self.data["prices"][self.days[self.i - 1]][c][1]
            lots = self.last // (100 * self.limit * prev)
            if self.options.get("participation"):
                prior = self.data["prices"][self.days[self.i - 1]][c]
                # amount is in thousands of yuan, scaled by 1000 in the adapter
                lots = min(lots, int(prior[6] * self.options["participation"] // prev))
            if not valid(r):
                self.skip(c, "B", "无成交行情")
                continue
            p = r[price_index]
            if 0 < r[7] <= p:
                self.skip(c, "B", "涨停")
                continue
            minimum = 2 if c.startswith(("688", "689")) else 1

            # Clamp a market order to available buying power, including the minimum commission.
            def payable(count):
                return count * 100 * p + sum(self.costs(p / 100, count * 100, False))

            if lots < minimum:
                self.skip(c, "B", "不足起买数量")
                continue
            if payable(lots) > cash and self.options.get("cashMode") == "reduce":
                low, high = 0, lots
                while low < high:
                    mid = (low + high + 1) // 2
                    if payable(mid) <= cash:
                        low = mid
                    else:
                        high = mid - 1
                lots = low
            if lots < minimum or payable(lots) > cash:
                self.skip(c, "B", "可用资金不足")
                continue
            self.order(c, 100 * lots, "选股信号", submit)
            cash -= payable(lots)
            available -= 1

    def order(self, c, q, reason, submit):
        if q < 0 and self.active[c].get("lockedUntil", "") > self.date.replace("-", ""):
            self.skip(c, "S", "送转股尚未上市，顺延")
            return
        self.pending[c] = (q, reason)
        submit(c, q)

    def reconcile(self):
        for c, (qty, _) in self.pending.items():
            self.skip(c, "B" if qty > 0 else "S", "撮合未成交")
        self.pending.clear()

    def open_day(self, date, positions, cash, submit):
        self.i += 1
        assert date == self.days[self.i]
        self.date = date
        self.rows = self.data["prices"][date]
        self.pending = {}
        self.picks = []
        if not self.i:
            return
        for c, lot in self.active.items():
            r = self.rows.get(c)
            action = self.data["actions"].get(date, {}).get(c)
            if action:
                amount = round(action[0] * 100 * lot["qty"])
                lot["cost"] -= amount
                ratio = Decimal(round(10000 * (1 + action[1]))) / 10000
                lot["qty"] = int(
                    (lot["qty"] * ratio).quantize(Decimal("1"), rounding=ROUND_HALF_UP)
                )
                if self.data.get("lockUntil", {}).get(date, {}).get(c):
                    lot["lockedUntil"] = self.data["lockUntil"][date][c]
                self.payments.append(
                    dict(
                        date=date,
                        code=c,
                        cash=amount / 100,
                        shares=lot["qty"] - lot["original"],
                    )
                )
                lot["original"] = lot["qty"]
                if not valid(r):
                    lot["exReference"] = round(
                        (lot.get("exReference", self.marks[c]) - 100 * action[0])
                        / (1 + action[1])
                    )
            elif valid(r) and r[4] and r[4] != lot.pop("exReference", self.marks[c]):
                # A second replay supplies verified ex-date terms. Never invent a dividend from the price gap.
                self.missing.add((date, c))
            assert positions[c] == lot["qty"]
        self.picks = [c for c in self.data["top"][self.i - 1] if c not in positions]
        if not self.options.get("refill"):
            self.picks = self.picks[: max(0, self.limit - len(positions))]
        if self.options["entry"] == "open":
            self.enter(cash, submit, 0)
        for c in sorted(positions):
            reason = self.active[c]["exit"]
            if not reason:
                continue
            r = self.rows.get(c)
            if not valid(r) or r[0] <= r[8]:
                self.skip(c, "S", "开盘跌停或停牌，顺延")
            else:
                self.order(c, -positions[c], reason, submit)

    def close_day(self, positions, cash, submit):
        self.reconcile()
        if self.options["entry"] == "close":
            if self.options.get("reuse"):
                self.picks = [
                    c
                    for c in self.data["top"][self.i - 1]
                    if c not in positions
                    and not any(
                        t["code"] == c and t["date"] == self.date and t["side"] == "S"
                        for t in self.trades[-self.limit :]
                    )
                ][: max(0, self.limit - len(positions))]
            self.enter(cash, submit, 1)
        for c in sorted(positions):
            lot = self.active[c]
            if self.i - lot["index"] + 1 < self.options["holding"]:
                continue
            r = self.rows.get(c)
            if not valid(r) or r[1] <= r[8]:
                self.skip(c, "S", "收盘跌停或停牌，顺延")
            else:
                self.order(c, -positions[c], "持有到期", submit)

    def fill(self, c, side, q, p, f):
        planned, reason = self.pending.pop(c)
        assert planned == (q if side == "B" else -q)
        pnl = None
        if side == "B":
            assert c not in self.active
            self.active[c] = dict(
                index=self.i, qty=q, original=q, cost=p * q + f, exit=None
            )
            if self.data.get("dynamicExit"):
                # Lock the scale at the signal close, before any execution prices.
                bps = self.data["volatilityBps"][self.days[self.i - 1]][c]
                assert 200 <= bps <= 600
                self.active[c].update(unit=bps * (p * q + f), best=0)
            entry = self.i
        else:
            lot = self.active.pop(c)
            entry = lot["index"]
            assert self.i > entry and q == lot["qty"]
            pnl = (p * q - f - lot["cost"]) / 100
        self.trades.append(
            dict(
                date=self.date,
                signal=self.days[entry - 1],
                code=c,
                side=side,
                quantity=q,
                price=p / 100,
                fee=f / 100,
                pnl=pnl,
                reason=reason,
            )
        )

    def end(self, positions, cash, nav):
        self.reconcile()
        assert set(self.active) == set(positions) and len(positions) <= self.limit
        for c, q in positions.items():
            r = self.rows.get(c)
            if valid(r):
                self.marks[c] = r[1]
                lot = self.active[c]
                # Match exact percentage boundaries in integers, then exit from tomorrow's open.
                cost = lot["cost"]
                change = (r[1] * q - cost) * 10000
                if not lot["exit"]:
                    if self.data.get("dynamicExit"):
                        stop, arm, trail = self.data["dynamicExit"]
                        lot["best"] = max(lot["best"], change)
                        unit = lot["unit"]
                        if lot["best"] >= arm * unit:
                            if change <= 0 or lot["best"] - change >= trail * unit:
                                lot["exit"] = "移动止盈"
                        elif change <= -stop * unit:
                            lot["exit"] = "波动止损"
                    elif self.profit_bp and change >= self.profit_bp * cost:
                        lot["exit"] = "止盈"
                    elif self.loss_bp and cost > 0 and change <= -self.loss_bp * cost:
                        lot["exit"] = "止损"
        self.last = round(nav * 100)
        self.peak = max(self.peak, self.last)
        calc = round(100 * cash) + sum(
            self.marks[c] * qty for c, qty in positions.items()
        )
        assert abs(calc - self.last) <= 1
        self.daily.append(
            dict(
                date=self.date,
                cash=round(cash, 2),
                assets=self.last / 100,
                drawdown=100 * (self.last / self.peak - 1),
                positions=positions,
            )
        )

    def finish(self):
        assert len(self.daily) == len(self.days)
        if self.missing:
            return dict(missing=sorted(self.missing))
        closed = [t["pnl"] for t in self.trades if t["pnl"] is not None]
        return dict(
            engine="RQAlpha 6.5.1",
            daily=self.daily,
            openPositions={
                code: dict(
                    marketValue=self.marks[code] * lot["qty"] / 100,
                    pnl=(self.marks[code] * lot["qty"] - lot["cost"]) / 100,
                )
                for code, lot in self.active.items()
            },
            trades=self.trades,
            skips=self.skips,
            actions=self.payments,
            summary=dict(
                assets=self.last / 100,
                totalReturn=100 * (self.last / (self.options["capital"] * 100) - 1),
                drawdown=min(r["drawdown"] for r in self.daily),
                closed=len(closed),
                winRate=(
                    sum(x > 0 for x in closed) * 100 / len(closed) if closed else None
                ),
                fees=round(sum(t["fee"] for t in self.trades), 2),
            ),
        )
