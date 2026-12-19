import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { ConfigService } from '@nestjs/config';
import { DataSource } from 'typeorm';
import { shanghaiDate } from '@/modules/daily-task/sync.utils';
import { collectionSlot } from './intraday-counts.utils';
import { Feed, readHeat } from './pulse-source';
import { AsyncTtlCache } from '../async-ttl-cache';

export type Positions = Record<string, string[]>;
type Sample = { date: string; slot: number; lists: Positions };

export function positions(feeds: Feed[]): Positions {
  return Object.fromEntries(
    feeds
      .filter((f) => f.key !== 'concept')
      .map((f) => [f.key, f.rows.map((r) => r.code)]),
  );
}
export function minute(now: Date) {
  const d = new Date(now.getTime() + 28800000);
  return d.getUTCHours() * 60 + d.getUTCMinutes();
}
const decode = (v: any) => (typeof v === 'string' ? JSON.parse(v) : v);
const iso = (v: string) => `DATE_FORMAT(${v},'%Y-%m-%d')`;

@Injectable()
export class PulseHistory {
  private log = new Logger(PulseHistory.name);

  private cache = new AsyncTtlCache(60000, 4);

  constructor(
    private db: DataSource,
    private config: ConfigService,
  ) {}

  @Cron('0 */5 9-15,22 * * 1-5', { timeZone: 'Asia/Shanghai' })
  async tick() {
    const enabled =
      this.config.get('MARKET_HEAT_ENABLED') ??
      process.env.NODE_ENV === 'production';
    if (
      String(enabled) !== 'true' ||
      String(this.config.get('SCHEDULE_ENABLED')) === 'false' ||
      String(this.config.get('SYNC_SCHEDULE_ENABLED')) === 'false'
    )
      return;
    try {
      await this.collect(new Date());
    } catch {
      this.log.warn('热股快照未写入，本期保留缺口');
    }
  }

  async collect(now: Date) {
    const date = shanghaiDate(now);
    const slot = minute(now);
    if (!collectionSlot(now) && ![555, 560, 565, 905, 1360].includes(slot))
      return;
    const [day] = await this.db.query(
      'SELECT 1 FROM t_source_trade_cal WHERE cal_date=? AND is_open=1 AND NOT EXISTS(SELECT 1 FROM t_sync_day_policy WHERE trade_date=?)',
      [date, date],
    );
    if (!day) return;
    const { feeds } = await readHeat();
    const lists = positions(feeds);
    if (!Object.keys(lists).length || Date.now() - now.getTime() >= 300000)
      throw Error('缺少本期数据');
    await this.db.query(
      'INSERT IGNORE INTO t_market_heat(trade_date,slot,lists) SELECT ?,?,? FROM DUAL WHERE NOT EXISTS(SELECT 1 FROM t_sync_day_policy WHERE trade_date=?)',
      [date, slot, JSON.stringify(lists), date],
    );
    if (slot >= 900)
      await this.db.query(
        'DELETE FROM t_market_heat WHERE trade_date<DATE_SUB(?,INTERVAL 120 DAY)',
        [date],
      );
  }

  async movements(date: string, slot: number) {
    const targets = [5, 30, 60].map((m) => slot - m);
    const rows: Sample[] = await this.db.query(
      'SELECT slot,lists FROM t_market_heat WHERE trade_date=? AND slot IN (?,?,?) AND NOT EXISTS(SELECT 1 FROM t_sync_day_policy WHERE trade_date=?)',
      [date, ...targets, date],
    );
    return Object.fromEntries(
      rows.map((r) => [slot - r.slot, decode(r.lists)]),
    );
  }

  review() {
    return this.cache.getOrCreate(shanghaiDate(), async () => {
      // Preserve missing sessions. Never substitute the next available quote for the next trading day.
      const days: { date: string; ready: number }[] = await this.db.query(
        `SELECT ${iso(
          'c.cal_date',
        )} date, EXISTS(SELECT 1 FROM t_sync_run r WHERE r.trade_date=c.cal_date AND r.task='daily' AND r.status='success') AND NOT EXISTS (SELECT 1 FROM t_sync_day_policy WHERE trade_date=c.cal_date) ready FROM t_source_trade_cal c WHERE c.is_open=1 AND c.cal_date<=? ORDER BY c.cal_date DESC LIMIT 21`,
        [shanghaiDate()],
      );
      days.reverse();
      if (!days.length) return [];
      const start = days[0].date;
      const end = days[days.length - 1].date;
      const [multi, official]: [Sample[], { date: string; data: any }[]] =
        await Promise.all([
          this.db.query(
            `SELECT ${iso(
              'h.trade_date',
            )} date,slot,lists FROM t_market_heat h WHERE h.trade_date BETWEEN ? AND ? AND slot>=900 AND NOT EXISTS(SELECT 1 FROM t_sync_day_policy WHERE trade_date=h.trade_date) ORDER BY slot`,
            [start, end],
          ),
          this.db.query(
            `SELECT ${iso(
              'h.trade_date',
            )} date,h.data FROM t_source_ths_hot h INNER JOIN t_sync_run r ON r.trade_date=h.trade_date AND r.task='ths-hot' AND r.status='success' WHERE h.trade_date BETWEEN ? AND ? AND NOT EXISTS(SELECT 1 FROM t_sync_day_policy WHERE trade_date=h.trade_date)`,
            [start, end],
          ),
        ]);
      const codeSet = new Set<string>();
      const meta = days.map(({ date, ready }, i) => {
        const last = multi.filter((r) => r.date === date).pop();
        const lists: Positions = last ? decode(last.lists) : {};
        const source = official.find((r) => r.date === date);
        const endRows: { code: string; rank: number }[] = source
          ? decode(source.data)
          : [];
        const eod: Record<string, number> = Object.fromEntries(
          endRows.map((s) => [s.code, s.rank]),
        );
        [...Object.values(lists).flat(), ...Object.keys(eod)].forEach((c) =>
          codeSet.add(c),
        );
        const next = days[i + 1];
        return {
          date,
          ready: Number(ready) === 1,
          slot: last?.slot ?? null,
          lists,
          eod,
          next: Number(next?.ready) === 1 ? next.date : null,
        };
      });
      const codes = Array.from(codeSet);

      const prices: {
        date: string;
        code: string;
        pct: string;
        highOpen: number;
        limitUp: number | null;
      }[] = codes.length
        ? await this.db.query(
            `SELECT ${iso(
              'd.trade_date',
            )} date,d.ts_code code,d.pct_chg pct,d.open>d.pre_close highOpen,IF(d.up_limit>0,d.close=d.up_limit,NULL) limitUp FROM t_source_daily d WHERE d.trade_date BETWEEN ? AND ? AND d.ts_code IN (?) AND d.vol>0 AND d.pre_close>0 AND d.open>0 AND d.close>0`,
            [start, end, codes],
          )
        : [];
      const byDate = new Map(prices.map((r) => [r.date + r.code, r]));
      return meta.map((m) => {
        const selected = new Set([
          ...Object.values(m.lists).flat(),
          ...Object.keys(m.eod),
        ]);
        const next: Record<
          string,
          { high: boolean; pct: number; up: boolean | null }
        > = {};
        selected.forEach((c) => {
          const n = m.next && byDate.get(m.next + c);
          if (n && n.pct != null)
            next[c] = {
              high: Number(n.highOpen) === 1,
              pct: Number(n.pct),
              up: n.limitUp == null ? null : Number(n.limitUp) === 1,
            };
        });
        return { ...m, outcomes: next };
      });
    });
  }

  async trend(code: string) {
    const days = (await this.review()).slice(-20);
    if (!days.length) return [];
    // Also show prices for a new entrant without any previous ranking.
    const prices: { date: string; close: string }[] = await this.db.query(
      `SELECT ${iso('trade_date')} date,close FROM t_source_daily
       WHERE ts_code=? AND trade_date BETWEEN ? AND ? AND vol>0 AND close>0`,
      [code, days[0].date, days[days.length - 1].date],
    );
    return days.map(({ date, ready, lists, eod }) => {
      const price = ready && prices.find((r) => r.date === date);
      const ranks: Record<string, number> = {};
      Object.entries(lists).forEach(([key, list]) => {
        const i = list.indexOf(code);
        if (i >= 0) ranks[key] = i + 1;
      });
      if (eod[code]) ranks.eod = eod[code];
      return { date, close: price ? Number(price.close) : null, ranks };
    });
  }
}
