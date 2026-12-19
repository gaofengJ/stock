import type { LimitRow } from '@/api/market';

export interface PoolRow extends LimitRow {
  limit: 'U' | 'Z' | 'D';
  totalMv: string | null;
  eastIndustry?: string | null;
}
export interface Pool {
  date: string;
  ready: boolean;
  at: string | null;
  active: boolean;
  failed: string[];
  items: PoolRow[];
  changes: Record<string, number>;
  sectorDate: string | null;
}
export const isOne = (r: LimitRow) => !!r.firstTime && r.firstTime >= '09:15:00' && r.firstTime <= '09:25:00' && r.openTimes === 0;
export const isResealed = (r: LimitRow) => Number(r.openTimes) > 0;
export const sealShare = (r: LimitRow) => (r.fdAmount != null && Number(r.floatMv) > 0 ? (Number(r.fdAmount) * 100) / Number(r.floatMv) : null);
export function summarize(pool: Pool) {
  const up = pool.items.filter((r) => r.limit === 'U');
  const down = pool.items.filter((r) => r.limit === 'D');
  const broken = pool.items.filter((r) => r.limit === 'Z').sort((a, b) => Number(b.pctChg) - Number(a.pctChg));
  const funded = up.filter((r) => r.fdAmount != null).sort((a, b) => Number(b.fdAmount) - Number(a.fdAmount));
  const total = funded.reduce((sum, r) => sum + Number(r.fdAmount), 0);
  const chains = up.filter((r) => r.limitTimes > 1).sort((a, b) => b.limitTimes - a.limitTimes || Number(b.fdAmount) - Number(a.fdAmount));
  const east = up.some((r) => !!r.eastIndustry) && up.every((r) => !r.industries?.length);
  const groups = new Map<string, PoolRow[]>();
  up.forEach((s) => {
    const group = (east ? s.eastIndustry : s.industries?.map((t) => t.name).join('／')) || '行业待补充';
    if (!groups.has(group)) groups.set(group, []);
    groups.get(group)!.push(s);
  });
  return {
    up,
    down,
    broken,
    funded,
    total,
    chains,
    one: up.filter(isOne),
    resealed: up.filter(isResealed).sort((a, b) => Number(b.openTimes) - Number(a.openTimes)),
    industrySource: east ? '东财' : '同花顺',
    industries: Array.from(groups.entries()).sort((a, b) => Number(a[0] === '行业待补充') - Number(b[0] === '行业待补充') || b[1].length - a[1].length),
    rate:
      !pool.failed.includes('U') && !pool.failed.includes('Z') && up.length + broken.length
        ? (100 * up.length) / (up.length + broken.length)
        : null,
  };
}

type Cell = string | number | null | undefined;
export function asCsv(rows: Cell[][]) {
  return rows
    .map((row) => row
      .map((v) => {
        const text = String(v ?? '');
        const safe = typeof v === 'string' && /^[\s\uFEFF]*[=+@-]/.test(text) && !/^-?\d+(\.\d+)?$/.test(text) ? `'${text}` : text;
        return `"${safe.replaceAll('"', '""')}"`;
      })
      .join(','))
    .join('\r\n');
}
export function saveCsv(name: string, rows: Cell[][]) {
  const link = document.createElement('a');
  link.href = URL.createObjectURL(new Blob(['\uFEFF', asCsv(rows)], { type: 'text/csv;charset=utf-8' }));
  link.download = `${name}.csv`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}
export function exportPool(rows: PoolRow[], date: string, type: string) {
  saveCsv(({ U: '涨停', D: '跌停', Z: '炸板' } as Record<string, string>)[type] + date, [
    [
      '交易日',
      '股票代码',
      '名称',
      '涨跌幅(%)',
      '价格',
      '连板数',
      '一字板',
      '回封',
      '首次封板',
      '最后封板',
      '开板次数',
      '总市值(元)',
      '流通市值(元)',
      '封单额(元)',
      '封单占流通市值(%)',
      '成交额(元)',
      '换手率(%)',
      '同花顺行业',
      '东财行业',
      '概念',
    ],
    ...rows.map((r) => [
      date,
      r.tsCode,
      r.name,
      r.pctChg,
      r.close,
      r.limitTimes,
      type === 'U' && r.firstTime && r.openTimes != null ? Number(isOne(r)) : null,
      type === 'U' && r.openTimes != null ? Number(isResealed(r)) : null,
      r.firstTime,
      r.lastTime,
      r.openTimes,
      r.totalMv,
      r.floatMv,
      r.fdAmount,
      sealShare(r),
      r.amount,
      r.turnoverRatio,
      r.industry,
      r.eastIndustry,
      r.topics?.map((s) => s.name).join('、'),
    ]),
  ]);
}
