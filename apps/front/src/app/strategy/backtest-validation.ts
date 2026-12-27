import dayjs from 'dayjs';
import type { BacktestResult } from './BacktestReport';

export type Check = 'forward' | 'cost';
export type Costs = { commission: number; slippage: number };

export function validationParams(base: BacktestResult, check: Check, end: string, costs: Costs) {
  const { options, daily } = base;
  if (check === 'cost') return { ...options, ...costs };
  const params: Record<string, unknown> = { ...options };
  delete params.days;
  params.startDate = dayjs(daily[daily.length - 1].date).add(1, 'day').format('YYYY-MM-DD');
  params.date = end;
  return params;
}

// Rolling windows describe a continuous portfolio, including positions carried into each window.
export function rollingStats({ daily, benchmark }: BacktestResult, size: number) {
  const windows = daily.slice(size).map((last, i) => {
    const first = daily[i];
    const gain = (last.assets / first.assets - 1) * 100;
    const index = benchmark && benchmark[i] > 0 && benchmark[i + size] > 0
      ? (benchmark[i + size] / benchmark[i] - 1) * 100 : null;
    return {
      from: first.date, to: last.date, gain, index,
    };
  });
  if (!windows.length) return undefined;
  const paired = windows.filter((w) => w.index != null);
  return {
    count: windows.length,
    positive: 100 * (windows.filter((w) => w.gain > 0).length / windows.length),
    outperform: paired.length === windows.length
      ? 100 * (paired.filter((w) => w.gain > w.index!).length / paired.length) : null,
    worst: windows.reduce((a, b) => (a.gain <= b.gain ? a : b)),
  };
}
