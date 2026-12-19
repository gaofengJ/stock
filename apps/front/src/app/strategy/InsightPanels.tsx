'use client';

import SelectField from '@/components/SelectField';
import { InteractionButton } from '@/components/Interaction';
import { StockIdentity } from '@/components/StockActions';

import { useRef, useState } from 'react';
import {
  Alert, Button, Popover, Segmented, Select, Space, Tag,
} from 'antd';
import Table from '@/components/DataTable';
import HelpTooltip from '@/components/HelpTooltip';
import Loading from '@/components/Loading';
import { changeClass, numberText } from '@/utils/format';
import useInsight from './useInsight';

import { Popularity, PopularityTrend, rankChange } from './PopularityChanges';

interface CompareRow { code: string; name: string; strategies: string[]; periods: Record<string, { change: number; rps: number | null } | null>; relative: Record<string, number | null>; industryAsOf: string | null }
interface Comparison { ready: boolean; items: CompareRow[]; popularity: Popularity }
function orderedRows<T extends { code?: string; tsCode?: string; date?: string }>(sorted: T[] | null, rows: T[]) {
  const key = (r: T) => [r.tsCode || r.code, r.date].join(':');
  const order = new Map(sorted?.map((r, i) => [key(r), i]));
  return [...rows].sort((a, b) => (order.get(key(a)) ?? Infinity) - (order.get(key(b)) ?? Infinity));
}
const change = (v?: number | null) => <span className={changeClass(v)}>{numberText(v, 2, true)}</span>;
function ComparisonHeading({ title, unit }: { title: string; unit: string }) {
  return (
    <span className="strategy-column-title">
      {title}
      <small>{unit}</small>
    </span>
  );
}
function PanelState({ loading, error, retry }: { loading: boolean; error: string; retry: () => void }) {
  return (
    <>
      {error && <Alert className="mb-16" type="error" message={error} action={<Button onClick={retry}>重试</Button>} />}
      {loading && <Loading height={280} />}
    </>
  );
}

export function CandidateComparison({
  date, candidates, allCandidates = candidates, strategies, onStock, active = true, loadingCandidates = false,
}: { date: string; candidates: any[]; allCandidates?: any[]; strategies: { key: string; label: string }[]; onStock: (row: any, rows: any[]) => void; active?: boolean; loadingCandidates?: boolean }) {
  const state = useInsight<Comparison>('candidate-comparison', { date, codes: allCandidates.map((r) => r.tsCode).sort() }, active && allCandidates.length > 0);
  const [hotCode, setHotCode] = useState<string>();
  const [selected, setSelected] = useState<string[]>([]);
  const [period, setPeriod] = useState(20);
  const sortedRows = useRef<any[] | null>(null);
  const details = new Map(state.data?.items.map((r) => [r.code, r]) || []);
  const hot = new Map(state.data?.popularity.items.map((r) => [r.code, r]) || []);
  const rows = candidates.map((r) => ({ ...r, detail: details.get(r.tsCode), hot: hot.get(r.tsCode) })).sort((a, b) => (b.detail?.periods[period]?.rps ?? -1) - (a.detail?.periods[period]?.rps ?? -1)).filter((r) => selected.every((s) => r.detail?.strategies.includes(s)));
  const strategyTags = (keys: string[]) => keys.map((key) => <Tag key={key}>{strategies.find((s) => s.key === key)?.label || key}</Tag>);
  return (
    <div className="strategy-insight-panel">
      <div className="strategy-comparison-controls">
        <Space>
          <span>比较周期</span>
          <Segmented aria-label="比较周期" value={period} onChange={(v) => setPeriod(Number(v))} options={[{ label: '20日', value: 20 }, { label: '60日', value: 60 }]} />
        </Space>
        <SelectField label="同时命中策略"><Select className="strategy-comparison-select" aria-label="多策略交集" placeholder="请选择，可多选" mode="multiple" allowClear maxTagCount="responsive" value={selected} onChange={setSelected} options={strategies.map((s) => ({ value: s.key, label: s.label }))} /></SelectField>
        <HelpTooltip label="横向比较口径" title="涨幅强度表示同期涨幅在全市场有效样本中的百分位（0–100），数值越高，相对排名越靠前。领先行业为个股涨幅减同花顺行业指数涨幅。多策略命中按标准参数计算。" />
      </div>
      <p className="strategy-caption">默认按涨幅强度排序，数值越高，同期涨幅在全市场的排名越靠前。</p>
      {state.data && !state.data.ready && <Alert className="mb-16" type="info" message="观察数据待补齐，候选列表仍可查看。" />}
      <Table
        loading={state.loading || loadingCandidates}
        onChange={(_p, _f, _s, extra) => { sortedRows.current = extra.currentDataSource; }}
        rowKey="tsCode"
        pagination={false}
        dataSource={rows}
        scroll={{ x: 'max-content' }}
        maxBodyHeight={520}
        minBodyHeight={240}
        bottomSpacing={8}
        columns={[
          {
            title: '股票', key: 'stock', fixed: 'left', width: 180, render: (_, r) => <StockIdentity code={r.tsCode} name={r.name} date={date} onChart={(list) => onStock(r, list.length ? list : orderedRows(sortedRows.current, rows))} />,
          },
          { title: '所属行业', dataIndex: 'industry', width: 110 },
          {
            title: '当日涨跌(%)', dataIndex: 'pctChg', width: 120, align: 'right', sorter: (a, b) => Number(a.pctChg) - Number(b.pctChg), render: change,
          },
          {
            title: `${period}日涨跌(%)`, key: 'period', width: 120, align: 'right', sorter: (a, b) => (a.detail?.periods[period]?.change ?? -Infinity) - (b.detail?.periods[period]?.change ?? -Infinity), render: (_, r) => change(r.detail?.periods[period]?.change),
          },
          {
            title: <ComparisonHeading title={`${period}日涨幅强度`} unit="0–100" />,
            key: 'rps',
            width: 160,
            align: 'right',
            defaultSortOrder: 'descend',
            sorter: (a, b) => (a.detail?.periods[period]?.rps ?? -1) - (b.detail?.periods[period]?.rps ?? -1),
            render: (_, r) => numberText(r.detail?.periods[period]?.rps),
          },
          {
            title: <ComparisonHeading title={`${period}日领先行业`} unit="百分点" />,
            key: 'relative',
            width: 160,
            align: 'right',
            sorter: (a, b) => (a.detail?.relative[period] ?? -Infinity) - (b.detail?.relative[period] ?? -Infinity),
            render: (_, r) => (
              <Space>
                {change(r.detail?.relative[period])}
                {r.detail?.industryAsOf && <HelpTooltip label="行业成分日期" title={`成分基准 ${r.detail.industryAsOf}`} />}
              </Space>
            ),
          },
          {
            title: '同时符合的标准策略',
            key: 'hits',
            width: 300,
            render: (_, r) => {
              const keys: string[] = r.detail?.strategies || [];
              return keys.length ? (
                <div className="strategy-comparison-hits">
                  {strategyTags(keys.slice(0, 2))}
                  {keys.length > 2 && <Popover trigger={['hover', 'click']} title="同时符合的标准策略" content={<Space direction="vertical">{strategyTags(keys)}</Space>}><InteractionButton intent="popover">{`+${keys.length - 2}`}</InteractionButton></Popover>}
                </div>
              ) : '—';
            },
          },
          {
            title: '同花顺人气',
            key: 'rank',
            width: 150,
            align: 'right',
            render: (_, r) => {
              if (r.hot) {
                return (
                  <div>
                    <InteractionButton intent="preview" onClick={() => setHotCode(r.tsCode)}>{`第${r.hot.rank}名`}</InteractionButton>
                    <div className="strategy-comparison-rank-change">
                      较上日
                      {rankChange(r.hot)}
                    </div>
                  </div>
                );
              } return state.data?.popularity.complete ? '未入榜' : '榜单缺失';
            },
          },
        ]}
      />
      <PopularityTrend date={date} code={hotCode} onClose={() => setHotCode(undefined)} />
      <PanelState loading={false} error={state.error} retry={state.retry} />
    </div>
  );
}
