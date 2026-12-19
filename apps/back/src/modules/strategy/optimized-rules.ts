import { BadRequestException, ConflictException } from '@nestjs/common';
import { DailyEntity } from '../source/daily/daily.entity';
import { matchesShadowWrap } from '../source/daily/strategy-validation';
import {
  breakoutAt,
  normalizeTrendSeries,
  pullbackAt,
  TrendPoint,
} from './trend-rules';

export type DynamicExit = [stop: number, arm: number, trail: number];
export interface OptimizedProfile {
  key: 'volumeBreakout' | 'shadowWrap' | 'breakoutPullback';
  rank: 'lowChange' | 'volumeMultiple';
  holding: number;
  exit?: DynamicExit;
}

export function optimizedProfile(key: string): OptimizedProfile | undefined {
  switch (key) {
    case 'volumeBreakout':
      return { key, rank: 'lowChange', holding: 3, exit: [1.5, 2, 1] };
    case 'shadowWrap':
      return { key, rank: 'lowChange', holding: 5, exit: [0.75, 1, 0.5] };
    case 'breakoutPullback':
      return { key, rank: 'volumeMultiple', holding: 3 };
    default:
      return undefined;
  }
}

export function requireProfile(key: string) {
  const profile = optimizedProfile(key);
  if (!profile) throw new BadRequestException('该策略仅支持原版');
  return profile;
}

export interface MarketDay {
  up: number;
  down: number;
  broken: number;
  height: number;
  premiums: number[];
  above: number;
  total: number;
  index: number;
}
function median(input: number[]) {
  const n = input.length;
  const sorted = [...input].sort((a, b) => a - b);
  return (sorted[Math.floor((n - 1) / 2)] + sorted[Math.floor(n / 2)]) / 2;
}

// The counts used for the 20-session baseline exclude the signal day.
export function marketTiming(profile: OptimizedProfile, history: MarketDay[]) {
  const today = history.at(-1)!;
  if (!today?.total) throw new ConflictException('市场宽度样本不足');
  const width = (100 * today.above) / today.total;
  const breakout = profile.key === 'volumeBreakout';
  const minimum = breakout ? 45 : 55;
  const reasons: string[] = [];
  if (width < minimum) reasons.push(`市场宽度不足${minimum}%`);
  if (!breakout) return { width, passed: !reasons.length, reasons };
  const prior = history.slice(-21, -1);
  const index = history.slice(-10).map((r) => r.index);
  if (
    prior.length !== 20 ||
    index.some((x) => !(x > 0)) ||
    (!today.up && !today.broken)
  )
    throw new ConflictException('上证指数或市场情绪数据不完整');
  const ma10 = index.reduce((a, b) => a + b, 0) / 10;
  const premium = today.premiums.length ? median(today.premiums) : null;
  const positive = premium != null && premium > 1e-9;
  const votes = [
    today.up >= median(prior.map((d) => d.up)),
    today.down <= median(prior.map((d) => d.down)),
    today.broken / (today.broken + today.up) <= 0.35,
    today.height >= 4,
    positive,
  ].filter(Boolean).length;
  if (today.index <= ma10) reasons.push('上证指数未站上10日线');
  if (!positive && votes < 4) reasons.push('市场情绪未通过');
  return {
    width,
    passed: !reasons.length,
    reasons,
    index: today.index,
    ma10,
    premium,
    votes,
  };
}

type Bar = Pick<
  DailyEntity,
  | 'name'
  | 'open'
  | 'high'
  | 'low'
  | 'close'
  | 'preClose'
  | 'vol'
  | 'amount'
  | 'upLimit'
  | 'pctChg'
>;
export interface OptimizedPick {
  code: string;
  name: string;
  score: number;
  volatilityBps: number;
  multiple?: number;
  trendEvidence?: object;
}

// Reproduce round-to-even at half a basis point, as in the offline trials.
export function volatilityBps(points: (TrendPoint | undefined)[]) {
  const last = points.slice(-11);
  if (last.length < 11 || last.some((p) => !p)) return 400;
  let total = 0;
  for (let i = 1; i < 11; i += 1)
    total += (last[i]!.high - last[i]!.low) / last[i - 1]!.close;
  const value = (total / 10) * 10000;
  const floor = Math.floor(value);
  const rounded =
    value - floor === 0.5 && floor % 2 === 0 ? floor : Math.round(value);
  return Math.max(200, Math.min(600, rounded));
}

export function optimizedPick(
  profile: OptimizedProfile,
  code: string,
  today: Bar,
  points: (TrendPoint | undefined)[],
  prior?: Bar,
  reference?: Bar,
): OptimizedPick | undefined {
  const gain = Number(today.pctChg);
  const base = { code, name: today.name, score: gain };
  if (profile.key === 'shadowWrap') {
    if (
      !(gain < 8) ||
      !reference ||
      !prior ||
      !matchesShadowWrap(reference, prior, today)
    )
      return undefined;
    const adjusted = normalizeTrendSeries(points, code, 11);
    return { ...base, volatilityBps: adjusted ? volatilityBps(adjusted) : 400 };
  }
  const pull = profile.key === 'breakoutPullback';
  if (pull && (gain < 5 || Number(today.close) === Number(today.upLimit)))
    return undefined;
  const n = pull ? 31 : 21;
  if (points.length < n || points.slice(-n).some((r) => !r)) return undefined;
  const adjusted = normalizeTrendSeries(points, code, n);
  if (!adjusted) return undefined;
  const end = adjusted.length - 1;
  const evidence = pull ? pullbackAt(adjusted, end) : breakoutAt(adjusted, end);
  if (!evidence) return undefined;
  const average = adjusted.slice(-6, -1).reduce((s, p) => s + p!.vol!, 0) / 5;
  const multiple = Number(today.vol) / average;
  if (!(average > 0 && Number.isFinite(multiple))) return undefined;
  return {
    ...base,
    score: pull ? -multiple : gain,
    multiple,
    volatilityBps: volatilityBps(adjusted),
    trendEvidence: { ...evidence, strategy: profile.key },
  };
}

export function orderPicks(a: OptimizedPick, b: OptimizedPick) {
  return a.score - b.score || a.code.localeCompare(b.code);
}
