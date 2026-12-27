import type { EntityManager } from 'typeorm';
import { isValidLimit } from '@/modules/source/limit/limit-quality';
import * as dayjs from 'dayjs';
import { ConflictException } from '@nestjs/common';
import { DailyEntity } from '../source/daily/daily.entity';
import { LimitEntity } from '../source/limit/limit.entity';

export interface SyncBatchResult {
  completed: string[];
  failures: string[];
  remaining: number;
  protectedDates: string[];
  stage?: string;
  retryAt?: Date;
  waitingReason?: string;
}

/** The worker can poll dependencies without spending its failure retry budget. */
export class SyncDependencyNotReadyError extends ConflictException {}

/** A persisted clock may be ahead after a timezone change; wait at most one interval. */
export function sourceThrottleDelay(
  last: Date | undefined,
  interval: number,
  now = Date.now(),
) {
  if (!last) return 0;
  const previous = last.getTime();
  if (!Number.isFinite(previous)) return interval;
  return Math.max(0, Math.min(interval, previous + interval - now));
}

// 不依赖服务器操作系统时区。
export function shanghaiDate(now = new Date()): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(now);
  return ['year', 'month', 'day']
    .map((type) => parts.find((part) => part.type === type)!.value)
    .join('-');
}

export function latestSyncDate(now = new Date()): string {
  const date = shanghaiDate(now);
  const time = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Shanghai',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).format(now);
  return time >= '20:30'
    ? date
    : dayjs(date).subtract(1, 'day').format('YYYY-MM-DD');
}

/** Refresh pre-evening catalogs once when today's market data becomes eligible. */
export function referenceNeedsRefresh(updatedAt?: Date, now = new Date()) {
  if (!updatedAt || !Number.isFinite(updatedAt.getTime())) return true;
  if (shanghaiDate(updatedAt) !== shanghaiDate(now)) return true;
  const cutoff = new Date(`${shanghaiDate(now)}T20:30:00+08:00`);
  return now >= cutoff && updatedAt < cutoff;
}

export function normalizeDate(value: string): string {
  const date = dayjs(value);
  const normalized = date.format('YYYY-MM-DD');
  if (
    !value ||
    !date.isValid() ||
    !/^\d{4}-\d{2}-\d{2}$/.test(value) ||
    normalized !== value
  ) {
    throw new Error(`无效日期: ${value}`);
  }
  return normalized;
}

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function permanentSyncError(error: unknown): boolean {
  return /权限|积分|每天|每日|配额|token.*(无效|错误)|permanent:/i.test(
    errorMessage(error),
  );
}

/** 失败的同一历史范围每日最多自动开启一轮；新交易日和人工重试不受此限制。 */
export function automaticSyncRetryBlocked(
  failure:
    | { error?: string | null; updatedAt: Date; endDate?: string }
    | undefined,
  end: string,
  now = new Date(),
): boolean {
  if (!failure) return false;
  if (permanentSyncError(failure.error || ''))
    return shanghaiDate(failure.updatedAt) === shanghaiDate(now);
  return (
    !!failure.endDate &&
    end <= failure.endDate &&
    now.getTime() - new Date(failure.updatedAt).getTime() < 24 * 60 * 60 * 1000
  );
}

/** 先处理未失败的日期，再按上次失败时间轮换。进程重启后也不会总取同三天。 */
export async function nextSyncDates(
  manager: EntityManager,
  dates: string[],
  tasks: string[],
  count = 3,
) {
  if (dates.length <= count) return dates;
  const deferred = await manager.query<{ day: string }[]>(
    `SELECT DATE_FORMAT(trade_date,'%Y-%m-%d') day FROM t_sync_run
     WHERE task IN (?) AND trade_date IN (?) AND status IN ('failed','pending','running')
     GROUP BY trade_date ORDER BY MAX(updated_at),trade_date`,
    [tasks, dates],
  );
  const delayed = new Set(deferred.map((r) => r.day));
  return [...dates.filter((d) => !delayed.has(d)), ...delayed].slice(0, count);
}

export function eveningSlot(now: Date): string | undefined {
  const time = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Shanghai',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).format(now);
  if (time === '07:30') return '0730';
  if (time < '20:30' || time > '22:00') return undefined;
  return ['20:30', '20:45', '21:00', '21:15', '21:30', '21:45', '22:00']
    .filter((slot) => slot <= time)
    .pop()
    ?.replace(':', '');
}

type Daily = Pick<
  DailyEntity,
  'tsCode' | 'name' | 'high' | 'low' | 'open' | 'close' | 'preClose'
>;
type Limit = Pick<LimitEntity, 'tsCode' | 'name' | 'limit'>;

export function calculateMood(
  date: string,
  current: Daily[],
  limits: Limit[],
  previous: Daily[],
  previousLimits: Limit[],
) {
  const up = new Set(
    limits
      .filter((i) => i.limit === 'U' && isValidLimit(i))
      .map((i) => i.tsCode),
  );
  const previousUp = new Set(
    previousLimits
      .filter((i) => i.limit === 'U' && isValidLimit(i))
      .map((i) => i.tsCode),
  );
  const eligible = (i: Daily) =>
    !/ST|N|C/.test(i.name) && Number(i.high) !== Number(i.low);
  const previousEligible = previous.filter(
    (i) => previousUp.has(i.tsCode) && eligible(i),
  );
  const currentByCode = new Map(current.map((i) => [i.tsCode, i]));
  const a = current.filter((i) => up.has(i.tsCode) && eligible(i)).length;
  const b = previousEligible.length;
  const c = previousEligible.filter((i) => {
    const today = currentByCode.get(i.tsCode);
    return today && Number(today.open) > Number(today.preClose);
  }).length;
  const d = previousEligible.filter((i) => {
    const today = currentByCode.get(i.tsCode);
    return today && Number(today.close) > Number(today.preClose);
  }).length;
  const e = limits.filter(
    (i) => i.limit === 'Z' && !/ST|N|C/.test(i.name),
  ).length;
  // 保留原有百分比取整口径，修复分母为零时写入 NaN/Infinity。
  const percent = (n: number, total: number) =>
    `${total ? Math.floor(n / total / 0.01) : 0}`;
  return {
    tradeDate: date,
    a,
    b,
    c,
    d,
    e,
    sentiA: `${a}`,
    sentiB: percent(c, b),
    sentiC: percent(d, b),
    sentiD: percent(e, a + e),
  };
}
