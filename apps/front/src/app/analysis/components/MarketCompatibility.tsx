'use client';

import Loading from '@/components/Loading';

import { Alert } from 'antd';
import { usePathname } from 'next/navigation';
import ReviewMarketNavigation from '../../review/ReviewMarketNavigation';
import { useMarket } from './MarketContext';

/** 新数据发布之前保留原有查询能力，不能让新增数据集阻断已有页面。 */
export default function MarketCompatibility({
  legacy, children,
}: { legacy: React.ReactElement; children: React.ReactElement }) {
  const { status, error } = useMarket();
  if (status?.latestDate) return children;
  if (!status && !error) return <Loading height="100dvh" />;
  return legacy;
}

export function LegacyNotice() {
  const { date, scope } = useMarket();
  const path = usePathname().replace(/\/$/, '');
  return (
    <>
      <ReviewMarketNavigation path={path} date={date} scope={scope} />
      <Alert
        className="mb-16"
        type="info"
        showIcon
        message="分市场统计正在同步，当前展示已取得的市场数据。"
      />
    </>
  );
}
