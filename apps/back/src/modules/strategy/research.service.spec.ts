import {
  FrozenDay,
  overview,
  RESEARCH_IDS,
  VERSION,
  ResearchService,
} from './research.service';

function record(date: string): FrozenDay {
  return {
    date,
    version: VERSION,
    width: 48,
    sentiment: true,
    picks: Object.fromEntries(
      RESEARCH_IDS.map((id) => [id, [['600000.SH'], []]]),
    ),
  };
}

describe('research watch', () => {
  it('never counts late records, immature returns or missing days as zero', () => {
    const first = record('2026-12-28');
    const a = { hits: 1, matched: 1, mature: 1, excess: 2.5, mean: 3, loss: 0 };
    const b = {
      hits: 0,
      matched: 0,
      mature: 0,
      excess: null,
      mean: null,
      loss: 0,
    };
    first.outcome = {
      through: '2027-01-05',
      metrics: Object.fromEntries(RESEARCH_IDS.map((id) => [id, [a, b]])),
    };
    const x = overview([
      record('2026-12-25'),
      first,
      record('2026-12-29'),
      { ...record('2026-12-30'), late: true },
    ]);
    expect(RESEARCH_IDS).toHaveLength(12);
    expect(x.sessions).toBe(2);
    expect(x.ranges[60].gapThreeUp[0]).toMatchObject({
      hits: 2,
      mature: 1,
      excess: 2.5,
      pending: 1,
      missing: 0,
    });
    expect(x.ranges[0].gapThreeUp[1].excess).toBeNull();
    expect(x.months).toHaveLength(1);
  });
  it('never returns raw symbols to the page', async () => {
    const db = {
      query: jest
        .fn()
        .mockResolvedValue([
          { day: '2026-12-28', record: record('2026-12-28') },
        ]),
    };
    expect(
      JSON.stringify(await new ResearchService(db as any).report()),
    ).not.toContain('600000.SH');
  });
});
