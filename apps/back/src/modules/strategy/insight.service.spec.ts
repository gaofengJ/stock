import { TREND_DEFAULTS } from './trend-rules';
import { INSIGHT_VERSION } from './insight.utils';
import { InsightService } from './insight.service';
import { StockInsightEntity, ThsHotEntity } from './insight.entity';
import { SyncRunEntity } from '../daily-task/sync-run.entity';
import { IncompleteFactorSnapshotError } from './trend-errors';
import { SyncDependencyNotReadyError } from '../daily-task/sync.utils';
import { retryOutcome } from '../admin/job-policy';

describe('InsightService observation boundaries', () => {
  const days = ['2026-09-30', '2026-09-29', '2026-09-28', '2026-09-25'];
  function setup() {
    const db: any = {
      manager: {
        find: jest.fn().mockResolvedValue([]),
        findOneBy: jest.fn().mockResolvedValue(null),
      },
      query: jest.fn().mockResolvedValue([]),
    };
    const sectors: any = { snapshots: jest.fn().mockResolvedValue([]) };
    const service = new InsightService(
      db,
      {} as any,
      {} as any,
      {} as any,
      sectors,
      {} as any,
    );
    jest.spyOn(service as any, 'calendar').mockResolvedValue(days);
    return { service, sectors, db };
  }
  it('distinguishes zero hits from stale or unready signal days without loading stock details', async () => {
    const { service } = setup();
    const signals = {
      version: INSIGHT_VERSION,
      ready: ['fiveMaUp'],
      parameters: TREND_DEFAULTS,
      items: [],
    };
    const spy = jest.spyOn(service as any, 'snapshots').mockResolvedValue(
      new Map([
        [days[0], { signals }],
        [days[1], { signals: { ...signals, version: 'old' } }],
        [days[2], { signals: { ...signals, ready: [] } }],
      ]),
    );
    expect(await service.backtestSignals(days, 'fiveMaUp')).toEqual(
      new Map([[days[0], []]]),
    );
    expect(spy).toHaveBeenCalledWith(days, []);
  });
  it('invalidates stored insights after a source revision changes', async () => {
    const db: any = {
      manager: {
        find: jest
          .fn()
          .mockResolvedValue([{ tradeDate: days[0], revision: 'obsolete' }]),
      },
      query: jest.fn(),
    };
    const service = new InsightService(
      db,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
    );
    jest.spyOn(service as any, 'revisions').mockResolvedValue([]);
    expect((await (service as any).snapshots(days)).size).toBe(0);
    expect(db.manager.find.mock.calls[0][0]).toBe(StockInsightEntity);
  });
  it('comparison reads only candidate industries and preserves percentage-point returns', async () => {
    const { service, sectors, db } = setup();
    const calendar = Array.from({ length: 61 }, (_, i) => `day-${i}`);
    (service as any).calendar.mockResolvedValue(calendar);
    jest.spyOn(service as any, 'snapshots').mockResolvedValue(
      new Map([
        [
          'day-0',
          {
            signals: { version: 'v1', items: [] },
            data: [
              {
                code: '000001.SZ',
                name: '目标',
                periods: { 20: { change: 40 }, 60: { change: 100 } },
              },
              { code: '000002.SZ', periods: {} },
            ],
          },
        ],
      ]),
    );
    jest.spyOn(service, 'popularity').mockResolvedValue({ items: [] } as any);
    sectors.snapshots.mockResolvedValue([
      { tsCode: '881001.TI', asOf: 'day-0', members: [{ code: '000001.SZ' }] },
      { tsCode: '881002.TI', asOf: 'day-0', members: [{ code: '000002.SZ' }] },
    ]);
    db.query.mockResolvedValue([
      { tsCode: '881001.TI', tradeDate: 'day-0', close: 10 },
      { tsCode: '881001.TI', tradeDate: 'day-20', close: 8 },
      { tsCode: '881001.TI', tradeDate: 'day-60', close: null },
    ]);
    const result = await service.comparison('day-0', ['000001.SZ']);
    expect(result.items).toHaveLength(1);
    expect(result.items[0].relative).toEqual({ 20: 15, 60: null });
    expect(db.query.mock.calls[0][1]).toEqual([
      ['881001.TI'],
      ['day-0', 'day-20', 'day-60'],
    ]);
  });
  it('uses standard signals only when parameters, source and identity versions are current', async () => {
    const { service, db } = setup();
    const snapshot = {
      updatedAt: new Date('2026-09-30'),
      revision: 'valid',
      signals: {
        version: INSIGHT_VERSION,
        ready: ['fiveMaUp'],
        parameters: Object.fromEntries(
          Object.entries(TREND_DEFAULTS).reverse(),
        ),
        items: [{ code: '000001.SZ', keys: ['fiveMaUp'] }],
      },
    };
    db.manager.findOne = jest.fn().mockResolvedValue(snapshot);
    jest.spyOn(service as any, 'revisions').mockResolvedValue([]);
    jest.spyOn(service as any, 'revision').mockReturnValue('valid');
    expect(
      await service.standardCandidates(days[0], 'fiveMaUp', {
        ...TREND_DEFAULTS,
        fiveMaMode: 'current',
      }),
    ).toBeUndefined();
    expect(db.manager.findOne).not.toHaveBeenCalled();
    expect(
      await service.standardCandidates(days[0], 'fiveMaUp', TREND_DEFAULTS),
    ).toEqual(['000001.SZ']);
    expect(
      await service.standardCandidates(
        days[0],
        ['fiveMaUp', 'volumeBreakout'],
        TREND_DEFAULTS,
      ),
    ).toBeUndefined();
    db.query.mockResolvedValueOnce([{ id: 1 }]);
    expect(
      await service.standardCandidates(days[0], 'fiveMaUp', TREND_DEFAULTS),
    ).toBeUndefined();
    snapshot.revision = 'old';
    expect(
      await service.standardCandidates(days[0], 'fiveMaUp', TREND_DEFAULTS),
    ).toBeUndefined();
    snapshot.revision = 'valid';
    snapshot.signals.ready = [];
    expect(
      await service.standardCandidates(days[0], 'fiveMaUp', TREND_DEFAULTS),
    ).toBeUndefined();
  });
  it('uses standard >5% signals only as a superset for stricter turnover filters', async () => {
    const { service, db } = setup();
    db.manager.findOne = jest.fn().mockResolvedValue({
      updatedAt: new Date('2026-09-30'),
      revision: 'valid',
      signals: {
        version: INSIGHT_VERSION,
        ready: ['volumeBreakout'],
        parameters: TREND_DEFAULTS,
        items: [{ code: '000001.SZ', keys: ['volumeBreakout'] }],
      },
    });
    jest.spyOn(service as any, 'revisions').mockResolvedValue([]);
    jest.spyOn(service as any, 'revision').mockReturnValue('valid');
    expect(
      await service.standardCandidates(days[0], 'volumeBreakout', {
        ...TREND_DEFAULTS,
        minTurnoverRateF: 3,
      }),
    ).toBeUndefined();
    expect(db.manager.findOne).not.toHaveBeenCalled();
    expect(
      await service.standardCandidates(days[0], 'volumeBreakout', {
        ...TREND_DEFAULTS,
        minTurnoverRateF: 10,
      }),
    ).toEqual(['000001.SZ']);
  });
  it('compares the preceding actual snapshot even when a calendar date has no snapshot', async () => {
    const { service, db } = setup();
    const stock = {
      code: '000001.SZ',
      name: '样本',
      rank: 1,
      time: '',
      hot: 100,
    };
    db.manager.find.mockImplementation(async (entity: any) => {
      if (entity === ThsHotEntity)
        return [
          { tradeDate: days[0], data: [stock] },
          { tradeDate: days[2], data: [stock] },
        ];
      if (entity === SyncRunEntity)
        return [{ tradeDate: days[0] }, { tradeDate: days[2] }];
      return [];
    });
    jest
      .spyOn(service as any, 'hotDates')
      .mockResolvedValue([days[0], days[2]]);
    const result = await service.popularity(days[0]);
    expect(result.previousDate).toBe(days[2]);
    expect(result.items[0]).toMatchObject({
      state: 'ranked',
      change: 0,
      streak: 2,
      streakCapped: true,
    });
    expect(result.exited).toEqual([]);
  });
});

describe('historical hot-rank source gaps', () => {
  const dates = ['2020-09-30', '2020-09-29', '2020-09-28'];
  function setup(
    error = '数据源返回空快照',
    age = 0,
    days = dates,
    ignored = false,
  ) {
    const manager: any = {
      query: jest.fn().mockResolvedValue([]),
      find: jest.fn().mockImplementation(async (entity: any, options: any) =>
        entity === SyncRunEntity &&
        (options.where.status === 'failed' || ignored)
          ? [
              {
                tradeDate: dates[0],
                error,
                updatedAt: new Date(Date.now() - age),
              },
            ]
          : [],
      ),
    };
    const writes: any = { withLock: (action: any) => action(manager) };
    const service = new InsightService(
      { manager } as any,
      writes,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
    );
    jest.spyOn(service as any, 'calendar').mockResolvedValue(days);
    jest.spyOn(service as any, 'hotCalendar').mockReturnValue(days);
    jest.spyOn(service as any, 'revisions').mockResolvedValue([]);
    const sync = jest.spyOn(service, 'syncHot').mockResolvedValue(undefined);
    return { service, sync, manager };
  }
  it('成功记录中的残缺日终榜会补抓，原有完整日期不会重复请求', async () => {
    const { manager, sync, service } = setup('', 0, dates);
    manager.find.mockImplementation(async (entity: any) =>
      entity === SyncRunEntity ? [] : dates.map((tradeDate) => ({ tradeDate })),
    );
    manager.query
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([{ day: dates[1] }]);
    expect(await service.batch(dates[2], dates[0], true)).toMatchObject({
      completed: [dates[1]],
      remaining: 0,
    });
    expect(sync).toHaveBeenCalledTimes(1);
  });
  it('拒绝仅返回几行的日终人气榜并保留既有记录', async () => {
    const { manager, sync, service } = setup();
    sync.mockRestore();
    manager.findOneBy = jest.fn().mockResolvedValue(null);
    manager.save = jest.fn();
    manager.find.mockResolvedValue([]);
    (service as any).writes.excluded = async () => false;
    (service as any).sync.stage = (_m: any, _t: any, _d: any, action: any) =>
      action();
    (service as any).source.queryData = async () => ({
      code: 0,
      data: {
        fields: ['trade_date', 'ts_code', 'rank', 'rank_time'],
        items: [['20200930', '000001.SZ', 1, '2020-09-30 22:30:35']],
      },
    });
    await expect(service.syncHot(manager, dates[0])).rejects.toThrow(
      '覆盖不足',
    );
    expect(manager.save).not.toHaveBeenCalled();
  });
  it('refreshes only recent stale default signals, leaving the historical series intact', async () => {
    const { service, manager } = setup();
    const revision = jest
      .spyOn(service as any, 'revision')
      .mockReturnValue('same');
    manager.find.mockResolvedValue(
      dates.map((tradeDate) => ({ tradeDate, revision: 'same' })),
    );
    manager.query
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([{ day: dates[0] }]);
    manager.findOneBy = jest
      .fn()
      .mockResolvedValue({ id: 17, revision: 'same' });
    manager.update = jest.fn();
    (service as any).writes.excluded = jest.fn().mockResolvedValue(false);
    (service as any).sync.stage = (
      _m: any,
      _t: string,
      _d: string,
      action: any,
    ) => action();
    const signals = jest.fn().mockResolvedValue({
      readyByStrategy: { fiveMaUp: [dates[0]] },
      items: [{ tsCode: '000001.SZ', strategies: ['fiveMaUp'] }],
    });
    (service as any).research.signals = signals;
    const result = await service.batch(dates[2], dates[0]);
    expect(result?.completed).toEqual([dates[0]]);
    expect(manager.query.mock.calls[1][1]).toEqual([dates.slice(0, 2)]);
    expect(manager.update).toHaveBeenCalledWith(StockInsightEntity, 17, {
      updatedAt: expect.any(Function),
      signals: expect.objectContaining({
        items: [{ code: '000001.SZ', keys: ['fiveMaUp'] }],
      }),
    });
    expect((await service.batch(dates[2], dates[0]))?.completed).toEqual([]);
    expect(signals).toHaveBeenCalledTimes(1);
    revision.mockRestore();
  });
  it('具体复权缺口自动交给技术数据队列，保留快照且只标记有缺口日期', async () => {
    const { service, manager } = setup('', 0, [dates[0]]);
    const tx = { update: jest.fn(), query: jest.fn() };
    manager.transaction = jest.fn((action) => action(tx));
    const error = new IncompleteFactorSnapshotError([
      { code: '002142.SZ', date: dates[1] },
    ]);
    jest.spyOn(service, 'buildDay').mockRejectedValue(error);
    const result = await service.batch(dates[0], dates[0]);
    expect(result?.completed).toEqual([]);
    expect(result?.failures).toEqual([]);
    expect(result?.waitingReason).toContain(`${dates[1]} 002142.SZ`);
    expect(result?.retryAt).toBeInstanceOf(Date);
    expect(tx.update).toHaveBeenCalledWith(
      SyncRunEntity,
      expect.objectContaining({ task: 'strategy-factor', status: 'success' }),
      expect.objectContaining({ status: 'failed', error: error.message }),
    );
    expect(tx.update.mock.calls[0][1].tradeDate.value).toEqual([dates[1]]);
    expect(tx.query).toHaveBeenCalledWith(
      expect.stringContaining('ON DUPLICATE KEY UPDATE'),
      [dates[1], dates[1]],
    );
  });
  it('dependency waits survive five retries and automatically complete once upstream is ready', async () => {
    const { service } = setup('', 0, [dates[0]]);
    const build = jest
      .spyOn(service, 'buildDay')
      .mockRejectedValue(new SyncDependencyNotReadyError('等待完整复权历史'));
    let failures = 0;
    for (let attempt = 0; attempt < 6; attempt += 1) {
      // eslint-disable-next-line no-await-in-loop -- Each retry observes the preceding persisted failure budget.
      const result = await service.batch(dates[0], dates[0]);
      expect(result).toMatchObject({
        completed: [],
        remaining: 1,
        failures: [],
        stage: '等待上游数据，依赖补齐后自动继续',
      });
      expect(result!.retryAt!.getTime() - Date.now()).toBeGreaterThan(59000);
      const outcome = retryOutcome(
        'pending',
        failures,
        Date.now(),
        result!.retryAt,
      );
      expect(outcome.status).toBe('pending');
      failures = outcome.failures;
    }
    expect(failures).toBe(0);
    build.mockResolvedValue(undefined);
    const result = await service.batch(dates[0], dates[0]);
    expect(result).toMatchObject({
      completed: [dates[0]],
      remaining: 0,
      failures: [],
    });
    expect(result!.retryAt).toBeUndefined();
  });
  it('a genuine error beside a dependency wait still consumes the failure budget', async () => {
    const { service } = setup('', 0, dates.slice(0, 2));
    jest
      .spyOn(service, 'buildDay')
      .mockRejectedValueOnce(
        new SyncDependencyNotReadyError('等待完整复权历史'),
      )
      .mockRejectedValueOnce(new Error('network timeout'));
    const result = await service.batch(dates[1], dates[0]);
    expect(result!.failures).toEqual([`${dates[1]}: network timeout`]);
    expect(result!.retryAt).toBeUndefined();
    expect(retryOutcome('pending', 4, Date.now(), result!.retryAt).status).toBe(
      'failed',
    );
  });
  it('missing factor dates are reported as dependencies; protected history remains a real blocker', async () => {
    const { service, manager } = setup('', 0, [dates[0]]);
    const sessions = Array.from({ length: 61 }, (_, i) =>
      new Date(Date.UTC(2020, 8, 30 - i)).toISOString().slice(0, 10),
    );
    (service as any).calendar.mockResolvedValue(sessions);
    manager.findOneBy = jest.fn().mockResolvedValue(null);
    (service as any).writes.excluded = jest.fn().mockResolvedValue(false);
    (service as any).sync.stage = (
      _m: any,
      _task: string,
      _date: string,
      action: any,
    ) => action();
    const revisions = sessions.slice(1).map((date) => ({
      date,
      task: 'strategy-factor',
      value: 'success:revision',
    }));
    await expect(
      service.buildDay(manager, dates[0], revisions),
    ).rejects.toBeInstanceOf(SyncDependencyNotReadyError);
    await expect(
      service.buildDay(manager, dates[0], revisions),
    ).rejects.toThrow(dates[0]);
    await expect(
      service.buildDay(manager, dates[0], [
        ...revisions,
        { date: dates[1], task: 'policy', value: '主动删除保护' },
      ]),
    ).rejects.not.toBeInstanceOf(SyncDependencyNotReadyError);
  });
  it('盘后发布前继续补历史日期，当日等待22:40且不消耗失败次数', async () => {
    jest.useFakeTimers().setSystemTime(new Date('2026-10-09T12:30:00Z'));
    try {
      const { service, sync } = setup('', 0, ['2026-10-09', '2026-10-08']);
      const result = await service.batch('2026-10-08', '2026-10-09', true);
      expect(sync.mock.calls.map((call) => call[1])).toEqual(['2026-10-08']);
      expect(result).toMatchObject({
        completed: ['2026-10-08'],
        remaining: 1,
        failures: [],
        retryAt: new Date('2026-10-09T14:40:00Z'),
      });
      expect(result?.waitingReason).toContain('等待北京时间22:40发布');
      jest.setSystemTime(new Date('2026-10-09T14:40:00Z'));
      sync.mockClear();
      const ready = await service.batch('2026-10-08', '2026-10-09', true);
      expect(sync.mock.calls.map((call) => call[1])).toEqual([
        '2026-10-09',
        '2026-10-08',
      ]);
      expect(ready?.remaining).toBe(0);
      expect(ready?.retryAt).toBeUndefined();
    } finally {
      jest.useRealTimers();
    }
  });
  it('skips only the waived popularity date and continues the other dates', async () => {
    const { service, sync } = setup('用户确认无需补齐', 0, dates, true);
    const result = await service.batch(dates[2], dates[0], true);
    expect(sync.mock.calls.map((c) => c[1])).toEqual(dates.slice(1));
    expect(result).toMatchObject({
      remaining: 0,
      failures: [],
      completed: dates.slice(1),
    });
    expect(result?.stage).toContain(`已忽略 ${dates[0]}`);
    expect(result?.retryAt).toBeUndefined();
  });
  it('an explicit hot-date fetch respects the waiver without overwriting its audit state', async () => {
    const { service, sync, manager } = setup();
    sync.mockRestore();
    manager.findOneBy = jest.fn().mockResolvedValue({ status: 'skipped' });
    await service.syncHot(manager, dates[0]);
    expect(manager.findOneBy).toHaveBeenCalledWith(SyncRunEntity, {
      task: 'ths-hot',
      tradeDate: dates[0],
      status: 'skipped',
    });
    expect(manager.query).not.toHaveBeenCalled();
  });
  it('a popularity waiver never removes the day from stock insight processing', async () => {
    const { service } = setup('用户确认无需补齐', 0, dates, true);
    const build = jest
      .spyOn(service as any, 'buildDay')
      .mockResolvedValue(undefined);
    const result = await service.batch(dates[2], dates[0], false);
    expect(build.mock.calls.map((c) => c[1])).toEqual(dates);
    expect(result?.completed).toEqual(dates);
  });
  it('continues other dates while retaining an empty-source date as incomplete', async () => {
    const { service, sync } = setup();
    const result = await service.batch(dates[2], dates[0], true);
    expect(result).toMatchObject({
      completed: dates.slice(1),
      remaining: 1,
      failures: [],
    });
    expect(sync.mock.calls.map((c) => c[1])).toEqual(dates.slice(1));
  });
  it('keeps an all-deferred job pending without requesting or fabricating a snapshot', async () => {
    const { service, sync } = setup('数据源返回空快照', 0, [dates[0]]);
    const result = await service.batch(dates[0], dates[0], true);
    expect(sync).not.toHaveBeenCalled();
    expect(result?.completed).toEqual([]);
    expect(result?.remaining).toBe(1);
    expect(result?.failures).toEqual([]);
    expect(result?.waitingReason).toContain('源端冷却');
    expect(result?.retryAt?.getTime()).toBeGreaterThan(
      Date.now() + 23 * 60 * 60 * 1000,
    );
  });
  it.each([
    ['数据源返回空快照', 24 * 60 * 60 * 1000],
    ['network timeout', 0],
  ])(
    'retries an expired gap or a different failure: %s',
    async (error, age) => {
      const { service, sync } = setup(error, age, [dates[0]]);
      const result = await service.batch(dates[0], dates[0], true);
      expect(sync).toHaveBeenCalledTimes(1);
      expect(result).toMatchObject({
        completed: [dates[0]],
        remaining: 0,
        failures: [],
      });
    },
  );

  it('other completed dates leave a source gap waiting until its original expiry', async () => {
    const { service, sync } = setup('数据源返回空快照', 12 * 60 * 60 * 1000);
    const result = await service.batch(dates[2], dates[0], true);
    expect(result).toMatchObject({
      completed: dates.slice(1),
      remaining: 1,
      failures: [],
    });
    expect(result?.retryAt?.getTime()).toBeGreaterThan(
      Date.now() + 11 * 60 * 60 * 1000,
    );
    expect(result?.retryAt?.getTime()).toBeLessThanOrEqual(
      Date.now() + 12 * 60 * 60 * 1000,
    );
    expect(sync).toHaveBeenCalledTimes(2);
  });

  it('a real failure beside a deferred gap still consumes a normal retry', async () => {
    const { service, sync } = setup();
    sync.mockRejectedValue(new Error('network timeout'));
    const result = await service.batch(dates[2], dates[0], true);
    expect(result?.failures).toHaveLength(2);
    expect(result?.retryAt).toBeUndefined();
  });

  it('remaining actionable dates continue in batches before entering source cooldown', async () => {
    const other = ['2020-09-25', '2020-09-24'];
    const { service } = setup('数据源返回空快照', 0, [...dates, ...other]);
    const result = await service.batch(other[1], dates[0], true);
    expect(result).toMatchObject({
      completed: [...dates.slice(1), other[0]],
      remaining: 2,
      failures: [],
    });
    expect(result?.retryAt).toBeUndefined();
  });
});
