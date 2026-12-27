import { isValidLimit } from '@/modules/source/limit/limit-quality';
import { Injectable } from '@nestjs/common';
import * as dayjs from 'dayjs';
import { camelCase, keyBy } from 'lodash';
import { TushareService, ITushareData } from '@/shared/tushare/tushare.service';
import { mixinDailyParams } from '@/utils';
import { DailyEntity } from '../source/daily/daily.entity';
import { LimitEntity } from '../source/limit/limit.entity';
import { StockEntity } from '../source/stock/stock.entity';
import { TradeCalEntity } from '../source/trade-cal/trade-cal.entity';
import { ActiveFundsEntity } from '../source/active-funds/active-funds.entity';
import { normalizeDate } from './sync.utils';

export function marketCoverage(
  codes: string[],
  stocks: Pick<StockEntity, 'tsCode' | 'listDate'>[],
  date: string,
) {
  return ['.SH', '.SZ', '.BJ'].every(
    (exchange) =>
      stocks.filter((s) => s.tsCode.endsWith(exchange) && s.listDate <= date)
        .length < 20 || codes.some((code) => code.endsWith(exchange)),
  );
}

// 接口字段变化、空快照与错误码必须在任何删除操作之前被发现。
export function readSnapshot(
  response: IBaseRes<ITushareData>,
  required: string[],
  allowEmpty = false,
): Record<string, any>[] {
  const { code, data } = response;
  if (
    code !== 0 ||
    !data ||
    !Array.isArray(data.fields) ||
    !Array.isArray(data.items)
  ) {
    throw new Error(`数据源响应失败: ${response.message || code}`);
  }
  const keys = data.fields.map((field) => camelCase(field));
  if (new Set(keys).size !== keys.length || keys.some((key) => !key))
    throw new Error('数据源字段重复或无效');
  if (required.some((field) => !data.fields.includes(field)))
    throw new Error('数据源缺少必需字段');
  if (!allowEmpty && !data.items.length) throw new Error('数据源返回空快照');
  return data.items.map((values) => {
    if (!Array.isArray(values) || values.length !== data.fields.length)
      throw new Error('数据源行结构异常');
    const row = Object.fromEntries(
      keys.map((key, index) => [key, values[index]]),
    );
    if (
      required.some(
        (field) =>
          row[camelCase(field)] == null ||
          String(row[camelCase(field)]).trim() === '',
      )
    )
      throw new Error('数据源必需字段为空');
    return row;
  });
}

export function validBar(row: Record<string, unknown>) {
  const [open, high, low, close, pre, vol, amount] = [
    'open',
    'high',
    'low',
    'close',
    'preClose',
    'vol',
    'amount',
  ].map((k) => Number(row[k]));
  return (
    [open, high, low, close, pre, vol, amount].every(Number.isFinite) &&
    low > 0 &&
    pre > 0 &&
    low <= Math.min(open, close) &&
    high >= Math.max(open, close) &&
    vol >= 0 &&
    amount >= 0
  );
}

function uniqueRows(
  rows: Record<string, any>[],
  key: (row: Record<string, any>) => string,
) {
  if (new Set(rows.map(key)).size !== rows.length)
    throw new Error('数据源包含重复业务键');
}

function normalizeSourceDate(value: string): string {
  const input = String(value);
  return normalizeDate(
    /^\d{8}$/.test(input)
      ? `${input.slice(0, 4)}-${input.slice(4, 6)}-${input.slice(6, 8)}`
      : input,
  );
}

function dateRows(rows: Record<string, any>[], date: string) {
  rows.forEach((row) => {
    // eslint-disable-next-line no-param-reassign
    row.tradeDate = normalizeSourceDate(row.tradeDate);
    if (row.tradeDate !== date) throw new Error('数据源交易日期不匹配');
  });
}

@Injectable()
export class SyncSourceService {
  constructor(private readonly tushare: TushareService) {}

  async calendar(year: number): Promise<TradeCalEntity[]> {
    const rows = readSnapshot(await this.tushare.getTradeCal(`${year + 1}`), [
      'cal_date',
      'is_open',
      'pretrade_date',
    ]);
    const normalized = rows.map((row) => ({
      calDate: normalizeSourceDate(row.calDate),
      isOpen: Number(row.isOpen),
      preTradeDate: normalizeSourceDate(row.pretradeDate),
    }));
    uniqueRows(normalized, (row) => row.calDate);
    if (normalized.some((row) => ![0, 1].includes(row.isOpen)))
      throw new Error('交易日历状态异常');
    // 校验整个日历连续，避免分页/截断数据替换原表。
    const sorted = normalized.sort((a, b) =>
      a.calDate.localeCompare(b.calDate),
    );
    if (
      sorted[0]?.calDate !== '2020-01-01' ||
      sorted[sorted.length - 1]?.calDate < `${year}-12-31` ||
      sorted.some(
        (row, index) =>
          index > 0 &&
          dayjs(sorted[index - 1].calDate)
            .add(1, 'day')
            .format('YYYY-MM-DD') !== row.calDate,
      )
    ) {
      throw new Error('交易日历不完整');
    }
    let previous = sorted[0].preTradeDate;
    sorted.forEach((row) => {
      if (row.preTradeDate !== previous || previous >= row.calDate)
        throw new Error('交易日历前置交易日不连续');
      if (row.isOpen) previous = row.calDate;
    });
    return normalized as TradeCalEntity[];
  }

  async stocks(): Promise<StockEntity[]> {
    const rows = readSnapshot(await this.tushare.getStockBasic(), [
      'ts_code',
      'symbol',
      'name',
      'list_date',
    ]);
    uniqueRows(rows, (row) => row.tsCode);
    if (
      rows.some(
        (row) =>
          !/^\d{6}\.(SH|SZ|BJ)$/.test(row.tsCode) ||
          row.tsCode.slice(0, 6) !== String(row.symbol),
      )
    )
      throw new Error('股票代码和证券代码不一致');
    return rows.map((row) => ({
      ...row,
      area: row.area || '',
      industry: row.industry || '',
      cnspell: row.cnspell || '',
      market: row.market || '',
      listDate: normalizeSourceDate(row.listDate),
      delistDate: row.delistDate ? normalizeSourceDate(row.delistDate) : null,
    })) as StockEntity[];
  }

  async activeFunds(): Promise<ActiveFundsEntity[]> {
    const rows = readSnapshot(await this.tushare.getActiveFunds(), ['name']);
    uniqueRows(rows, (row) => row.name);
    return rows as ActiveFundsEntity[];
  }

  async daily(date: string, stocks: StockEntity[]): Promise<DailyEntity[]> {
    const apiDate = date.replace(/-/g, '');
    const daily = readSnapshot(await this.tushare.getDaily(apiDate), [
      'ts_code',
      'trade_date',
      'open',
      'high',
      'low',
      'close',
      'pre_close',
      'change',
      'pct_chg',
      'vol',
      'amount',
    ]);
    const limits = readSnapshot(await this.tushare.getDailyLimit(apiDate), [
      'ts_code',
      'trade_date',
      'up_limit',
      'down_limit',
    ]);
    const basic = readSnapshot(await this.tushare.getDailyBasic(apiDate), [
      'ts_code',
      'trade_date',
    ]);
    [daily, limits, basic].forEach((rows) => {
      dateRows(rows, date);
      uniqueRows(rows, (row) => row.tsCode);
    });
    if (
      daily.some(
        (row) => !/^\d{6}\.(SH|SZ|BJ)$/.test(row.tsCode) || !validBar(row),
      )
    )
      throw new Error('日线代码、价格或成交数据异常');
    const stockByCode = keyBy(stocks, 'tsCode');
    if (
      !marketCoverage(
        daily.map((r) => r.tsCode),
        stocks,
        date,
      )
    )
      throw new Error('沪深京交易所覆盖不完整，等待补齐');
    const dailyCodes = new Set(daily.map((row) => row.tsCode));
    const basicCodes = new Set(basic.map((row) => row.tsCode));
    // stk_limit includes B shares, while daily/daily_basic cover A shares.
    // Some upstream limit rows label Shanghai 900xxx B shares as .BJ.
    // Exclude limit-only B shares and fund prefixes absent from the stock catalog;
    // unknown A shares and every code carrying quote/basic evidence still
    // go through the strict missing-quote and suspension checks below.
    const stockLimits = limits.filter(
      (row) =>
        !/^(20\d{4}\.SZ|900\d{3}\.(SH|BJ)|1\d{5}\.SZ|5\d{5}\.SH)$/.test(
          row.tsCode,
        ) ||
        stockByCode[row.tsCode] ||
        dailyCodes.has(row.tsCode) ||
        basicCodes.has(row.tsCode),
    );
    const rows = mixinDailyParams(daily, stockLimits, basic);
    if (!rows.length) throw new Error('合并后的日线数据为空');
    const missingQuotes = rows.filter((row) => !dailyCodes.has(row.tsCode));
    if (missingQuotes.length) {
      // daily omits suspended stocks, but an incomplete feed looks identical.
      // Only affirmative full-day suspension evidence permits a missing quote.
      // https://tushare.pro/document/2?doc_id=214
      const response = await this.tushare.queryData(
        'suspend_d',
        { trade_date: apiDate },
        'ts_code,trade_date,suspend_type,suspend_timing',
        5000,
      );
      if (!response.data?.fields?.includes('suspend_timing'))
        throw new Error('停牌来源缺少全天停牌核验字段，保留原行情');
      const suspensions = readSnapshot(
        response,
        ['ts_code', 'trade_date', 'suspend_type'],
        true,
      );
      dateRows(suspensions, date);
      const fullDay = new Set<string>();
      const intradayOrResumed = new Set<string>();
      suspensions.forEach((row) => {
        if (row.suspendType === 'S' && !String(row.suspendTiming ?? '').trim())
          fullDay.add(row.tsCode);
        else intradayOrResumed.add(row.tsCode);
      });
      const unexplained = missingQuotes.filter(
        (row) => !fullDay.has(row.tsCode) || intradayOrResumed.has(row.tsCode),
      );
      if (unexplained.length)
        throw new Error(
          `日线缺少 ${unexplained.length} 只股票行情且未确认全天停牌，保留原数据并等待补齐`,
        );
    }
    const limitCodes = new Set(limits.map((row) => row.tsCode));
    if (
      daily.some(
        (row) => !basicCodes.has(row.tsCode) || !limitCodes.has(row.tsCode),
      )
    )
      throw new Error('日线关联接口数据不完整');
    const optionalNumericFields = [
      'turnoverRate',
      'turnoverRateF',
      'volumeRatio',
      'pe',
      'peTtm',
      'pb',
      'ps',
      'psTtm',
      'dvRatio',
      'dvTtm',
      'totalShare',
      'floatShare',
      'freeShare',
      'totalMv',
      'circMv',
    ];
    const requiredNumericFields = [
      'open',
      'high',
      'low',
      'close',
      'preClose',
      'change',
      'pctChg',
      'vol',
      'amount',
    ];
    return rows.map((row) => {
      const normalized = { ...row, name: stockByCode[row.tsCode]?.name || '' };
      optionalNumericFields.forEach((field) => {
        normalized[field] =
          row[field] == null || row[field] === '' ? null : row[field];
      });
      // Missing quotes have been verified as full-day suspensions above.
      requiredNumericFields.forEach((field) => {
        normalized[field] = row[field] ?? 0;
      });
      if (
        ['upLimit', 'downLimit', ...requiredNumericFields].some(
          (field) => !Number.isFinite(Number(normalized[field])),
        ) ||
        optionalNumericFields.some(
          (field) =>
            normalized[field] !== null &&
            !Number.isFinite(Number(normalized[field])),
        )
      )
        throw new Error('日线包含无效数值');
      return normalized;
    }) as DailyEntity[];
  }

  async limits(date: string): Promise<LimitEntity[]> {
    const rows = readSnapshot(
      await this.tushare.getLimitList(date.replace(/-/g, '')),
      ['ts_code', 'trade_date', 'name', 'limit'],
      true,
    );
    dateRows(rows, date);
    uniqueRows(rows, (row) => `${row.tsCode}:${row.limit}`);
    if (rows.some((row) => !['U', 'D', 'Z'].includes(row.limit)))
      throw new Error('涨跌停类型异常');
    return (rows as LimitEntity[]).filter(isValidLimit);
  }
}
