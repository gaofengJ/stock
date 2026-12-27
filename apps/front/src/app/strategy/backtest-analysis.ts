import type { BacktestResult, ChartStock } from './BacktestReport';

export function chartSequence(rows: ChartStock[]) {
  return Array.from(new Map(rows.map((row) => [`${row.tsCode}/${row.date}`, row])).values());
}

export function tradingStats({ trades, daily }: Pick<BacktestResult, 'trades' | 'daily'>) {
  let profits = 0;
  let losses = 0;
  let streak = 0;
  let maxStreak = 0;
  trades.forEach(({ side, pnl }) => {
    if (side !== 'S' || pnl == null) return;
    if (pnl < 0) {
      losses -= pnl;
      streak += 1;
      maxStreak = Math.max(streak, maxStreak);
    } else {
      profits += pnl;
      streak = 0;
    }
  });
  const days = daily.filter((day) => day.assets > 0);
  const exposure = days.reduce((total, day) => total + (1 - day.cash / day.assets), 0);
  return {
    exposure: days.length ? (100 * exposure) / days.length : null,
    profitFactor: losses ? profits / losses : null,
    maxStreak,
  };
}

const labels: Record<string, Record<string, string>> = {
  strategyType: {
    gapThreeUp: '向上跳空缺口后三连阳',
    gapTwoUp: '向上跳空缺口后二连阳',
    gapThreeHighTurnover: '向上跳空缺口后连续三日高换手率',
    threeDaysHighVol: '连续三日收阳',
    continuousGap: '连续两次向上缺口',
    shadowWrap: '向上跳空上影反包',
    volumeBreakout: '放量突破阶段高点',
    breakoutPullback: '突破后缩量回踩企稳',
    fiveMaUp: '五线顺上',
  },
  variant: { original: '原版', optimized: '优化版' },
  rank: {
    amount: '成交额从高到低', turnover: '自由流通换手率从高到低', change: '涨幅从高到低', lowChange: '涨幅从低到高', volumeMultiple: '量比从高到低',
  },
  entry: { open: '次日开盘', close: '次日收盘' },
  cashMode: { skip: '跳过该笔', reduce: '按可用资金缩量' },
  fiveMaMode: { new: '当日新形成', current: '当日满足' },
};

export function parameterText(key: string, value: unknown) {
  if (value == null) return '—';
  if (typeof value === 'boolean') return value ? '是' : '否';
  return labels[key]?.[String(value)] ?? String(value);
}

export function parameterChanges(a: Record<string, unknown>, b: Record<string, unknown>) {
  return [...new Set([...Object.keys(a), ...Object.keys(b)])].filter((key) => a[key] !== b[key]);
}

// Import execution settings only. Keep the current dates, stock filters and sector.
export function savedSettings<T extends Record<string, number | string>>(options: BacktestResult['options'], strategy: string, optimized: boolean, preset: T): T | undefined {
  if (options.strategyType !== strategy || (options.variant === 'optimized') !== optimized) return undefined;
  const entries = Object.keys(preset).map((key) => [key, options[key]] as const);
  const valid = entries.every(([key, value]) => {
    if (typeof preset[key] === 'number') return Number.isFinite(value);
    if (key === 'rank') return optimized ? value === preset.rank : ['amount', 'turnover', 'change'].includes(String(value));
    return typeof value === 'string' && Object.hasOwn(labels[key], value);
  });
  return valid ? Object.fromEntries(entries) as T : undefined;
}
