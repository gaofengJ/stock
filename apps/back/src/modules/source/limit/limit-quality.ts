import type { LimitEntity } from './limit.entity';

type LimitQuote = Pick<LimitEntity, 'limit'> &
  Partial<Pick<LimitEntity, 'pctChg' | 'amount'>>;

// 部分无成交的占位记录被数据源标成了涨停。保留缺少成交额的旧数据。
export function isValidLimit(row: LimitQuote) {
  return !(
    row.limit === 'U' &&
    Number(row.pctChg) <= -100 &&
    row.amount != null &&
    Number(row.amount) === 0
  );
}
