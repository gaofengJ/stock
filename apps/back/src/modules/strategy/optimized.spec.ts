import 'reflect-metadata';
import { deflateSync } from 'node:zlib';
import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import { OptimizedStrategyService } from './optimized.service';
import { BacktestDto } from './backtest/backtest.dto';
import { BacktestService } from './backtest/backtest.service';
import { BacktestDataService } from './backtest/data.service';
import { StrategyService } from './strategy.service';
import { StrategyListQueryDto } from './strategy.dto';
import { TrendPoint } from './trend-rules';
import {
  marketTiming,
  MarketDay,
  optimizedPick,
  orderPicks,
  requireProfile,
  volatilityBps,
} from './optimized-rules';

const breakout = requireProfile('volumeBreakout');
const pullback = requireProfile('breakoutPullback');
const shadow = requireProfile('shadowWrap');
const quote = {
  name: '正常股票',
  open: '10.10',
  close: '10.60',
  high: '10.61',
  low: '10.00',
  preClose: '10.00',
  amount: '50001',
  vol: '150',
  upLimit: '11.00',
  pctChg: '6.00',
};
const series = (length: number): TrendPoint[] =>
  Array.from({ length }, (_, i) => ({
    date: String(i),
    open: 9.9,
    close: 9.9,
    high: 10,
    low: 9.8,
    eligible: true,
    vol: 100,
  }));
const day = '2026-12-18';
const dto = (strategyType: string, options = {}) =>
  plainToInstance(
    BacktestDto,
    {
      date: day,
      strategyType,
      variant: 'optimized',
      ...options,
    },
    { enableImplicitConversion: true },
  );

describe('optimized short-term profiles', () => {
  it.each([breakout, shadow, pullback])(
    'defaults and custom settings for $key',
    (profile) => {
      const q = dto(profile.key);
      expect(
        validateSync(q, { whitelist: true, forbidNonWhitelisted: true }),
      ).toEqual([]);
      expect(q).toMatchObject({
        holding: profile.holding,
        rank: profile.rank,
        entry: 'open',
      });
      expect(dto(profile.key, { holding: '2', commission: '0' })).toMatchObject(
        { holding: 2, commission: 0 },
      );
    },
  );
  it('keeps original defaults and rejects other variants and incompatible overrides', () => {
    const service = new BacktestService(null as any, null as any, null as any);
    const request = dto('volumeBreakout', { variant: 'original' });
    expect(request).toMatchObject({ holding: 5, rank: 'amount' });
    expect(
      validateSync(dto('shadowWrap', { variant: 'fake' })),
    ).not.toHaveLength(0);
    [
      'fiveMaUp',
      'gapTwoUp',
      'gapThreeUp',
      'gapThreeHighTurnover',
      'threeDaysHighVol',
      'continuousGap',
    ].forEach((key) => {
      expect(() => service.start(dto(key))).toThrow('仅支持原版');
    });
    expect(() => service.start(dto('shadowWrap', { rank: 'amount' }))).toThrow(
      '预设排序',
    );
    expect(() => service.start(dto('volumeBreakout', { stopLoss: 2 }))).toThrow(
      '动态止盈止损',
    );
    expect(() =>
      service.start(
        dto('volumeBreakout', { variant: 'original', rank: 'lowChange' }),
      ),
    ).toThrow('原版');
  });
  it('checks unrounded breadth, index and both sentiment paths', () => {
    const row: MarketDay = {
      above: 45,
      total: 100,
      index: 3000,
      up: 40,
      down: 20,
      broken: 30,
      height: 2,
      premiums: [-1],
    };
    const prior = Array.from({ length: 20 }, () => row);
    const evaluate = (fields: Partial<MarketDay>) =>
      marketTiming(breakout, [...prior, { ...row, index: 3001, ...fields }]);
    expect(evaluate({})).toMatchObject({ passed: false, votes: 2 });
    expect(evaluate({ premiums: [-1, 3] }).passed).toBe(true);
    expect(evaluate({ broken: 10, height: 4 })).toMatchObject({
      passed: true,
      votes: 4,
    });
    expect(evaluate({ above: 44, premiums: [1] }).passed).toBe(false);
    expect(evaluate({ index: 3000, premiums: [1] }).passed).toBe(false);
    expect(marketTiming(shadow, [{ ...row, above: 55 }]).passed).toBe(true);
    expect(marketTiming(pullback, [{ ...row, above: 54 }]).passed).toBe(false);
  });
  it('keeps the 20-day breakout and removes only its turnover floor', () => {
    const rows = series(21);
    Object.assign(rows[20], {
      close: 10.6,
      high: 10.61,
      vol: 150,
      turnoverRateF: 0,
    });
    const a = optimizedPick(breakout, '000001.SZ', quote, rows)!;
    const b = optimizedPick(
      breakout,
      '000002.SZ',
      { ...quote, pctChg: '4' },
      rows,
    )!;
    expect(a.multiple).toBe(1.5);
    expect([a, b].sort(orderPicks)[0]).toBe(b);
    rows[20].vol = 149.99;
    expect(optimizedPick(breakout, 'X', quote, rows)).toBeUndefined();
  });
  it('keeps the latest breakout and contraction, then prioritizes higher volume multiple', () => {
    const rows = series(31);
    Object.assign(rows[28], { vol: 200, close: 10.6, high: 10.7 });
    Object.assign(rows[29], { close: 10.1, high: 10.4 });
    Object.assign(rows[30], {
      open: 10.1,
      close: 10.6,
      high: 10.61,
      low: 10,
      vol: 150,
    });
    const select = (fields = {}) =>
      optimizedPick(pullback, 'X', { ...quote, ...fields }, rows);
    expect(select({ pctChg: '4.99' })).toBeUndefined();
    expect(select({ close: '11' })).toBeUndefined();
    expect(select({ pctChg: '5' })?.multiple).toBeCloseTo(1.25);
    expect(select({ vol: '250' })!.score).toBeLessThan(select()!.score);
    rows[29].vol = 161;
    expect(select()).toBeUndefined();
  });
  it('requires a true gap, a long upper shadow and a gain strictly below 8%', () => {
    const ref = { ...quote, close: '9.00', high: '9.30' };
    const prior = {
      ...quote,
      open: '9.90',
      high: '10.50',
      close: '10.00',
      low: '9.80',
      preClose: '9.00',
    };
    expect(optimizedPick(shadow, 'X', quote, [], prior, ref)).toMatchObject({
      score: 6,
      volatilityBps: 400,
    });
    expect(
      optimizedPick(shadow, 'X', { ...quote, pctChg: '8' }, [], prior, ref),
    ).toBeUndefined();
    expect(
      optimizedPick(shadow, 'X', quote, [], { ...prior, low: '9.30' }, ref),
    ).toBeUndefined();
  });
  it('clips the 10-session range and uses the neutral fallback for suspensions', () => {
    const rows = series(11).map((p) => ({ ...p, high: p.close, low: p.close }));
    expect(volatilityBps(rows)).toBe(200);
    const wide = rows.map((p) => ({ ...p, high: p.close * 1.1 }));
    expect(volatilityBps(wide)).toBe(600);
    expect(volatilityBps([...rows.slice(1), undefined])).toBe(400);
  });
});

it('uses the same ordered signals for the list and the engine without touching original snapshots', async () => {
  const dates = ['2026-12-14', '2026-12-15', '2026-12-16', '2026-12-17', day];
  const picks = [
    { code: '000002.SZ', volatilityBps: 300 },
    { code: '000001.SZ', volatilityBps: 500 },
  ];
  const timing = { passed: true, width: 56, reasons: [] };
  const optimized = {
    scan: jest.fn(
      async () =>
        new Map([
          [dates[3], { picks, timing }],
          [day, { picks: [], timing: { ...timing, passed: false } }],
        ]),
    ),
    candidates: jest.fn(async () => ({
      timing,
      rows: picks.map((p) => ({ tsCode: p.code })),
    })),
  };
  const db = {
    query: jest.fn(async (sql: string) => {
      if (sql.includes('FROM t_source_trade_cal'))
        return dates.map((d) => ({ day: d })).reverse();
      if (sql.includes('FROM t_source_daily'))
        return picks.map((p, i) => ({
          ...quote,
          code: p.code,
          previous: 10,
          volume: 150,
          amount: 50001 + i,
          upperLimit: 11,
          lowerLimit: 9,
          change: 5,
        }));
      return [];
    }),
  };
  const args = null as any;
  const service = new StrategyService(
    args,
    args,
    args,
    args,
    args,
    args,
    args,
    optimized as any,
  );
  const params = plainToInstance(StrategyListQueryDto, {
    strategyType: 'volumeBreakout',
    variant: 'optimized',
    date: dates[3],
    includeLabels: 'false',
  });
  const list = await service.optimizedSelection(params);
  expect(list.rows.map((r) => r.signalRank)).toEqual([1, 2]);
  const data = new BacktestDataService(
    db as any,
    args,
    args,
    args,
    { assertReady: jest.fn() } as any,
    args,
    optimized as any,
  );
  const { input } = await data.load(
    dto('volumeBreakout', { startDate: dates[3] }),
    jest.fn(),
  );
  expect(input.top).toEqual([list.rows.map((r) => r.tsCode), []]);
  expect(input.dynamicExit).toEqual([1.5, 2, 1]);
  expect(input.volatilityBps?.[dates[3]]).toEqual({
    '000002.SZ': 300,
    '000001.SZ': 500,
  });
});

it('keeps equal highs out of breakouts across changing adjustment precision and checks the warm-up', async () => {
  const code = '000001.SZ';
  const sessions = Array.from({ length: 22 }, (_, i) => ({
    id: i + 1,
    day: new Date(Date.UTC(2026, 0, i + 1)).toISOString().slice(0, 10),
    benchmark: 3000 + i,
    updatedAt: new Date(2026, 0, i + 1),
  }));
  // Date 21 only touches the preceding high. Date 22 clears it on higher volume.
  const overrides: Partial<typeof quote>[] = [
    { high: '10.00', upLimit: '10.00' },
    { close: '10.60', vol: '150', upLimit: '10.60' },
    {
      preClose: '10.60',
      close: '10.70',
      high: '10.70',
      vol: '200',
      upLimit: '10.70',
    },
  ];
  const bars = sessions.map((s, i) => ({
    ...quote,
    tsCode: code,
    tradeDate: s.day,
    downLimit: '9.00',
    open: '10.00',
    low: '9.90',
    preClose: '10.00',
    close: '10.00',
    high: '10.60',
    vol: '100',
    upLimit: '11.00',
    ...overrides[i - 19],
  }));
  const adjustedCloses = new Map<number, number>([[21, 21.201]]);
  const db = {
    query: async (sql: string, args: any[]) => {
      if (sql.includes('FROM t_source_trade_cal'))
        return sessions.slice(-args[1]).reverse();
      if (sql.includes('FROM t_source_daily'))
        return bars.filter((r) => args[0].includes(r.tradeDate));
      if (!sql.includes('packed_data')) return [];
      return sessions
        .filter((s) => args[0].includes(s.id))
        .map((s) => {
          const bar = bars[s.id - 1];
          const data = [
            [
              code,
              20,
              adjustedCloses.get(s.id) ?? +bar.close * 2,
              +bar.high * 2,
              19.8,
            ],
          ];
          return {
            ...s,
            packed: Buffer.concat([
              Buffer.alloc(4),
              deflateSync(JSON.stringify(data)),
            ]),
          };
        });
    },
  };
  const identity = {
    assertReady: jest.fn(),
    load: async () => ({
      canonical: (c: string) => c,
      name: () => quote.name,
      listed: () => true,
    }),
  };
  const sectors = { snapshots: jest.fn() };
  const service = new OptimizedStrategyService(
    db as any,
    identity as any,
    sectors as any,
  );
  const dates = sessions.slice(-2).map((s) => s.day);
  const results = await service.scan(dates, breakout.key);
  expect(results.get(dates[0])).toMatchObject({
    timing: { passed: true, width: 100 },
    picks: [],
  });
  expect(results.get(dates[1])?.picks.map((p) => p.code)).toEqual([code]);
  const single = await service.scan([dates[1]], breakout.key);
  expect(single.get(dates[1])).toEqual(results.get(dates[1]));
  sectors.snapshots.mockResolvedValueOnce([
    { asOf: '2026-02-01', members: [{ code }] },
  ]);
  await expect(
    service.candidates(dates[1], breakout.key, '881001.TI'),
  ).rejects.toThrow('无可用的历史板块成分');
  sectors.snapshots.mockResolvedValueOnce([{ asOf: dates[1], members: [] }]);
  await expect(
    service.candidates(dates[1], breakout.key, '881001.TI'),
  ).resolves.toMatchObject({ rows: [] });
  // The earlier factor revision precedes the breadth window. At an
  // ex-date, it must not affect the prior nine closes in a longer replay.
  bars[21].preClose = '10.50';
  adjustedCloses.set(1, 22);
  sessions[0].updatedAt = new Date(2026, 1, 1);
  sessions[21].updatedAt = new Date(2026, 1, 1);
  const revised = await service.scan(dates, breakout.key);
  const fromList = await service.scan([dates[1]], breakout.key);
  expect(revised.get(dates[1])?.timing).toEqual(fromList.get(dates[1])?.timing);
  expect(revised.get(dates[1])?.timing.width).toBe(100);
  // An in-window change on the ex-date must still affect the comparison.
  adjustedCloses.set(22, 19.95);
  sessions[21].updatedAt = new Date(2026, 1, 2);
  const updated = await service.scan(dates, breakout.key);
  expect(updated.get(dates[1])).toMatchObject({
    timing: { width: 0, passed: false },
    picks: [],
  });
  sessions[4].id = 0;
  await expect(service.scan(dates, breakout.key)).rejects.toThrow(
    '缺少已发布的复权行情',
  );
});
