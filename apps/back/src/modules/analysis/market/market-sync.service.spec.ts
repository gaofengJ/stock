import { MarketSyncService } from './market-sync.service';
import { SyncRunEntity } from '../../daily-task/sync-run.entity';
import { SyncDependencyNotReadyError } from '../../daily-task/sync.utils';
import { IncompleteFactorSnapshotError } from '../../strategy/trend-errors';

describe('sync stage dependency waits', () => {
  it.each([
    [new SyncDependencyNotReadyError('等待完整复权历史'), 'pending', 2],
    [
      new IncompleteFactorSnapshotError([
        { code: '002142.SZ', date: '2026-10-15' },
      ]),
      'pending',
      2,
    ],
    [new Error('network timeout'), 'failed', undefined],
  ])(
    'records %s without confusing waiting with execution failure',
    async (error, status, attempts) => {
      const manager: any = {
        findOneBy: jest
          .fn()
          .mockResolvedValue({ id: 1, status: 'pending', attempts: 2 }),
        save: jest.fn().mockResolvedValue({ id: 1 }),
        update: jest.fn(),
      };
      const service = new MarketSyncService({} as any, {} as any, {} as any);
      await expect(
        service.stage(manager, 'stock-insight', '2026-10-16', async () => {
          throw error;
        }),
      ).rejects.toBe(error);
      const update = manager.update.mock.calls[0];
      expect(update.slice(0, 2)).toEqual([SyncRunEntity, 1]);
      expect(update[2]).toMatchObject({ status, error: error.message });
      expect(update[2].attempts).toBe(attempts);
    },
  );
});

describe('指数快照与自动补缺', () => {
  const serviceFor = (source: any) =>
    new MarketSyncService({} as any, source, {} as any);
  it.each([
    ['20261224', 10, 1, '日期越界'],
    ['20261225', 8, 1, '无效数值'],
    ['20261225', 10, -1, '无效数值'],
  ])(
    '单日请求不得覆写其他日或发布非法数据 %#',
    async (date, high, vol, message) => {
      const row = ['000001.SH', '20261225', 10, 9, 10, 9, 9, 11, 10, 1];
      const source = {
        queryData: jest.fn().mockResolvedValue({
          code: 0,
          data: {
            fields: [
              'ts_code',
              'trade_date',
              'close',
              'open',
              'high',
              'low',
              'pre_close',
              'pct_chg',
              'amount',
              'vol',
            ],
            items:
              date === '20261225'
                ? [[...row.slice(0, 4), high, ...row.slice(5, 9), vol]]
                : [row, [row[0], date, ...row.slice(2)]],
          },
        }),
      };
      const manager: any = {
        findOneBy: async () => null,
        save: async () => ({ id: 1 }),
        update: jest.fn(),
        findBy: async () => [],
        countBy: async () => 1,
        transaction: jest.fn(),
      };
      await expect(
        serviceFor(source).indexes(manager, '2026-12-25'),
      ).rejects.toThrow(message);
      expect(manager.transaction).not.toHaveBeenCalled();
    },
  );
  it('同范围失败冷却后自动重新排队，检查无缺口时不创建空任务', async () => {
    const job = {
      status: 'failed',
      updatedAt: new Date(),
      endDate: '2026-12-25',
      error: '临时错误',
    };
    const query = jest.fn().mockResolvedValueOnce([job]);
    const service = serviceFor({});
    await service.enqueueBackfill({ query } as any, job.endDate);
    expect(query).toHaveBeenCalledTimes(1);
    const expired = { ...job, updatedAt: new Date(Date.now() - 25 * 3600000) };
    query.mockResolvedValueOnce([expired]).mockResolvedValueOnce([]);
    await service.enqueueBackfill({ query } as any, job.endDate);
    expect(query).toHaveBeenCalledTimes(3);
    query
      .mockResolvedValueOnce([expired])
      .mockResolvedValueOnce([{ calDate: job.endDate }]);
    await service.enqueueBackfill({ query } as any, job.endDate);
    expect(query).toHaveBeenLastCalledWith(
      expect.stringContaining('INSERT INTO t_admin_job'),
      ['2024-12-25', job.endDate],
    );
  });
});
