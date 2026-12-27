/* eslint-disable no-await-in-loop, no-restricted-syntax, no-continue -- Keep the working set bounded while replaying calendar days in order. */
import {
  BadRequestException,
  ConflictException,
  Injectable,
  Optional,
} from '@nestjs/common';
import { DataSource } from 'typeorm';
import { createHash } from 'node:crypto';
import { MARKET_INDEXES } from '../../analysis/market/market.constants';
import { historicalSectorCodes } from '../../analysis/market/sector.utils';
import { SectorService } from '../../analysis/market/sector.service';
import { DailyService } from '../../source/daily/daily.service';
import { StockIdentityService } from '../../source/stock/stock-identity.service';
import { latestSyncDate } from '../../daily-task/sync.utils';
import { InsightService } from '../insight.service';
import { TrendService } from '../trend.service';
import {
  TREND_DEFAULTS,
  TREND_KEYS,
  TrendKey,
  TrendOptions,
} from '../trend-rules';
import { OptimizedStrategyService } from '../optimized.service';
import { requireProfile } from '../optimized-rules';
import { BacktestDto, Replay } from './backtest.dto';

type Progress = (stage: string, percent: number) => void;
interface Quote {
  code: string;
  name: string;
  open: number;
  close: number;
  high: number;
  low: number;
  previous: number;
  volume: number;
  amount: number;
  upperLimit: number;
  lowerLimit: number;
  turnover: number;
  change: number;
}
const fen = (n: number) => Math.round(Number(n) * 100);
const tuple = (r: Quote) => [
  fen(r.open),
  fen(r.close),
  fen(r.high),
  fen(r.low),
  fen(r.previous),
  Math.round(Number(r.volume) * 100),
  Math.round(Number(r.amount) * 1000),
  fen(r.upperLimit),
  fen(r.lowerLimit),
];
const digest = (data: unknown) =>
  createHash('sha256').update(JSON.stringify(data)).digest('hex');

export function rankCandidates(
  codes: string[],
  rows: Map<string, Quote>,
  q: BacktestDto,
) {
  const { rank } = q;
  const selected = [...new Set(codes)].filter((c) => {
    const row = rows.get(c);
    if (!row || !(Number(row.close) > 0 && Number(row.volume) > 0))
      throw new ConflictException(`信号股 ${c} 缺少有效行情，请补齐后重试`);
    return Number(row.amount) >= Math.round(q.minAmount * 100000);
  });
  // Optimized signals arrive ordered by the shared signal-day scorer. Filtering
  // sectors or minimum amounts must keep that order, then apply the position cap.
  if (q.variant === 'optimized') return selected.slice(0, q.positions);
  if (rank === 'lowChange' || rank === 'volumeMultiple')
    throw new BadRequestException('原版不支持该排序');
  const ranking = (code: string) => Number(rows.get(code)![rank] ?? -Infinity);
  return selected
    .sort((a, b) => ranking(b) - ranking(a) || a.localeCompare(b))
    .slice(0, q.positions);
}

@Injectable()
export class BacktestDataService {
  // Only fallback hits are kept in memory. The scheduled stock-insight job publishes standard signals daily.
  private cache = new Map<string, string[]>();

  constructor(
    private db: DataSource,
    private insights: InsightService,
    private trends: TrendService,
    private daily: DailyService,
    private identity: StockIdentityService,
    private sectors: SectorService,
    @Optional() private optimized?: OptimizedStrategyService,
  ) {}

  private async calendar(q: BacktestDto) {
    if (q.startDate && (q.days != null || q.startDate > q.date))
      throw new BadRequestException('请使用有效的日期区间或快捷周期');
    if (q.date > latestSyncDate())
      throw new BadRequestException('截止日期不能晚于最新收盘日');
    const size = q.startDate ? 501 : q.days ?? 250;
    const rows: { day: string }[] = await this.db.query(
      "SELECT DATE_FORMAT(cal_date,'%Y-%m-%d') day FROM t_source_trade_cal WHERE is_open=1 AND cal_date<=? ORDER BY cal_date DESC LIMIT ?",
      [q.date, size + 3],
    );
    const calendar = rows.map((r) => r.day).reverse();
    const days = q.startDate
      ? calendar.filter((d) => d >= q.startDate!)
      : calendar.slice(-size);
    if (days.length > 500)
      throw new BadRequestException('每次最多回测 500 个交易日');
    if (
      days.length < 2 ||
      calendar.length < days.length + 3 ||
      (!q.startDate && days.length !== size)
    )
      throw new BadRequestException(
        '请至少选择 2 个交易日，并确保历史行情充足',
      );
    return { days, calendar };
  }

  private async revision(first: string, last: string) {
    const rows = await this.db.query(
      `SELECT CONCAT('run:',task,trade_date) k,CONCAT(status,updated_at) v FROM t_sync_run WHERE task IN ('daily','strategy-factor') AND trade_date BETWEEN DATE_SUB(?,INTERVAL 10 MONTH) AND ?
      UNION ALL SELECT CONCAT('factor:',trade_date),CONCAT(content_hash,updated_at) FROM t_source_strategy_factor WHERE trade_date BETWEEN DATE_SUB(?,INTERVAL 10 MONTH) AND ?
      UNION ALL SELECT CONCAT('policy:',trade_date),reason FROM t_sync_day_policy WHERE trade_date BETWEEN DATE_SUB(?,INTERVAL 10 MONTH) AND ?
      UNION ALL SELECT CONCAT('alias:',old_code),CONCAT(new_code,updated_at) FROM t_source_bse_mapping
      UNION ALL SELECT 'identity',CAST(updated_at AS CHAR) FROM t_source_stock_history WHERE snapshot_key='identity' ORDER BY k`,
      [first, last, first, last, first, last],
    );
    return digest(rows);
  }

  private async signals(
    days: string[],
    calendar: string[],
    q: BacktestDto,
    version: string,
    progress: Progress,
  ) {
    const key = q.strategyType;
    const threshold = q.minTurnoverRateF ?? 5;
    const trendOptions: TrendOptions = Object.fromEntries(
      Object.entries(TREND_DEFAULTS).map(([name, value]) => [
        name,
        q[name as keyof TrendOptions] ?? value,
      ]),
    );
    if (key === 'volumeBreakout') trendOptions.minTurnoverRateF = threshold;
    const standard =
      threshold === 5 &&
      Object.entries(TREND_DEFAULTS).every(
        ([name, value]) => trendOptions[name as keyof TrendOptions] === value,
      );
    const signals = standard
      ? await this.insights.backtestSignals(days, key)
      : new Map<string, string[]>();
    const signature = JSON.stringify([threshold, trendOptions]);
    const cacheKey = (d: string) => [version, key, signature, d].join('/');
    const gaps = days.filter((d) => {
      const cached = this.cache.get(cacheKey(d));
      if (!signals.has(d) && cached) signals.set(d, cached);
      return !signals.has(d);
    });
    const trend = TREND_KEYS.includes(key as TrendKey);
    // Non-adjacent gaps must never be passed as consecutive trading sessions.
    let done = 0;
    while (done < gaps.length) {
      const start = calendar.indexOf(gaps[done]);
      const dates = [gaps[done]];
      while (
        dates.length < 8 &&
        done + dates.length < gaps.length &&
        calendar[start + dates.length] === gaps[done + dates.length]
      )
        dates.push(gaps[done + dates.length]);
      progress(
        `正在补算策略信号，已完成 ${done} / ${gaps.length} 日`,
        5 + Math.floor((48 * done) / gaps.length),
      );
      if (trend) {
        const batch = await this.trends.history(
          dates,
          [key as TrendKey],
          trendOptions,
          undefined,
          true,
        );
        for (const row of batch.items)
          if (batch.readyByStrategy[key]?.includes(row.date))
            signals.set(
              row.date,
              row.rows.map((r) => r.tsCode),
            );
      } else {
        const window = calendar.slice(start - 3, start + dates.length);
        await this.identity.assertReady(window);
        // Keep the full lookback for possible candidates, including aliases and
        // suspensions. The high-turnover rule must still diagnose missing values.
        const turnover =
          key === 'gapThreeHighTurnover' ? '' : ' AND turnover_rate_f>?';
        const bullish = [
          'gapThreeUp',
          'gapTwoUp',
          'threeDaysHighVol',
          'shadowWrap',
        ].includes(key);
        const eligible: { code: string }[] = await this.db.query(
          `SELECT DISTINCT ts_code code FROM t_source_daily WHERE trade_date IN (?) AND amount>50000 AND vol>0 AND close*2>=high+low${turnover}${
            bullish ? ' AND close>open' : ''
          }`,
          turnover ? [dates, threshold] : [dates],
        );
        const batch = await this.daily.strategyHistory(
          window,
          dates,
          eligible.map((row) => row.code),
          threshold,
        );
        for (const row of batch)
          if (row.complete)
            signals.set(
              row.date,
              [...row.hits]
                .filter(([, keys]) => keys.includes(key))
                .map(([code]) => code),
            );
      }
      for (const day of dates) {
        const hits = signals.get(day);
        if (!hits) throw new ConflictException(`${day} 缺少完整策略信号`);
        if (this.cache.size >= 1000)
          this.cache.delete(this.cache.keys().next().value!);
        this.cache.set(cacheKey(day), hits);
      }
      done += dates.length;
    }
    return signals;
  }

  // Report-only attribution by end-date industry. Never feed these labels back
  // into ranking or use the display service's earliest later snapshot.
  async industryLabels(end: string, codes: Set<string>) {
    const [snapshots, catalog, aliases] = await Promise.all([
      this.sectors.snapshots(end, undefined, false, 'I'),
      this.db.query<{ code: string; name: string }[]>(
        "SELECT ts_code code,name FROM t_source_ths_sector WHERE type='I' AND ts_code LIKE '881%'",
      ),
      this.db.query<{ oldCode: string; newCode: string }[]>(
        'SELECT old_code oldCode,new_code newCode FROM t_source_bse_mapping',
      ),
    ]);
    const names = new Map(catalog.map((row) => [row.code, row.name]));
    const canonical = new Map(aliases.map((row) => [row.oldCode, row.newCode]));
    const labels: Record<
      string,
      { code: string; name: string; asOf: string } | null
    > = {};
    for (const snapshot of snapshots) {
      const name = names.get(snapshot.tsCode);
      if (!name || snapshot.asOf > end) continue;
      for (const member of snapshot.members) {
        const code = canonical.get(member.code) || member.code;
        if (!codes.has(code)) continue;
        if (labels[code] === undefined)
          labels[code] = { code: snapshot.tsCode, name, asOf: snapshot.asOf };
        else if (labels[code]?.code !== snapshot.tsCode) labels[code] = null;
      }
    }
    return labels;
  }

  async load(q: BacktestDto, progress: Progress) {
    progress('正在核对交易日和行情批次', 2);
    const { days, calendar } = await this.calendar(q);
    const first = days[0];
    const last = days.at(-1)!;
    const previous = calendar[calendar.indexOf(first) - 1];
    const version = await this.revision(first, last);
    await this.identity.assertReady(
      days.length < 3 ? [previous, ...days] : days,
    );
    const profile =
      q.variant === 'optimized' ? requireProfile(q.strategyType) : undefined;
    if (profile && !this.optimized)
      throw new ConflictException('优化版策略模块尚未启用');
    const optimized = profile
      ? await this.optimized!.scan(days, profile.key, progress)
      : undefined;
    const volatilityBps: NonNullable<Replay['volatilityBps']> = {};
    const signals = optimized
      ? new Map<string, string[]>()
      : await this.signals(days, calendar, q, version, progress);
    if (optimized)
      for (const [day, session] of optimized) {
        signals.set(
          day,
          session.picks.map((p) => p.code),
        );
        if (profile?.exit)
          volatilityBps[day] = Object.fromEntries(
            session.picks.map((p) => [p.code, p.volatilityBps]),
          );
      }
    const mapping: { oldCode: string; newCode: string }[] = await this.db.query(
      'SELECT old_code oldCode,new_code newCode FROM t_source_bse_mapping',
    );
    const aliases = new Map(mapping.map((m) => [m.oldCode, m.newCode]));
    const canonical = (code: string) => aliases.get(code) || code;
    const prices: Replay['prices'] = {};
    const top: string[][] = [];
    const names: Record<string, string> = {};
    const needed = new Map<string, number>();
    const breakdown: Record<string, string[]>[] = [];
    let signalCount = 0;
    for (let i = 0; i < days.length; i += 1) {
      const day = days[i];
      progress(
        `正在加载行情，已完成 ${i} / ${days.length} 日`,
        54 + Math.floor((31 * i) / days.length),
      );
      let candidates = signals.get(day)!.map(canonical);
      if (q.sector) {
        const members = await historicalSectorCodes(
          this.sectors,
          day,
          q.sector,
          canonical,
        );
        candidates = candidates.filter((c) => members.has(c));
      }
      candidates = [...new Set(candidates)];
      signalCount += candidates.length;
      const codes = new Set([...needed.keys(), ...candidates]);
      mapping.forEach((m) => {
        if (codes.has(m.newCode)) codes.add(m.oldCode);
      });
      const bars: Quote[] = codes.size
        ? await this.db.query(
            'SELECT ts_code code,name,open,close,high,low,pre_close previous,vol volume,amount,up_limit upperLimit,down_limit lowerLimit,turnover_rate_f turnover,pct_chg AS `change` FROM t_source_daily WHERE trade_date=? AND ts_code IN (?)',
            [day, [...codes]],
          )
        : [];
      const rows = new Map<string, Quote>();
      for (const row of bars) {
        const c = canonical(row.code);
        const prior = rows.get(c);
        if (prior && tuple(prior).join() !== tuple(row).join())
          throw new ConflictException(`${day} ${c} 新旧代码行情冲突`);
        rows.set(c, row);
      }
      const ranked = rankCandidates(candidates, rows, {
        ...q,
        positions: candidates.length,
      });
      const included = new Set(ranked);
      const picks = ranked.slice(0, q.positions);
      const filtered = candidates.filter((c) => !included.has(c));
      breakdown.push({
        成交额不足: filtered,
        排名未入选: ranked.slice(q.positions),
      });
      for (const c of candidates) names[c] = rows.get(c)?.name || c;
      top.push(picks);
      picks.forEach((c) => needed.set(c, i + q.holding));
      prices[day] = {};
      // Fetch only potential positions. Carry blocked exits until a tradable closing auction.
      for (const [c, expiry] of needed) {
        const row = rows.get(c);
        if (!row) {
          // A ranked signal still needs a quote on its possible entry day.
          // Later gaps matter only if the simulation actually held the stock.
          if (top[i - 1]?.includes(c))
            throw new ConflictException(`${day} 缺少 ${c} 日线，无法可靠估值`);
          needed.delete(c);
          continue;
        }
        const r = tuple(row);
        const suspended = [
          row.open,
          row.close,
          row.high,
          row.low,
          row.volume,
        ].every((value) => value != null && Number(value) === 0);
        if (
          r.some((x) => !Number.isFinite(x)) ||
          (!suspended && !r.slice(0, 7).every((value) => value > 0))
        )
          throw new ConflictException(`${day} ${c} 行情不完整`);
        prices[day][c] = r;
        names[c] = row.name || c;
        if (i >= expiry && r[5] > 0 && r[1] > r[8]) needed.delete(c);
      }
    }
    const index: { code: string; day: string; price: number }[] =
      await this.db.query(
        "SELECT ts_code code,DATE_FORMAT(trade_date,'%Y-%m-%d') day,JSON_EXTRACT(data,'$.close') price FROM t_source_index_daily WHERE ts_code IN (?) AND trade_date IN (?)",
        [MARKET_INDEXES.map((r) => r.code), days],
      );
    const values = new Map(
      index.map((r) => [`${r.code}/${r.day}`, Number(r.price)]),
    );
    const benchmarks = MARKET_INDEXES.map(({ code, name }) => ({
      code,
      name: code === '000001.SH' ? '上证综指' : name,
      prices: days.map((day) => values.get(`${code}/${day}`)!),
    })).filter((series) => series.prices.every((price) => price > 0));
    const benchmark =
      benchmarks.find((series) => series.code === '000001.SH')?.prices ?? null;
    if (version !== (await this.revision(first, last)))
      throw new ConflictException('回测期间行情批次发生变化，请重新运行');
    const input: Replay = {
      days,
      previous,
      options: q,
      top,
      prices,
      codes: Object.keys(names),
      actions: {},
      ...(profile?.exit ? { dynamicExit: profile.exit, volatilityBps } : {}),
    };
    return {
      input,
      names,
      benchmark,
      benchmarks,
      signalCount,
      breakdown,
      dataVersion: version,
    };
  }
}
