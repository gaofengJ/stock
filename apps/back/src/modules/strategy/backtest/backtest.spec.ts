import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import { EStrategyType } from '../strategy.enum';
import { BacktestDto } from './backtest.dto';
import {
  BacktestService,
  resolveAction,
  traceSignals,
} from './backtest.service';
import { BacktestDataService, rankCandidates } from './data.service';

const code = '600000.SH';
const days = ['2025-03-03', '2025-03-04', '2025-03-05'];
const options = (overrides: Partial<BacktestDto> = {}): BacktestDto =>
  Object.assign(new BacktestDto(), {
    strategyType: EStrategyType.fiveMaUp,
    startDate: days[0],
    date: days[2],
    ...overrides,
  });

describe('backtest request', () => {
  const request = (q: object) =>
    plainToInstance(BacktestDto, {
      strategyType: 'volumeBreakout',
      date: days[2],
      ...q,
    });
  const errors = (q: object) =>
    validateSync(request(q), { whitelist: true, forbidNonWhitelisted: true });

  it('needs only a strategy and a date and accepts explicit zero fees', () => {
    expect(errors({})).toEqual([]);
    expect(request({})).toMatchObject({
      capital: 100000,
      positions: 5,
      holding: 5,
      entry: 'open',
      commission: 0.025,
    });
    expect(
      request({ commission: '0', minimum: '0', days: '20' }),
    ).toMatchObject({ commission: 0, minimum: 0, days: 20 });
  });
  it.each([
    { strategyType: 'custom' },
    { positions: '21' },
    { holding: '1' },
    { days: '90' },
    { commission: -1 },
    { entry: 'today' },
    { date: '2025-02-29' },
    { script: 'unknown' },
  ])('rejects unsupported input %j', (q) => {
    expect(errors(q)).not.toHaveLength(0);
  });
});

describe('backtest data', () => {
  const quote = {
    code,
    name: 'A',
    open: 10,
    high: 11,
    low: 9,
    close: 10,
    previous: 10,
    volume: 1000,
    amount: 100000,
    upperLimit: 11,
    lowerLimit: 9,
    turnover: 7,
    change: 3,
  };
  it('ranks unique codes after converting the minimum from 亿元 to 千元', () => {
    const rows = new Map([
      [code, quote],
      ['B', { ...quote, amount: 99999, turnover: 10 }],
      ['C', { ...quote, amount: 100001, turnover: 6 }],
    ]);
    expect(
      rankCandidates(
        [code, 'B', code, 'C'],
        rows,
        options({ minAmount: 1, rank: 'turnover' }),
      ),
    ).toEqual([code, 'C']);
    expect(
      rankCandidates([code, 'B', 'C'], rows, options({ positions: 1 })),
    ).toEqual(['C']);
    expect(() => rankCandidates(['X'], rows, options())).toThrow(
      '缺少有效行情',
    );
  });

  function setup() {
    const calendar = ['2025-02-26', '2025-02-27', '2025-02-28', ...days];
    const bars = new Map(days.map((day) => [day, [quote]]));
    const db = {
      query: jest.fn(async (sql: string, params: any[]) => {
        if (sql.includes('FROM t_source_trade_cal'))
          return calendar.map((day) => ({ day })).reverse();
        if (sql.includes('SELECT DISTINCT ts_code')) return [{ code }];
        if (sql.includes('FROM t_source_daily')) return bars.get(params[0]);
        if (sql.includes('FROM t_source_index_daily'))
          return [
            ...days.map((day) => ({ code: '000001.SH', day, price: 3100 })),
            ...days
              .map((day, i) => ({ code: '000300.SH', day, price: 4000 + i }))
              .reverse(),
            { code: '000905.SH', day: days[1], price: 2000 },
          ];
        return [];
      }),
    };
    const snapshots = {
      backtestSignals: jest.fn(
        async () => new Map<string, string[]>([[days[1], []]]),
      ),
    };
    const trends = {
      history: jest.fn(async (dates: string[]) => ({
        items: dates.map((date) => ({ date, rows: [{ tsCode: code }] })),
        readyByStrategy: { fiveMaUp: dates, volumeBreakout: dates },
      })),
    };
    const daily = {
      strategyHistory: jest.fn(async (_window: string[], dates: string[]) =>
        dates.map((date) => ({
          date,
          complete: true,
          hits: new Map([[code, ['gapThreeUp']]]),
        })),
      ),
    };
    const sectors = {
      snapshots: jest.fn(async () => [{ asOf: days[2], members: [{ code }] }]),
    };
    const service = new BacktestDataService(
      db as any,
      snapshots as any,
      trends as any,
      daily as any,
      { assertReady: jest.fn() } as any,
      sectors as any,
    );
    return { service, trends, daily, bars, calendar, snapshots };
  }
  it('reports only unambiguous industries as of the end date and maps historical aliases', async () => {
    const sectors = {
      snapshots: async () => [
        {
          tsCode: '881001.TI',
          asOf: days[0],
          members: [{ code: 'old' }, { code: 'both' }],
        },
        { tsCode: '881002.TI', asOf: days[1], members: [{ code: 'both' }] },
        { tsCode: '881003.TI', asOf: days[2], members: [{ code: 'future' }] },
      ],
    };
    const db = {
      query: async (sql: string) =>
        sql.includes('bse_mapping')
          ? [{ oldCode: 'old', newCode: code }]
          : ['881001.TI', '881002.TI', '881003.TI'].map((key) => ({
              code: key,
              name: key,
            })),
    };
    const service = new BacktestDataService(
      db as any,
      null as any,
      null as any,
      null as any,
      null as any,
      sectors as any,
    );
    expect(
      await service.industryLabels(days[1], new Set([code, 'both', 'future'])),
    ).toEqual({
      [code]: { code: '881001.TI', name: '881001.TI', asOf: days[0] },
      both: null,
    });
  });
  it('recomputes disjoint gaps separately, retains zero hits, and reuses valid results', async () => {
    const { service, trends } = setup();
    const { input, benchmark, benchmarks } = await service.load(
      options(),
      jest.fn(),
    );
    expect(trends.history.mock.calls.map(([dates]) => dates)).toEqual([
      [days[0]],
      [days[2]],
    ]);
    expect(input.top).toEqual([[code], [], [code]]);
    expect(input.prices[days[1]][code]).toEqual([
      1000, 1000, 1100, 900, 1000, 100000, 100000000, 1100, 900,
    ]);
    expect(benchmark).toEqual([3100, 3100, 3100]);
    expect(benchmarks.map((r) => r.code)).toEqual(['000001.SH', '000300.SH']);
    expect(benchmarks[1].prices).toEqual([4000, 4001, 4002]);
    await service.load(options({ positions: 1 }), jest.fn());
    expect(trends.history).toHaveBeenCalledTimes(2);
  });
  it('separates custom turnover and trend parameters from defaults and cached signals', async () => {
    const { service, trends, snapshots } = setup();
    const q = options({
      strategyType: EStrategyType.volumeBreakout,
      minTurnoverRateF: 15,
      breakoutDays: 32,
    });
    await service.load(q, jest.fn());
    expect(trends.history).toHaveBeenCalledWith(
      days,
      ['volumeBreakout'],
      expect.objectContaining({ minTurnoverRateF: 15, breakoutDays: 32 }),
      undefined,
      true,
    );
    expect(snapshots.backtestSignals).not.toHaveBeenCalled();
    await service.load({ ...q, minTurnoverRateF: 0 }, jest.fn());
    expect(trends.history).toHaveBeenCalledTimes(2);
  });
  it('warms up other strategies with the preceding three trading sessions', async () => {
    const { service, daily, calendar } = setup();
    const { input } = await service.load(
      options({ strategyType: EStrategyType.gapThreeUp }),
      jest.fn(),
    );
    expect(daily.strategyHistory).toHaveBeenCalledWith(
      calendar.slice(0, 4),
      [days[0]],
      [code],
      5,
    );
    expect(input.top).toEqual([[code], [], [code]]);
  });
  it.each([false, true])(
    'defers a gap after the entry session to actual holdings (held=%s)',
    async (held) => {
      const { service, snapshots, bars } = setup();
      snapshots.backtestSignals.mockResolvedValue(
        new Map([
          [days[0], [code]],
          [days[1], []],
          [days[2], []],
        ]),
      );
      bars.set(days[2], []);
      const daily = days.map((date, i) => ({
        date,
        positions: held && i === 1 ? { [code]: 100 } : {},
      }));
      const engine = {
        run: jest.fn(async () => ({
          daily,
          summary: {},
          trades: [],
          skips: [],
        })),
      };
      const api = new BacktestService(service, engine as any, {} as any);
      const job = api.start(options());
      await new Promise<void>((resolve) => {
        setImmediate(resolve);
      });
      expect(engine.run).toHaveBeenCalledTimes(1);
      expect(job.status).toBe(held ? 'failed' : 'done');
      if (held) expect(job.message).toContain('2025-03-05 缺少 600000.SH 日线');
    },
  );
  it('blocks incomplete valuations and forward-looking sector membership', async () => {
    const { service, bars } = setup();
    bars.set(days[1], []);
    await expect(service.load(options(), jest.fn())).rejects.toThrow(
      '无法可靠估值',
    );
    await expect(
      service.load(options({ sector: '881001.TI' }), jest.fn()),
    ).rejects.toThrow('历史板块成分');
  });
  it('rejects contradictory, too short and excessive periods before running', async () => {
    const { service, calendar } = setup();
    await expect(
      service.load(options({ days: 20 }), jest.fn()),
    ).rejects.toThrow('有效的日期区间');
    await expect(
      service.load(options({ startDate: days[2] }), jest.fn()),
    ).rejects.toThrow('2 个交易日');
    calendar.push(
      ...Array.from({ length: 500 }, (_, i) =>
        new Date(Date.UTC(2025, 2, 6 + i)).toISOString().slice(0, 10),
      ),
    );
    await expect(
      service.load(options({ date: calendar.at(-1) }), jest.fn()),
    ).rejects.toThrow('最多回测 500');
  });
});

describe('backtest jobs and corporate actions', () => {
  it('requires implemented events and matching entitlement and payment dates', () => {
    const event = {
      fields: [
        'ts_code',
        'div_proc',
        'record_date',
        'ex_date',
        'pay_date',
        'cash_div_tax',
      ],
      items: [[code, '实施', '20250303', '20250304', '20250304', 0.12]],
    };
    expect(resolveAction(event, code, days[1], days[0])).toEqual([
      0.12, 0, 20250303,
    ]);
    event.items[0][4] = '20250305';
    expect(() => resolveAction(event, code, days[1], days[0])).toThrow(
      '到账日期',
    );
    expect(() =>
      resolveAction({ ...event, items: [] }, code, days[1], days[0]),
    ).toThrow('除权息');
  });
  it('coalesces active jobs, bounds the queue, and looks up a completed run by id', async () => {
    const market = { load: jest.fn(async () => ({ input: { days: [] } })) };
    const engine = {
      run: jest.fn(async () => ({
        summary: { assets: 100000 },
        trades: [],
        skips: [],
        daily: [],
      })),
    };
    const api = new BacktestService(market as any, engine as any, {} as any);
    const job = api.start(options());
    expect(api.start(options())).toBe(job);
    api.start(options({ positions: 1 }));
    api.start(options({ positions: 2 }));
    expect(() => api.start(options({ positions: 3 }))).toThrow('回测队列繁忙');
    await new Promise<void>((resolve) => {
      setImmediate(resolve);
    });
    expect(api.read(job.id)).toMatchObject({
      status: 'done',
      percent: 100,
      result: { summary: { assets: 100000 } },
    });
    expect(engine.run).toHaveBeenCalledTimes(3);
    expect(() => api.read('unknown')).toThrow('过期');
  });
});

it('accounts for ranked candidates and skips separately from sells', () => {
  const input = {
    days,
    options: options({ positions: 2 }),
    previous: '',
    codes: [],
    prices: {},
    actions: {},
    top: [['A', 'B'], ['B', 'C'], ['D']],
  };
  const result = traceSignals(input, [{ 排名未入选: ['X'] }, {}, {}], {
    daily: [{ positions: {} }, { positions: { A: 100 } }, { positions: {} }],
    trades: [{ date: days[1], code: 'A', side: 'B' }],
    skips: [
      { date: days[1], code: 'B', side: 'B', reason: '涨停' },
      { date: days[2], code: 'B', side: 'B', reason: '资金不足' },
      { date: days[2], code: 'A', side: 'S', reason: '跌停' },
    ],
  });
  expect(result.map((r) => r.groups)).toEqual([
    { 排名未入选: ['X'], 买入成交: ['A'], 涨停: ['B'] },
    { 资金不足: ['B'], 仓位已满: ['C'] },
    { 区间结束: ['D'] },
  ]);
});
