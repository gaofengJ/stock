/* eslint-disable no-await-in-loop, no-restricted-syntax, no-continue -- Keep only a rolling market window and decode a few snapshots per query. */
import {
  BadRequestException,
  ConflictException,
  Injectable,
  Optional,
} from '@nestjs/common';
import { DataSource, In } from 'typeorm';
import { createHash } from 'node:crypto';
import { SectorService } from '../analysis/market/sector.service';
import { historicalSectorCodes } from '../analysis/market/sector.utils';
import { AsyncTtlCache } from '../analysis/async-ttl-cache';
import { DailyEntity } from '../source/daily/daily.entity';
import { StockIdentityService } from '../source/stock/stock-identity.service';
import {
  hasValidStrategySequence,
  meetsCommonStrategyConditions,
} from '../source/daily/strategy-validation';
import { SnapshotVersion, StrategySnapshotReader } from './snapshot-reader';
import { TrendFactor } from './trend.entity';
import { normalizeTrendSeries, TrendPoint } from './trend-rules';
import {
  MarketDay,
  marketTiming,
  optimizedPick,
  OptimizedPick,
  OptimizedProfile,
  orderPicks,
  requireProfile,
} from './optimized-rules';

type Identity = Awaited<ReturnType<StockIdentityService['load']>>;
type Session = SnapshotVersion & { day: string; benchmark: number | null };
type Bar = Pick<
  DailyEntity,
  | 'tradeDate'
  | 'tsCode'
  | 'name'
  | 'open'
  | 'close'
  | 'high'
  | 'low'
  | 'vol'
  | 'amount'
  | 'preClose'
  | 'upLimit'
  | 'downLimit'
  | 'pctChg'
>;
type MarketPoint = TrendPoint & {
  snapshotClose: number;
  rawClose: number;
  continuous: boolean;
};
type DailyFrame = {
  points: Map<string, MarketPoint>;
  bars: Map<string, Bar>;
  streaks: Map<string, number>;
  market: MarketDay;
};
export type OptimizedSession = {
  timing: ReturnType<typeof marketTiming>;
  picks: OptimizedPick[];
};
const lookup = (frame: DailyFrame, code: string) => frame.points.get(code);

function marketFrame(
  day: string,
  index: number,
  bars: Bar[],
  factors: TrendFactor[],
  identity: Identity,
  previous: DailyFrame[],
) {
  const raw = new Map<string, Bar>();
  const points = new Map<string, MarketPoint>();
  const streaks = new Map<string, number>();
  const market: MarketDay = {
    index,
    above: 0,
    total: 0,
    up: 0,
    down: 0,
    broken: 0,
    height: 0,
    premiums: [],
  };
  const adjusted = new Map(
    factors.map((row) => [identity.canonical(row[0]), row]),
  );
  const prior = previous.at(-1);
  const recent = previous.slice(-9);
  for (const bar of bars) {
    const code = identity.canonical(bar.tsCode);
    if (
      !identity.listed(code, day) ||
      !(+bar.vol > 0 && +bar.amount > 0 && +bar.open > 0 && +bar.close > 0)
    )
      continue;
    const duplicate = raw.get(code);
    if (duplicate) {
      if (
        duplicate.close !== bar.close ||
        duplicate.vol !== bar.vol ||
        duplicate.open !== bar.open ||
        duplicate.high !== bar.high ||
        duplicate.low !== bar.low
      )
        throw new ConflictException(`${day} ${code} 新旧代码行情冲突`);
      continue;
    }
    const name = identity.name(code, day);
    if (!name) throw new ConflictException(`${day} ${code} 缺少历史名称`);
    bar.name = name;
    raw.set(code, bar);
    const tuple = adjusted.get(code);
    if (!tuple)
      throw new ConflictException(
        `${day} ${code} 缺少复权行情，请补同步后重试`,
      );
    const [, open, close, high, low, basis, conversion] = tuple;
    const valid = hasValidStrategySequence([bar]);
    if (open && close && high && low) {
      // Providers round HFQ OHLC independently and can change precision
      // between batches. At a continuous raw close, one multiplier preserves
      // equal highs. Re-anchor at corporate actions, gaps and basis changes.
      const priorPoint = prior?.points.get(code);
      const priorBar = prior?.bars.get(code);
      const sameBasis =
        priorPoint &&
        priorBar &&
        +priorBar.close === +bar.preClose &&
        (priorPoint.basis || code) === (basis || code);
      const factor = sameBasis
        ? priorPoint.close / +priorBar.close
        : close / +bar.close;
      const point: MarketPoint = {
        date: day,
        snapshotClose: close,
        rawClose: +bar.close,
        continuous: !!sameBasis,
        open: +bar.open * factor,
        close: +bar.close * factor,
        high: +bar.high * factor,
        low: +bar.low * factor,
        basis,
        conversion,
        vol: +bar.vol,
        eligible: valid && meetsCommonStrategyConditions([bar]),
      };
      points.set(code, point);
      if (valid && recent.length === 9) {
        const window = [...recent.map((r) => lookup(r, code)), point];
        if (window.every((p): p is MarketPoint => !!p)) {
          // Anchor each uninterrupted stretch at its last published close.
          // This keeps equal prices equal despite rounding and makes the
          // ten-day comparison independent of the strategy's warm-up.
          let multiplier = 1;
          const prices = new Array<number>(10);
          for (let i = 9; i >= 0; i -= 1) {
            const p = window[i];
            if (i === 9 || !window[i + 1].continuous)
              multiplier = p.snapshotClose / p.rawClose;
            prices[i] = p.rawClose * multiplier;
          }
          const closes = window.some((p) => p.basis && p.basis !== code)
            ? normalizeTrendSeries(
                window.map((p, i) => ({ ...p, close: prices[i] })),
                code,
                10,
              )?.map((p) => p!.close)
            : prices;
          if (closes) {
            market.total += 1;
            const average = closes.reduce((sum, price) => sum + price, 0) / 10;
            if (closes[9] > average * (1 + 1e-10)) market.above += 1;
          }
        }
      }
    }
    if (!valid) continue;
    if (!(+bar.upLimit > 0 && +bar.downLimit > 0))
      throw new ConflictException(`${day} ${code} 缺少涨跌停价格`);
    const streak = prior?.streaks.get(code) ?? 0;
    if (streak) market.premiums.push(100 * (+bar.close / +bar.preClose - 1));
    if (+bar.close === +bar.upLimit) {
      market.up += 1;
      market.height = Math.max(market.height, streak + 1);
      streaks.set(code, streak + 1);
    } else if (+bar.high === +bar.upLimit) market.broken += 1;
    if (+bar.close === +bar.downLimit) market.down += 1;
  }
  return { points, bars: raw, streaks, market };
}

function selectDay(
  history: DailyFrame[],
  profile: OptimizedProfile,
  identity: Identity,
  first: string,
): OptimizedSession {
  const timing = marketTiming(
    profile,
    history.map((h) => h.market),
  );
  const picks: OptimizedPick[] = [];
  if (!timing.passed) return { timing, picks };
  const today = history.at(-1)!;
  for (const [code, bar] of today.bars) {
    if (
      profile.key !== 'shadowWrap' &&
      (!today.points.get(code)?.eligible || !identity.listed(code, first))
    )
      continue;
    if (
      profile.key === 'shadowWrap' &&
      !(+bar.close > +bar.open && +bar.amount > 50000 && +bar.pctChg < 8)
    )
      continue;
    if (
      profile.key === 'breakoutPullback' &&
      !(+bar.pctChg >= 5 && +bar.close !== +bar.upLimit)
    )
      continue;
    const pick = optimizedPick(
      profile,
      code,
      bar,
      history.map((r) => lookup(r, code)),
      history.at(-2)?.bars.get(code),
      history.at(-3)?.bars.get(code),
    );
    if (pick) picks.push(pick);
  }
  return { timing, picks: picks.sort(orderPicks) };
}

@Injectable()
export class OptimizedStrategyService {
  private reader: StrategySnapshotReader;

  private cache = new AsyncTtlCache(5 * 60000, 12);

  constructor(
    private db: DataSource,
    private identity: StockIdentityService,
    @Optional() private sectors?: SectorService,
  ) {
    this.reader = new StrategySnapshotReader(db);
  }

  async scan(
    days: string[],
    key: string,
    progress?: (text: string, percent: number) => void,
  ) {
    const profile = requireProfile(key);
    // The index and width include today. Premium and breakout baselines use prior bars only.
    const lookback = {
      breakoutPullback: 30,
      volumeBreakout: 20,
      shadowWrap: 10,
    }[profile.key];
    const sessions: Session[] = await this.db.query(
      `SELECT DATE_FORMAT(c.cal_date,'%Y-%m-%d') day, f.id,f.updated_at updatedAt,
       f.content_hash contentHash, d.updated_at dailyAt, JSON_EXTRACT(i.data,'$.close') benchmark
       FROM t_source_trade_cal c
       LEFT JOIN t_sync_run d ON d.trade_date=c.cal_date AND d.task='daily' AND d.status='success'
       LEFT JOIN t_sync_run r ON r.trade_date=c.cal_date AND r.task='strategy-factor' AND r.status='success'
       LEFT JOIN t_source_strategy_factor f ON f.trade_date=r.trade_date
       LEFT JOIN t_source_index_daily i ON i.trade_date=c.cal_date AND i.ts_code='000001.SH'
       WHERE c.is_open=1 AND c.cal_date<=? ORDER BY c.cal_date DESC LIMIT ?`,
      [days.at(-1), days.length + lookback],
    );
    sessions.reverse();
    if (
      sessions.length !== days.length + lookback ||
      days.some((day, i) => sessions[lookback + i]?.day !== day)
    )
      throw new BadRequestException('请选交易日，并确保有足够的预热行情');
    const dates = sessions.map((s) => s.day);
    await this.identity.assertReady(dates);
    const gap = sessions.find((s) => !s.id);
    if (gap) throw new ConflictException(`${gap.day} 缺少已发布的复权行情`);
    const versions = await this.db.query(
      `SELECT snapshot_key k,updated_at v FROM t_source_stock_history WHERE snapshot_key='identity' OR snapshot_key IN (?)
       UNION ALL SELECT old_code,updated_at FROM t_source_bse_mapping ORDER BY k`,
      [dates.map((day) => `day:${day}`)],
    );
    const cacheKey = createHash('sha256')
      .update(JSON.stringify([key, sessions, versions]))
      .digest('hex');
    return this.cache.getOrCreate(cacheKey, async () => {
      const identity = await this.identity.load([]);
      const history: DailyFrame[] = [];
      const results = new Map<string, OptimizedSession>();
      for (let offset = 0; offset < sessions.length; offset += 4) {
        const batch = sessions.slice(offset, offset + 4);
        const batchDates = batch.map((s) => s.day);
        progress?.(
          `正在计算市场择时和优化版信号，已加载 ${offset} / ${sessions.length} 日`,
          5 + Math.floor((48 * offset) / sessions.length),
        );
        const [bars, snapshots] = await Promise.all([
          this.db.query<Bar[]>(
            `SELECT DATE_FORMAT(trade_date,'%Y-%m-%d') tradeDate,ts_code tsCode,open,close,high,low,vol,amount,
             pre_close preClose,up_limit upLimit,down_limit downLimit,pct_chg pctChg
             FROM t_source_daily WHERE trade_date IN (?) AND vol>0`,
            [batchDates],
          ),
          this.reader.read(
            't_source_strategy_factor',
            batch,
            (rows) => rows as TrendFactor[],
          ),
        ]);
        const missing = new Set<string>();
        const grouped = new Map<string, Bar[]>();
        for (const bar of bars) {
          if (
            identity.listed(bar.tsCode, bar.tradeDate) &&
            !identity.name(bar.tsCode, bar.tradeDate)
          )
            missing.add(bar.tsCode);
          if (!grouped.has(bar.tradeDate)) grouped.set(bar.tradeDate, []);
          grouped.get(bar.tradeDate)!.push(bar);
        }
        const names = missing.size
          ? await this.identity.load(batchDates, [...missing])
          : identity;
        for (const s of batch) {
          const rows = grouped.get(s.day);
          const factors = snapshots.get(s.id);
          if (!rows?.length || !factors?.length)
            throw new ConflictException(`${s.day} 缺少行情快照`);
          const frame = marketFrame(
            s.day,
            Number(s.benchmark),
            rows,
            factors,
            names,
            history,
          );
          history.push(frame);
          if (history.length > lookback + 1) history.shift();
          if (history.length === lookback + 1)
            results.set(
              s.day,
              selectDay(history, profile, names, dates[results.size]),
            );
          // Only the shadow pattern needs the preceding two raw bars.
          if (history.length >= 3) history.at(-3)!.bars.clear();
        }
      }
      return results;
    });
  }

  async candidates(day: string, key: string, sector?: string) {
    const { timing, picks: ranked } = (await this.scan([day], key)).get(day)!;
    const identity = await this.identity.load([]);
    const members = sector
      ? await historicalSectorCodes(this.sectors, day, sector, (code) =>
          identity.canonical(code),
        )
      : undefined;
    const picks = members ? ranked.filter((p) => members.has(p.code)) : ranked;
    if (!picks.length) return { timing, rows: [] as DailyEntity[] };
    const list = await this.db.manager.find(DailyEntity, {
      where: {
        tradeDate: day,
        tsCode: In(identity.expand(picks.map((p) => p.code))),
      },
    });
    const index = new Map(
      list.map((row) => [identity.canonical(row.tsCode), row]),
    );
    const rows = picks.map((p) => {
      const bar = index.get(p.code);
      if (!bar) throw new ConflictException('选股期间行情已变动，请重试');
      return Object.assign(new DailyEntity(), bar, {
        name: p.name,
        tsCode: p.code,
        trendEvidence: p.trendEvidence,
        signalVolumeMultiple: p.multiple,
      });
    });
    return { timing, rows };
  }
}
