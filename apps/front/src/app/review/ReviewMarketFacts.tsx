'use client';

import {
  memo, useEffect, useState,
} from 'react';
import {
  Alert, Button, Grid, Segmented, Skeleton,
} from 'antd';
import { marketRequest, MarketSeries, MarketStats } from '@/api/market';
import type { SectorBoard } from '@/api/sectors';
import { allowedPath } from '@/auth/client';
import { useAccount } from '@/auth/Boundary';
import { changeClass, numberText } from '@/utils/format';
import { chartColors, quoteColors } from '@/colors';
import CChart from '@/components/CChart';
import { StockLink } from '@/components/StockActions';
import ReviewMarketNavigation from './ReviewMarketNavigation';
import type { BriefFacts } from './ReviewBrief';
import type { ThemeBoard } from '../analysis/limits/theme-review.types';
import { ThemeResult, themeProgress, watchThemes } from './review-themes';

type Cite = (field: 'marketJudgment' | 'themes', text: string) => void;
type Snapshot = { date: string | null; market: MarketStats | null };
const pct = (n: number | null) => (n == null ? '—' : `${numberText(n, 2, true)}%`);

function useFacts<T extends { date: string | null }>(date: string, source: string) {
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState<{ key: string; data?: T }>();
  const key = JSON.stringify([date, source, attempt]);
  useEffect(() => {
    const abort = new AbortController();
    const params = source === 'sectors' ? {
      date, scope: 'all', kind: 'I', period: 20,
    } : { date, scope: 'all' };
    marketRequest<T>(source, params, { signal: abort.signal, autoShowError: false }).then(({ data }) => {
      if (!abort.signal.aborted) setResult({ key, data: data?.date === date ? data : undefined });
    }).catch(() => { if (!abort.signal.aborted) setResult({ key }); });
    return () => abort.abort();
  }, [date, source, key]);
  const data = key === result?.key ? result.data : undefined;
  const fallback = key !== result?.key ? <Skeleton active paragraph={{ rows: 2 }} /> : (
    <Alert type="info" message="所选日期的数据暂缺，仍可编辑笔记" action={<Button size="small" onClick={() => setAttempt((n) => n + 1)}>重试</Button>} />
  );
  return { data, fallback, pending: key !== result?.key };
}

function useThemes(date: string, enabled: boolean) {
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState<ThemeResult & { key: string }>();
  const key = `${date}:${attempt}`;
  useEffect(() => {
    if (!enabled) return undefined;
    const read = async (signal: AbortSignal) => {
      const response = await marketRequest<ThemeBoard>('theme-review', { date, scope: 'all' }, {
        signal, timeout: 15000, autoShowError: false,
      });
      return response.data;
    };
    return watchThemes(date, read, (value) => setResult({ ...value, key }));
  }, [date, key, enabled]);
  const current = enabled && result?.key === key ? result : undefined;
  const progress = themeProgress(current);
  return {
    data: current?.board,
    pending: enabled && progress.waiting,
    notice: enabled ? progress.notice : '',
    retry: progress.retry && <Button size="small" onClick={() => setAttempt((n) => n + 1)}>重新获取题材</Button>,
  };
}

function Trends({ data, view }: { data: MarketSeries; view: string }) {
  const rows = data.series?.slice(-20) || [];
  const charts: [string, string, (keyof Pick<MarketStats, 'amount' | 'limitUp' | 'limitDown' | 'broken' | 'up' | 'down'>)][] = [];
  if (view === '成交额') charts.push(['成交额（亿元）', chartColors.blue, 'amount']);
  else if (view === '涨跌') charts.push(['上涨', quoteColors.up, 'up'], ['下跌', quoteColors.down, 'down']);
  else charts.push(['涨停', quoteColors.up, 'limitUp'], ['跌停', quoteColors.down, 'limitDown'], ['炸板', chartColors.orange, 'broken']);
  if (!rows.length) return null;
  return (
    <CChart
      key={view}
      height={210}
      genOptions={() => ({
        animation: false,
        grid: {
          top: 38, bottom: 28, left: 54, right: 18,
        },
        tooltip: { trigger: 'axis', confine: true },
        legend: { top: 0 },
        xAxis: { type: 'category', data: rows.map((r) => r.date), axisLabel: { formatter: (d: string) => d.slice(5) } },
        yAxis: { type: 'value' },
        series: charts.map(([name, color, key]) => ({
          name, type: key === 'amount' ? 'bar' : 'line', showSymbol: false, barMaxWidth: 24, itemStyle: { color }, data: rows.map((r) => r.data?.[key] ?? null),
        })),
      })}
    />
  );
}

function Sectors({ date, onCite }: { date: string; onCite: Cite }) {
  const { data, fallback } = useFacts<SectorBoard>(date, 'sectors');
  const [period, setPeriod] = useState<'day' | 'five' | 'twenty'>('day');
  const rows = data?.items?.filter((r) => r[period] != null).sort((a, b) => b[period]! - a[period]!).slice(0, 8);
  return data?.items?.length ? (
    <div className="desk-ranking">
      <table>
        <thead>
          <tr>
            <th>行业</th>
            {(['day', 'five', 'twenty'] as const).map((key, i) => (
              <th key={key}><Button type="text" size="small" aria-pressed={period === key} onClick={() => setPeriod(key)}>{`${[1, 5, 20][i]}日${key === period ? ' ↓' : ''}`}</Button></th>
            ))}
            <th>操作</th>
          </tr>
        </thead>
        <tbody>
          {!rows?.length && <tr><td colSpan={5}>本周期暂无行业数据，请切换周期</td></tr>}
          {rows?.map((r) => (
            <tr key={r.code}>
              <td>{r.name}</td>
              {[r.day, r.five, r.twenty].map((value, i) => <td key={['day', 'five', 'twenty'][i]} className={changeClass(value)}>{pct(value)}</td>)}
              <td><Button size="small" type="link" aria-label={`引用${r.name}行业涨幅`} onClick={() => onCite('marketJudgment', `${r.name}行业${[r.day, r.five, r.twenty].map((v, i) => (v == null ? '' : `${[1, 5, 20][i]}日 ${pct(v)}`)).filter(Boolean).join('，')}。`)}>引用</Button></td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  ) : fallback;
}

function ReviewMarketFacts({ date, onCite, onBrief }: { date: string; onCite: Cite; onBrief?: (data: BriefFacts) => void }) {
  const { user } = useAccount();
  const small = Grid.useBreakpoint().md === false;
  const [expanded, setExpanded] = useState(false);
  const expandedMarket = !small || expanded;
  const overview = allowedPath(user, '/analysis/overview');
  const limits = allowedPath(user, '/analysis/limits');
  const sectors = allowedPath(user, '/analysis/sectors');
  const otherView = limits ? '题材' : '行业';
  const [view, setView] = useState(overview ? '成交额' : otherView);
  const { data, fallback, pending } = useFacts<MarketSeries | Snapshot>(date, overview ? 'overview' : 'candidate-environment');
  const themes = useThemes(date, limits);
  const series = data && 'snapshot' in data ? data : null;
  const market = data && 'market' in data ? data.market : series?.snapshot;
  const diff = market?.amount != null && series?.previousAmount != null ? market.amount - series.previousAmount : null;
  const change = diff == null ? '' : `，较上日${diff === 0 ? '持平' : `${diff > 0 ? '增加' : '减少'} ${numberText(Math.abs(diff))} 亿元`}`;
  const groups = themes.data?.ready ? themes.data.groups?.filter((r) => r.count > 0 && r.name !== '题材待补充').sort((a, b) => b.count - a.count) : undefined;
  const fact = market && [
    market.amount != null && `成交额 ${numberText(market.amount)} 亿元${change}`,
    market.up != null && market.down != null && `上涨 ${market.up} 家，下跌 ${market.down} 家`,
    market.limitUp != null && market.limitDown != null && `涨停 ${market.limitUp} 家，跌停 ${market.limitDown} 家`,
    market.maxHeight != null && `最高 ${market.maxHeight} 板`,
  ].filter(Boolean).join('，');
  return (
    <section id="review-market" className="desk-market" aria-label="当日市场数据">
      <div className="desk-row">
        <h2>市场速览</h2>
        <div className="desk-links">
          <ReviewMarketNavigation date={date} />
          {onBrief && (
          <Button
            size="small"
            disabled={pending || themes.pending}
            onClick={() => onBrief({
              notice: [!market && '当日市场数据暂缺', themes.notice].filter(Boolean).join('。'),
              market,
              fact: fact ? `${fact}。` : '',
              change,
              amounts: series?.series?.slice(-20).map((r) => r.data?.amount ?? null) || [],
              leaders: groups?.slice(0, 3).map((r) => `${r.name} ${r.count} 家`) || [],
            })}
          >
            生成快报
          </Button>
          )}
        </div>
      </div>
      {themes.notice && (
        <div className="desk-links" role="status">
          <span>{themes.notice}</span>
          {themes.retry}
        </div>
      )}
      {market ? (
        <>
          <div className="desk-metrics">
            <div>
              <small>成交额（亿元）</small>
              <strong>{numberText(market.amount)}</strong>
              <small>{diff == null ? '上日数据暂缺' : `较上日 ${numberText(diff, 2, true)}`}</small>
            </div>
            <div>
              <small>上涨 / 下跌</small>
              <strong>
                <span className="quote-up">{market.up ?? '—'}</span>
                {' '}
                /
                {' '}
                <span className="quote-down">{market.down ?? '—'}</span>
              </strong>
              <small>{`平盘 ${market.flat ?? '—'} 家`}</small>
            </div>
            <div>
              <small>涨停 / 跌停</small>
              <strong>
                <span className="quote-up">{market.limitUp ?? '—'}</span>
                {' '}
                /
                {' '}
                <span className="quote-down">{market.limitDown ?? '—'}</span>
              </strong>
              <small>{`最高 ${market.maxHeight ?? '—'} 板`}</small>
            </div>
          </div>
          <div className="desk-row">
            <span className="review-caption">{`炸板 ${market.broken ?? '—'} 家 封板率 ${market.sealRate == null ? '—' : `${numberText(market.sealRate)}%`}`}</span>
            <Button size="small" type="link" disabled={!fact} onClick={() => onCite('marketJudgment', `${fact}。`)}>引用到市场判断</Button>
          </div>
        </>
      ) : fallback}
      {small && (overview || limits || sectors) && (
        <Button size="small" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>{expanded ? '收起行情' : '展开行情详情'}</Button>
      )}
      {expandedMarket && (overview || limits || sectors) && <Segmented aria-label="复盘行情" value={view} onChange={setView} options={[...(overview ? ['成交额', '涨跌', '封板', '指数'] : []), ...(limits ? ['题材'] : []), ...(sectors ? ['行业'] : [])]} />}
      {expandedMarket && view === '指数' && (series?.indexes?.length ? (
        <div className="desk-ranking">
          <table>
            <thead>
              <tr>
                <th>指数</th>
                <th>收盘</th>
                <th>涨跌幅</th>
                <th>操作</th>
              </tr>
            </thead>
            <tbody>
              {series.indexes.map((index) => {
                const point = index.series.find((row) => row.date === date);
                return (
                  <tr key={index.code}>
                    <td>{index.name}</td>
                    <td>{numberText(point?.close)}</td>
                    <td className={changeClass(point?.pctChg)}>{pct(point?.pctChg ?? null)}</td>
                    <td><Button type="link" size="small" aria-label={`引用${index.name}指数`} disabled={!point} onClick={() => point && onCite('marketJudgment', `${index.name}收于 ${numberText(point.close)} 点，涨跌幅 ${pct(point.pctChg)}。`)}>引用</Button></td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      ) : <span>暂无指数行情</span>)}
      {expandedMarket && view === '行业' && sectors && <Sectors date={date} onCite={onCite} />}
      {expandedMarket && view === '题材' && limits && (groups ? (
        <div className="desk-themes">
          {!groups.length && !themes.notice && <p>{themes.data?.total === 0 ? '当日无涨停' : '题材归类待补充'}</p>}
          {groups.map((g) => (
            <div key={g.name}>
              <div className="desk-row">
                <strong>{`${g.name} ${g.count} 家 最高 ${g.maxHeight} 板`}</strong>
                <Button type="link" size="small" aria-label={`引用${g.name}题材`} onClick={() => onCite('themes', `${g.name}涨停 ${g.count} 家，最高 ${g.maxHeight} 板${g.items?.length ? `，包括${g.items.slice(0, 3).map((r) => r.name).join('、')}` : ''}。`)}>引用</Button>
              </div>
              <div className="desk-links">{g.items?.map((r) => <StockLink key={r.tsCode} name={r.name} code={r.tsCode} date={date} navigation={g.items} />)}</div>
            </div>
          ))}
        </div>
      ) : null)}
      {expandedMarket && !['行业', '题材', '指数'].includes(view) && series && <Trends data={series} view={view} />}
      {expandedMarket && view !== '题材' && !!groups?.length && <Button className="desk-theme-link" type="text" onClick={() => setView('题材')}>{`涨停题材 ${groups.slice(0, 3).map((r) => `${r.name} ${r.count} 家`).join(' ')}  ›`}</Button>}
    </section>
  );
}

export default memo(ReviewMarketFacts);
