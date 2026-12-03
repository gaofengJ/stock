'use client';

import Link from '@/components/Interaction';
import { useSearchParams } from 'next/navigation';
import { Space } from 'antd';
import { useEffect } from 'react';
import { useAccount } from '@/auth/Boundary';
import { allowedPath } from '@/auth/client';
import type { MarketScope } from '@/api/market';
import { marketHref, reviewFilters } from '../analysis/components/market-navigation';
import { validDate } from './review-interactions';

const pages = [
  { path: '/analysis/overview', label: '大盘概览' },
  { path: '/analysis/senti', label: '市场情绪' },
  { path: '/analysis/limits', label: '涨停复盘' },
];

export default function ReviewMarketNavigation({ date, path, scope = 'all' }: { date: string; path?: string; scope?: MarketScope }) {
  const query = useSearchParams();
  const { user } = useAccount();
  const reviewDate = path ? query.get('fromReview') || '' : date;
  useEffect(() => {
    if (!path && window.location.hash === '#review-market') {
      document.getElementById('review-market')?.scrollIntoView({ block: 'start' });
    }
  }, [date, path]);
  if (!validDate(reviewDate) || !allowedPath(user, '/review')) return null;
  const available = pages.filter((item) => allowedPath(user, item.path));
  const index = available.findIndex((item) => item.path === path);
  const next = !path || index >= 0 ? available[index + 1] : undefined;
  const filters = reviewFilters(query);
  const back = `/review/?${new URLSearchParams({ date: reviewDate, ...filters })}#review-market`;
  const forward = next && (
    <Link href={marketHref(next.path, { date: date || reviewDate, scope }, { fromReview: reviewDate, ...filters })}>
      {`${path ? '继续看' : '查看'}${next.label}`}
    </Link>
  );
  if (!path) return forward || null;
  return (
    <nav aria-label="复盘数据导航" className="mb-16">
      <Space wrap size="large">
        <Link href={back}>{`返回 ${reviewDate} 复盘`}</Link>
        {forward}
      </Space>
    </nav>
  );
}
