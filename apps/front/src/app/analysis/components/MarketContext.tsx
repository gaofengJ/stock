'use client';

import { updatePageQuery } from '@/utils/update-page-query';
import { errorMessage } from '@/api/errors';
import {
  createContext, useContext, useEffect, useMemo, useState,
} from 'react';
import { usePathname, useSearchParams } from 'next/navigation';
import { marketRequest, MarketScope, MarketStatus } from '@/api/market';
import { validDate } from '../../review/review-interactions';
import {
  defaultSelection, linkedSelection, marketHref, reviewFilters, Selection,
} from './market-navigation';

interface MarketSelection {
  date: string; selectedDate: string; scope: MarketScope; days: number; status: MarketStatus | null; error: string;
  marketLink: (path: string, extra?: Record<string, string>) => string;
  retry: () => void;
  select: (value: { date?: string; scope?: MarketScope; days?: number }) => void;
}
const Context = createContext<MarketSelection | null>(null);
export function MarketProvider({ children }: { children: React.ReactNode }) {
  const path = usePathname();
  const query = useSearchParams().toString();
  const [selections, setSelections] = useState<Record<string, Selection & { query?: string }>>({});
  const reviewDate = new URLSearchParams(query).get('fromReview') || '';
  const fromReview = validDate(reviewDate);
  const saved = selections[path] || defaultSelection;
  const limitsPage = path.replace(/\/$/, '') === '/analysis/limits';
  const selection = useMemo(() => {
    if (limitsPage) return { ...defaultSelection, ...linkedSelection(query), days: saved.days };
    if (query && (!('query' in saved) || saved.query !== query)) return { ...saved, ...linkedSelection(query), query };
    return saved;
  }, [limitsPage, query, saved]);
  useEffect(() => {
    if (query) {
      setSelections((old) => ({
        ...old,
        [path]: { ...(old[path] || defaultSelection), ...linkedSelection(query), query },
      }));
    }
  }, [path, query]);
  const [status, setStatus] = useState<MarketStatus | null>(null);
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let active = true;
    const refresh = async () => {
      try {
        const { data } = await marketRequest<MarketStatus>('status');
        if (!active) return;
        setStatus(data); setError('');
      } catch (e) { if (active) setError(errorMessage(e, '同步状态加载失败')); }
    };
    refresh();
    const timer = setInterval(() => { if (!document.hidden) refresh(); }, 60000);
    return () => { active = false; clearInterval(timer); };
  }, [attempt]);
  const value = useMemo(() => ({
    ...selection,
    ...(new URLSearchParams(query).get('reviewCapture') === '1' ? { days: 60 } : {}),
    date: selection.date || status?.latestDate || '',
    selectedDate: selection.date,
    status,
    error,
    marketLink: (target: string, extra: Record<string, string> = {}) => marketHref(
      target,
      { date: selection.date || status?.latestDate || '', scope: selection.scope },
      fromReview ? { fromReview: reviewDate, ...reviewFilters(new URLSearchParams(query)), ...extra } : extra,
    ),
    retry: () => setAttempt((v) => v + 1),
    select: (change: Partial<Selection>) => {
      if ((limitsPage || fromReview) && (change.date || change.scope)) {
        updatePageQuery({ date: change.date || selection.date || status?.latestDate || undefined, scope: change.scope || selection.scope });
      }
      setSelections((old) => ({ ...old, [path]: { ...selection, ...change } }));
    },
  }), [selection, status, error, path, query, limitsPage, fromReview, reviewDate]);
  return <Context.Provider value={value}>{children}</Context.Provider>;
}
export function useMarket() {
  const value = useContext(Context);
  if (!value) throw new Error('市场数据尚未初始化，请刷新页面后重试');
  return value;
}
