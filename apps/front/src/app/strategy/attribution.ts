import type { BacktestResult } from './BacktestReport';

type Aggregate = {
  key: string; name: string; sector: string; closed: number; realized: number;
  floating: number | null; value: number | null; fee: number; net: number | null;
  weight: number | null; contribution: number | null; signal: string;
};

export function attribution(result: BacktestResult, group: 'industry' | 'stock') {
  const {
    trades, openPositions, daily, industries, names, options,
  } = result;
  const last = daily[daily.length - 1];
  const totals = new Map<string, Aggregate>();
  const codes = new Set<string>();
  const starts = new Map<string, number>();
  const dates = new Map(daily.map((day, index) => [day.date, index]));
  const duration: number[] = [];
  trades.forEach((trade) => {
    const { code, date, side } = trade;
    const label = industries?.[code];
    const sector = label?.name || '未分类';
    const key = group === 'stock' ? code : label?.code || 'unknown';
    const row: Aggregate = totals.get(key) || {
      key,
      sector,
      name: group === 'stock' ? names[code] || code : sector,
      closed: 0,
      realized: 0,
      fee: 0,
      floating: 0,
      value: 0,
      net: 0,
      contribution: 0,
      weight: 0,
      signal: trade.signal,
    };
    row.signal = trade.signal;
    row.fee += trade.fee;
    const day = dates.get(date);
    if (side === 'B' && day != null) starts.set(code, day);
    if (side === 'S' && trade.pnl != null) {
      const start = starts.get(code);
      if (day != null && start != null) duration.push(day - start + 1);
      starts.delete(code);
      row.closed += 1;
      row.realized += trade.pnl;
    }
    if (!codes.has(code) && last.positions[code]) {
      const open = openPositions?.[code];
      row.floating = row.floating != null && open ? row.floating + open.pnl : null;
      row.value = row.value != null && open ? row.value + open.marketValue : null;
    }
    codes.add(code);
    totals.set(key, row);
  });
  const rows = [...totals.values()].map((row) => {
    const net = row.floating == null ? null : row.realized + row.floating;
    return {
      ...row,
      net,
      weight: row.value != null && last.assets > 0 ? (row.value / last.assets) * 100 : null,
      contribution: net != null && options.capital > 0 ? (net / options.capital) * 100 : null,
    };
  }).sort((a, b) => (b.net ?? b.realized) - (a.net ?? a.realized));
  const sorted = rows.slice().sort((a, b) => (b.weight || 0) - (a.weight || 0));
  const top = sorted[0];
  return {
    rows,
    top: top?.weight && top.weight > 0 && openPositions ? top : undefined,
    averageDays: duration.length ? duration.reduce((a, b) => a + b, 0) / duration.length : null,
  };
}

export function drawdownPeriod(daily: BacktestResult['daily']) {
  let current = 0;
  let longest = 0;
  daily.forEach((day) => {
    current = day.drawdown < 0 ? current + 1 : 0;
    longest = Math.max(current, longest);
  });
  return { current, longest };
}
