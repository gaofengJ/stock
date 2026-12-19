export const labels: Record<string, string> = {
  hour: '同花顺 1 小时',
  day: '同花顺 24 小时',
  east: '东财人气',
  snow: '雪球热股',
  tdx: '通达信人气',
  cls: '财联社热股',
  concept: '概念热榜',
  eod: '同花顺日终',
};
export type Weights = Record<string, number>;
export const defaults: Weights = {
  hour: 10, day: 40, east: 40, snow: 10, tdx: 0, cls: 0,
};
export const keys = Object.keys(defaults);
export type Lists = Record<string, string[]>;
export interface Item {
  code: string;
  name: string;
  rank: number;
  pct: number | null;
  heat?: number | null;
  change?: number | null;
  tags?: string[];
  label?: string;
  activity?: string;
}
export interface Feed {
  key: string;
  rows: Item[];
  at: string;
}
export interface Heat {
  today: string;
  date: string;
  slot: number;
  active: boolean;
  feeds: Feed[];
  failed: string[];
  past: Record<number, Lists> | null;
}
export interface Day {
  date: string;
  next: string | null;
  slot: number | null;
  lists: Lists;
  eod: Record<string, number>;
  outcomes: Record<string, { high: boolean; pct: number; up: boolean | null }>;
}
export function validWeights(v: Weights) {
  return v && keys.every((k) => Number.isFinite(v[k]) && v[k] >= 0 && v[k] <= 100) && keys.some((k) => v[k] > 0);
}
export function rank(lists: Lists, weights: Weights) {
  const all = new Map<string, { code: string; raw: number; ranks: Record<string, number> }>();
  keys.forEach((k) => {
    const list = lists[k] || [];
    list.forEach((code, i) => {
      if (!all.has(code)) all.set(code, { code, raw: 0, ranks: {} });
      const item = all.get(code)!;
      item.raw += weights[k] * (1 - i / list.length);
      item.ranks[k] = i + 1;
    });
  });
  const sorted = Array.from(all.values()).sort((a, b) => b.raw - a.raw || a.code.localeCompare(b.code));
  return sorted.map((item, i) => {
    const positions = Object.values(item.ranks);
    const count = positions.length;
    const avg = positions.reduce((a, b) => a + b, 0) / count;
    const sd = Math.sqrt(positions.reduce((s, n) => s + (n - avg) ** 2, 0) / count);
    const score = sorted[0].raw ? Math.round((item.raw / sorted[0].raw) * 1000) / 10 : null;
    return {
      ...item,
      count,
      best: Math.min(...positions),
      avg,
      sd,
      score,
      rank: i + 1,
      consensus: count > 1 ? Math.round(100 / (1 + sd / 7)) : null,
    };
  });
}

export function combine(data: Heat, weights: Weights, minutes: number) {
  const lists: Lists = {};
  const entries = new Map<string, Record<string, Item>>();
  data.feeds
    .filter((f) => keys.includes(f.key))
    .forEach((f) => {
      lists[f.key] = f.rows.map((s) => s.code);
      f.rows.forEach((r) => {
        if (!entries.has(r.code)) entries.set(r.code, {});
        entries.get(r.code)![f.key] = r;
      });
    });
  const prior = data.past?.[minutes];
  const comparable = !!prior && keys.every((k) => weights[k] === 0 || (!!prior[k]?.length && prior[k].length === lists[k]?.length));
  const previous = new Map((comparable ? rank(prior!, weights) : []).map((s) => [s.code, s]));
  const rows = rank(lists, weights).map((r) => {
    const bySource = entries.get(r.code)!;
    const all = Object.values(bySource);
    const numbers = all
      .map((s) => s.pct)
      .filter((n): n is number => n != null)
      .sort((a, b) => a - b);
    const mid = Math.floor(numbers.length / 2);
    const pct = numbers.length ? (numbers[mid] + numbers[Math.floor((numbers.length - 1) / 2)]) / 2 : null;
    const old = previous.get(r.code);
    const delta = old && old.raw > 0 && r.raw > 0 ? old.rank - r.rank : null;
    return {
      ...r,
      tsCode: r.code,
      bySource,
      name: all.find((s) => s.name !== r.code)?.name || r.code,
      pct,
      delta,
      tags: Array.from(new Set(all.flatMap((s) => s.tags || []))),
    };
  });
  return { rows, comparable };
}
export type HeatRow = ReturnType<typeof combine>['rows'][number];
export function performances(days: Day[], weights: Weights, mode: string) {
  return days
    .slice(-21)
    .map((day) => {
      const complete = keys.every((k) => weights[k] === 0 || day.lists[k]?.length);
      const ranking = complete ? rank(day.lists, weights).filter((s) => s.raw > 0) : [];
      const top = mode === 'eod' ? Object.keys(day.eod).filter((c) => day.eod[c] <= 20).sort((a, b) => day.eod[a] - day.eod[b]) : ranking.map((s) => s.code);
      const group = (codes: string[]) => {
        const actual = codes.map((c) => day.outcomes[c]).filter(Boolean);
        const n = actual.length;
        const limits = actual.filter((s) => s.up != null);
        return {
          total: codes.length,
          n,
          high: n ? (100 * actual.filter((s) => s.high).length) / n : null,
          avg: n ? actual.reduce((a, b) => a + b.pct, 0) / n : null,
          limit: limits.length ? (100 * limits.filter((s) => s.up).length) / limits.length : null,
          validLimit: limits.length,
        };
      };
      return {
        date: day.date,
        next: day.next,
        slot: day.slot,
        ten: group(mode === 'eod' ? top.filter((c) => day.eod[c] <= 10) : top.slice(0, 10)),
        twenty: group(top.slice(0, 20)),
        resonance: group(
          keys.every((k) => day.lists[k]?.length)
            ? rank(day.lists, weights)
              .filter((s) => s.count >= 3)
              .map((s) => s.code)
            : [],
        ),
      };
    })
    .reverse();
}
