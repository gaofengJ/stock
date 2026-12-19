import { isLive } from './pulse.service';
import { positions, minute } from './pulse-history';
import {
  parsePool,
  parseQuotes,
  parseBoards,
  parseThs,
  parseTdx,
  parseCls,
  verifiedFeed,
} from './pulse-source';

describe('多平台行情来源', () => {
  it('校验交易日、截断与重复代码，按来源单位归一化', () => {
    const day = '20241220';
    const item = {
      c: '600001',
      n: '测试',
      p: 12340,
      zdp: 10,
      fund: 0,
      fbt: 92500,
      lbt: 150000,
      zbc: 0,
      lbc: 1,
      zttj: { ct: 2, days: 4 },
    };
    const response = (tc: number, pool = [item]) => ({
      rc: 0,
      data: { qdate: Number(day), tc, pool },
    });
    expect(parsePool(response(1), 'U', day)[0]).toMatchObject({
      tsCode: '600001.SH',
      close: '12.34',
      firstTime: '09:25:00',
      lastTime: '15:00:00',
      fdAmount: '0',
      floatMv: null,
      upStat: '2/4',
      openTimes: 0,
    });
    expect(parsePool(response(0, []), 'Z', day)).toEqual([]);
    expect(() => parsePool(response(1), 'D', '20241219')).toThrow();
    expect(() => parsePool(response(2), 'U', day)).toThrow();
    expect(() => parsePool(response(2, [item, item]), 'U', day)).toThrow();
    expect(() =>
      parsePool(response(1, [{ ...item, c: '399001' }]), 'U', day),
    ).toThrow();
  });
  it('同花顺个股和概念分别解析，分榜名次必须连续', () => {
    const list = [
      {
        code: '002001',
        name: '样本',
        order: 1,
        rise_and_fall: '-',
        tag: { concept_tag: ['科技'] },
      },
    ];
    const rows = parseThs(
      { status_code: 0, data: { stock_list: list } },
      false,
    );
    expect(rows[0]).toMatchObject({
      code: '002001.SZ',
      pct: null,
      tags: ['科技'],
    });
    const plates = parseThs(
      {
        status_code: 0,
        data: {
          plate_list: [{ ...list[0], code: '885001', hot_tag: '连续3天' }],
        },
      },
      true,
    );
    expect(plates[0].label).toBe('连续3天');
    expect(() => verifiedFeed('hour', rows)).toThrow();
    expect(() => verifiedFeed('snow', [{ ...rows[0], rank: 2 }])).toThrow();
    expect(() =>
      verifiedFeed('snow', [...rows, { ...rows[0], rank: 2 }]),
    ).toThrow();
    expect(
      positions([verifiedFeed('snow', rows), verifiedFeed('concept', plates)]),
    ).toEqual({ snow: ['002001.SZ'] });
  });
  it('通达信按字段名读取、财联社按返回顺序读取，涨幅保留百分点', () => {
    expect(
      parseTdx([
        [0, '', 1],
        ['sec_code', 'stock_name', 'ranking', 'chg'],
        [],
        ['920001', '测试', '1', '-1.2'],
      ])[0],
    ).toMatchObject({ code: '920001.BJ', pct: -1.2, rank: 1 });
    expect(
      parseCls({
        errno: 0,
        data: [
          { stock: { StockID: 'sh600001', name: '测试', RiseRange: '0.14' } },
        ],
      })[0],
    ).toMatchObject({ code: '600001.SH', pct: 0.14, rank: 1 });
  });
  it('备用行情的日期必须吻合，过滤无效板块', () => {
    const raw = Array(33).fill('');
    raw[1] = '测试';
    raw[2] = '000001';
    raw[30] = '20241220150000';
    raw[32] = '9.9';
    const quote = (date: string) =>
      parseQuotes(raw.join('~'), date, ['000001.SZ']).get('000001.SZ');
    expect(quote('2024-12-20')?.pct).toBe(9.9);
    expect(quote('2024-12-19')?.pct).toBeNull();
    const rows = parseBoards({
      rc: 0,
      data: {
        total: 3,
        diff: [
          { f12: 'BK11', f3: 43, f14: '昨日连板' },
          { f12: 'BK12', f3: '-', f14: '板块甲' },
          { f12: 'BK13', f3: -78, f14: '板块乙' },
        ],
      },
    });
    expect(rows).toEqual([{ code: 'BK13', name: '板块乙', pct: -0.78 }]);
  });
  it('盘中刷新使用上海时区并避开午休', () => {
    expect(minute(new Date('2024-12-20T01:15:00Z'))).toBe(555);
    expect([554, 555, 690, 691, 779, 780, 905, 906].map(isLive)).toEqual([
      false,
      true,
      true,
      false,
      false,
      true,
      true,
      false,
    ]);
  });
});
