/* eslint-disable no-await-in-loop, no-restricted-syntax -- Stream one day at a time to the isolated worker. */
import { Injectable } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { spawn } from 'node:child_process';
import { join } from 'node:path';
import { text as streamText } from 'node:stream/consumers';
import { pipeline } from 'node:stream/promises';
import { once } from 'node:events';
import { DataSource } from 'typeorm';
import { latestSyncDate } from '../daily-task/sync.utils';
import { EStrategyType } from './strategy.enum';

export const CUTOFF = '2026-12-25';
export const VERSION = 'R1-20261225';
export const RESEARCH_IDS = [
  ...Object.keys(EStrategyType),
  ...['volumeBreakout', 'shadowWrap', 'breakoutPullback'].map(
    (k) => `${k}-optimized`,
  ),
];
type Measure = {
  hits: number;
  mature: number;
  matched: number;
  mean: number | null;
  loss: number;
  excess: number | null;
};
type Outcome = { through: string; metrics: Record<string, [Measure, Measure]> };
export type FrozenDay = {
  date: string;
  version: string;
  width: number;
  sentiment: boolean;
  picks: Record<string, [string[], string[]]>;
  outcome?: Outcome;
  counts?: Record<string, [number, number]>;
  late?: boolean;
};
type WorkerResult = { snapshot?: FrozenDay; outcome?: Outcome };
type Day = { day: string; record: FrozenDay | null };
const average = (values: (number | null)[]) => {
  const xs = values.filter((x): x is number => x != null);
  return xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null;
};

export function overview(rows: FrozenDay[]) {
  const days = rows.filter(
    (row) => row.version === VERSION && row.date > CUTOFF && !row.late,
  );
  const summarize = (sample: FrozenDay[]) =>
    Object.fromEntries(
      RESEARCH_IDS.map((k) => [
        k,
        [0, 1].map((side) => {
          const list = sample.flatMap((row) =>
            row.outcome ? [row.outcome.metrics[k][side]] : [],
          );
          const sum = (field: 'hits' | 'loss' | 'matched' | 'mature') =>
            list.reduce((a, b) => a + b[field], 0);
          const hits = sample.reduce(
            (n, row) =>
              n + (row.counts?.[k][side] ?? row.picks[k][side].length),
            0,
          );
          const complete = sum('mature');
          const alerts = sample
            .filter((row) => {
              const measure = row.outcome?.metrics[k][side];
              return (
                measure &&
                measure.mature >= 5 &&
                (measure.loss / measure.mature >= 0.5 ||
                  (measure.excess ?? 0) <= -3)
              );
            })
            .map((row) => row.date);
          return {
            hits,
            mature: complete,
            matched: sum('matched'),
            pending: hits - sum('hits'),
            missing: sum('hits') - complete,
            days: list.filter((x) => x.excess != null).length,
            mean: average(list.map((x) => x.mean)),
            excess: average(list.map((x) => x.excess)),
            failure: complete ? (100 * sum('loss')) / complete : null,
            alerts: alerts.slice(-5),
          };
        }),
      ]),
    );
  const ranges = [20, 60, 120, 250, 0];
  const months = days.filter(
    (day, i) => day.date.slice(0, 7) !== days[i + 1]?.date.slice(0, 7),
  );
  return {
    version: VERSION,
    sessions: days.length,
    through: days.at(-1)?.date ?? null,
    late: rows.filter((r) => r.late).length,
    measured: days.filter((r) => r.outcome).length,
    ranges: Object.fromEntries(
      ranges.map((n) => [n, summarize(days.slice(-n))]),
    ),
    months: months.slice(-12).map((end) => ({
      end: end.date,
      width: end.width,
      signalDays: days.filter(
        (d) => d.date.slice(0, 7) === end.date.slice(0, 7),
      ).length,
      results: summarize(
        days.filter((d) => d.date.slice(0, 7) === end.date.slice(0, 7)),
      ),
    })),
  };
}

@Injectable()
export class ResearchService {
  constructor(private db: DataSource) {}

  private working = false;

  private async days(full = true): Promise<Day[]> {
    return this.db.query(
      `SELECT DATE_FORMAT(s.trade_date,'%Y-%m-%d') day,${
        full
          ? "JSON_EXTRACT(s.signals,'$.research')"
          : "JSON_REMOVE(JSON_EXTRACT(s.signals,'$.research'),'$.picks')"
      } record
    FROM t_processed_stock_insight s JOIN t_sync_run r ON r.trade_date=s.trade_date AND r.task='stock-insight' AND r.status='success'
    WHERE s.trade_date>? AND s.trade_date<=? AND NOT EXISTS (SELECT 1 FROM t_sync_day_policy p WHERE p.trade_date=s.trade_date) ORDER BY s.trade_date`,
      [CUTOFF, latestSyncDate()],
    );
  }

  async report() {
    return overview(
      (await this.days(false)).flatMap((d) => (d.record ? [d.record] : [])),
    );
  }

  private async *input(days: string[], freeze: boolean, record?: FrozenDay) {
    const identity = await this.db.query(
      `SELECT snapshot_key k,data FROM t_source_stock_history WHERE snapshot_key='identity' OR snapshot_key IN (?)`,
      [days.map((day) => `day:${day}`)],
    );
    const aliases = await this.db.query(
      'SELECT old_code a,new_code b FROM t_source_bse_mapping',
    );
    const indexes = await this.db.query(
      `SELECT DATE_FORMAT(trade_date,'%Y-%m-%d') day,JSON_EXTRACT(data,'$.close') price FROM t_source_index_daily WHERE trade_date IN (?) AND ts_code='000001.SH' ORDER BY trade_date`,
      [days],
    );
    if (
      days.length !== indexes.length ||
      indexes.some((row: any) => !(Number(row.price) > 0))
    )
      throw new Error('研究期指数数据不完整');
    yield `${JSON.stringify({ freeze, record })}\n`;
    yield `${JSON.stringify({
      identity: identity.map((a: any) => [a.k, a.data]),
      aliases: aliases.map((a: any) => [a.a, a.b]),
      sessions: indexes.map((r: any) => [r.day, r.price]),
    })}\n`;
    for (const day of days) {
      const rows = await this.db.query(
        `SELECT ts_code c,open o,close v,high h,low l,pre_close p,vol q,amount a,up_limit u,down_limit d,turnover_rate_f t,pct_chg g,total_mv m,circ_mv f FROM t_source_daily WHERE trade_date=? AND vol>0`,
        [day],
      );
      yield `${JSON.stringify([
        day,
        rows.map((r: any) => [
          r.c,
          r.o,
          r.v,
          r.h,
          r.l,
          r.p,
          r.q,
          r.a,
          r.u,
          r.d,
          r.t,
          r.g,
          r.m,
          r.f,
        ]),
      ])}\n`;
    }
  }

  async evaluate(
    days: string[],
    freeze: boolean,
    record?: FrozenDay,
  ): Promise<WorkerResult> {
    const child = spawn(
      process.env.RQALPHA_PYTHON || 'python3',
      ['-B', '-m', 'research.follow'],
      {
        cwd: join(process.cwd(), 'rqalpha-worker'),
        env: {
          PATH: process.env.PATH,
          HOME: process.env.HOME,
          PYTHONUTF8: '1',
          OPENBLAS_NUM_THREADS: '1',
          OMP_NUM_THREADS: '1',
        },
      },
    );
    const [[status], out, err] = await Promise.all([
      once(child, 'close'),
      streamText(child.stdout),
      streamText(child.stderr),
      pipeline(this.input(days, freeze, record), child.stdin),
    ]);
    if (status !== 0) throw new Error(`研究增量计算失败 ${err.slice(-260)}`);
    return JSON.parse(out);
  }

  // Append to the existing signal JSON without changing the source freshness timestamp.
  private async append(
    date: string,
    path: '$.research' | '$.research.outcome',
    value: FrozenDay | Outcome,
  ) {
    await this.db.query(
      `UPDATE t_processed_stock_insight SET signals=JSON_SET(signals,?,CAST(? AS JSON)),updated_at=updated_at
    WHERE trade_date=? AND JSON_EXTRACT(signals,?) IS NULL`,
      [path, JSON.stringify(value), date, path],
    );
  }

  @Cron('0 15 1,21,23 * * *', { timeZone: 'Asia/Shanghai' })
  async collect() {
    if (
      process.env.SCHEDULE_ENABLED === 'false' ||
      process.env.SYNC_SCHEDULE_ENABLED === 'false' ||
      this.working ||
      latestSyncDate() <= CUTOFF
    )
      return;
    this.working = true;
    try {
      const days = await this.days();
      if (!days.length) return;
      const cal = await this.db.query(
        `SELECT DATE_FORMAT(c.cal_date,'%Y-%m-%d') day, r.status FROM t_source_trade_cal c LEFT JOIN t_sync_run r ON r.trade_date=c.cal_date AND r.task='daily'
       WHERE c.is_open=1 AND c.cal_date<=? ORDER BY c.cal_date DESC LIMIT ?`,
        [days.at(-1)!.day, days.length + 146],
      );
      cal.reverse();
      const current = days.at(-1)!.day;
      const records = new Map(days.map((row) => [row.day, row.record]));
      for (const { day } of [...days].reverse()) {
        const i = cal.findIndex((c: any) => c.day === day);
        const start = i - 145;
        const old = records.get(cal[i - 5]?.day);
        const due = old?.version === VERSION && !old.outcome ? old : undefined;
        const freeze = !records.get(day);
        if (freeze || due) {
          const window = cal.slice(start, i + 1);
          if (start < 0 || window.some((d: any) => d.status !== 'success'))
            return;
          const result = await this.evaluate(
            window.map((r: any) => r.day),
            freeze,
            due,
          );
          if (result.snapshot) {
            const counts = Object.fromEntries(
              Object.entries(result.snapshot.picks).map(([id, [a, b]]) => [
                id,
                [a.length, b.length] as [number, number],
              ]),
            );
            await this.append(day, '$.research', {
              ...result.snapshot,
              counts,
              late: day !== current || day !== latestSyncDate(),
            });
          }
          if (result.outcome && due)
            await this.append(due.date, '$.research.outcome', result.outcome);
          return;
        }
      }
    } finally {
      this.working = false;
    }
  }
}
