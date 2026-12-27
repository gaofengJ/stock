import { StrategyService } from './strategy.service';
import { TREND_DEFAULTS } from './trend-rules';

describe('standard signal prefilter', () => {
  const query = {
    ...TREND_DEFAULTS,
    date: '2026-09-30',
    strategyType: 'fiveMaUp',
    includeLabels: false,
  } as any;
  function setup() {
    const trends: any = {
      list: jest.fn().mockResolvedValue([{ tsCode: '000001.SZ' }]),
    };
    const insights: any = {
      standardCandidates: jest.fn().mockResolvedValue(['000001.SZ']),
    };
    const service = new StrategyService(
      null as any,
      null as any,
      undefined,
      trends,
      undefined,
      undefined,
      insights,
    );
    return { service, trends, insights };
  }
  it('uses only complete current closing quotes for the compact review', async () => {
    const hits = [{ code: '000001.SZ', keys: ['fiveMaUp', 'volumeBreakout'] }];
    const quotes = new Map([
      ['000001.SZ', { tsCode: '000001.SZ', name: '样本', close: 8 }],
    ]);
    const insights = { standardSignals: jest.fn().mockResolvedValue(hits) };
    const reads = { reviewQuotes: jest.fn().mockResolvedValue(quotes) };
    const service = new StrategyService(
      null as any,
      null as any,
      undefined,
      undefined,
      undefined,
      reads as any,
      insights as any,
    );
    const load = () =>
      service.publishedReview(query.date, [
        'fiveMaUp',
        'volumeBreakout',
        'breakoutPullback',
      ]);
    const result = await load();
    expect(result?.get('fiveMaUp')).toEqual([...quotes.values()]);
    expect(result?.get('volumeBreakout')).toEqual([...quotes.values()]);
    expect(result?.get('breakoutPullback')).toEqual([]);
    insights.standardSignals
      .mockResolvedValueOnce(hits)
      .mockResolvedValueOnce(undefined);
    expect(await load()).toBeUndefined();
    reads.reviewQuotes.mockResolvedValueOnce(new Map());
    expect(await load()).toBeUndefined();
  });
  it('shares default history across all review trends and rechecks the union of codes', async () => {
    const { service, trends, insights } = setup();
    trends.history = jest.fn().mockResolvedValue({
      items: [{ key: 'fiveMaUp', rows: [{ tsCode: '000001.SZ' }] }],
    });
    const result = await service.reviewTrends(query.date);
    expect(trends.history).toHaveBeenCalledTimes(1);
    expect(trends.history).toHaveBeenCalledWith(
      [query.date],
      ['volumeBreakout', 'breakoutPullback', 'fiveMaUp'],
      TREND_DEFAULTS,
      ['000001.SZ'],
      true,
    );
    expect(result.get('fiveMaUp')).toEqual([{ tsCode: '000001.SZ' }]);
    insights.standardCandidates
      .mockResolvedValueOnce(['000001.SZ'])
      .mockResolvedValueOnce(undefined);
    await service.reviewTrends(query.date);
    expect(trends.history.mock.calls[2][3]).toBeUndefined();
  });
  it('keeps the trend evaluator authoritative and rechecks publication after calculating', async () => {
    const { service, trends, insights } = setup();
    const rows = await service.list(query);
    expect(rows).toEqual([
      { tsCode: '000001.SZ', industry: '', industries: [], topics: [] },
    ]);
    expect(trends.list).toHaveBeenCalledTimes(1);
    expect(trends.list.mock.calls[0][3]).toEqual(['000001.SZ']);
    expect(insights.standardCandidates).toHaveBeenCalledTimes(2);
  });
  it('recomputes the full universe when the snapshot becomes invalid during the request', async () => {
    const { service, trends, insights } = setup();
    insights.standardCandidates
      .mockResolvedValueOnce(['000001.SZ'])
      .mockResolvedValueOnce(undefined);
    trends.list
      .mockResolvedValueOnce([{ tsCode: '000001.SZ' }])
      .mockResolvedValueOnce([{ tsCode: '000002.SZ' }]);
    expect(await service.list(query)).toEqual([
      { tsCode: '000002.SZ', industry: '', industries: [], topics: [] },
    ]);
    expect(trends.list.mock.calls[1]).toHaveLength(3);
  });
  it('falls back to the full universe when standard signals are unavailable', async () => {
    const { service, trends, insights } = setup();
    insights.standardCandidates.mockResolvedValue(undefined);
    await service.list(query);
    expect(trends.list.mock.calls[0][3]).toBeUndefined();
    expect(insights.standardCandidates).toHaveBeenCalledTimes(1);
  });
});
