'use client';

import useLegacyTaskLink from '@/components/PersonalAi/useLegacyTaskLink';

import SelectField from '@/components/SelectField';
import Link from '@/components/Interaction';

import {
  useCallback, useEffect, useMemo, useRef, useState,
} from 'react';
import {
  Alert, Button, DatePicker, Grid, Input, Segmented, Select, Space, Tabs, Tooltip,
} from 'antd';
import dayjs from 'dayjs';
import { useAccount } from '@/auth/Boundary';
import { allowedPath } from '@/auth/client';
import { useSearchParams } from 'next/navigation';
import { errorMessage } from '@/api/errors';
import Table from '@/components/DataTable';
import Loading from '@/components/Loading';
import Layout from '@/components/Layout';
import { EHeaderMenuKey } from '@/components/Layout/enum';
import request from '@/api/request';
import { getStrategyList, getStrategyTabsList } from '@/api/services';
import { NSGetStrategyList, NSGetStrategyTabsList } from '@/api/services.types';
import { useLatestRequest } from '@/hooks/useLatestRequest';
import { useDefaultTradeDate } from '@/hooks/useDefaultTradeDate';
import SectorFilter from '@/components/SectorFilter';
import { StockIdentity } from '@/components/StockActions';
import useInsight from './useInsight';
import { strategyColumns, trendColumns } from './columns';
import TrendParameters, { isTrendStrategy, trendDefaults } from './TrendParameters';
import {
  readStrategyOptions, writeStrategyOptions, validStrategyDate, readStrategyTurnover, turnoverQueryKey, turnoverStrategies,
} from './strategy-state';
import TurnoverFilter from './TurnoverFilter';
import CandidateEnvironment from './CandidateEnvironment';
import StrategyRules from './StrategyRules';
import { optimizedProfile, selectedProfile, Timing } from './optimized';
import StockChart from './StockChart';
import CandidateProfit, { useCandidateProfit } from './CandidateProfit';
import { useWorkbench } from '../basic/components/workbench';
import CandidateRisk, { useCandidateRisks } from './CandidateRisk';
import { CandidateComparison } from './InsightPanels';
import StrategyBacktest from './StrategyBacktest';
import './strategy.sass';

const defaultColumns = ['pctChg', 'close', 'amount', 'turnoverRateF', 'industry'];

function StrategyPage() {
  useLegacyTaskLink();
  const params = useSearchParams();

  const screens = Grid.useBreakpoint();
  const {
    ready, tradeDate, error: dateError, retry: retryDate,
  } = useDefaultTradeDate();
  const [navList, setNavList] = useState<NSGetStrategyTabsList.IRes>([]);
  const [loadError, setLoadError] = useState('');
  const [tableLoading, setTableLoading] = useState(true);
  const [items, setItems] = useState<NSGetStrategyList.IRes>([]);
  const [selectedStock, setSelectedStock] = useState<any>(null);
  const view = ['candidates', 'comparison', 'performance'].includes(params.get('view') || '') ? params.get('view')! : 'candidates';
  const needsCandidates = view !== 'performance';
  const { user } = useAccount();
  const savedOptions = useRef<Record<string, typeof trendDefaults>>({});
  const pendingList = useRef('');
  const [loadedListKey, setLoadedListKey] = useState('');
  const [observation, setObservation] = useState<any>(null);
  const [chartList, setChartList] = useState<any[]>([]);
  const visibleRows = useRef<any[]>([]);
  const [visibleColumns, setVisibleColumns] = useState(defaultColumns);
  const { requestConfig: tabsConfig, runLatestRequest: runTabs } = useLatestRequest('strategy-tabs');
  const { requestConfig, runLatestRequest } = useLatestRequest('strategy-list');
  const strategy = navList.find((row) => row.key === params.get('strategyType'))?.key || navList[0]?.key || '';
  const date = validStrategyDate(params.get('date')) || (ready ? tradeDate : '');
  const sector = params.get('sector') || undefined;
  const keyword = params.get('q') || '';
  const linkedCode = /^\d{6}\.(SH|SZ|BJ)$/.test(params.get('code') || '') ? params.get('code') : null;
  const optionKey = JSON.stringify(readStrategyOptions(params));
  const options = useMemo(() => JSON.parse(optionKey), [optionKey]);
  const [timing, setTiming] = useState<Timing>();
  const profile = selectedProfile(strategy, params.get('variant'));
  const variant = profile ? 'optimized' : 'original';
  const hasTurnoverFilter = !profile && turnoverStrategies.includes(strategy);
  const chartOptions = profile ? { ...trendDefaults, variant } : options;
  const minTurnoverRateF = readStrategyTurnover(params, strategy);
  const listKey = JSON.stringify([date, strategy, variant, sector, optionKey, hasTurnoverFilter ? minTurnoverRateF : null]);
  const listCurrent = loadedListKey === listKey;
  const loadingCandidates = !loadError && !dateError && (!date || tableLoading || !listCurrent);
  const updateQuery = useCallback((changes: Record<string, string | undefined>) => {
    const next = new URLSearchParams(window.location.search);
    Object.entries(changes).forEach(([key, value]) => { if (value) next.set(key, value); else next.delete(key); });
    if (!next.has('date') && date) next.set('date', date);
    if (!next.has('strategyType') && strategy) next.set('strategyType', strategy);
    window.history.replaceState(null, '', `?${next}`);
  }, [date, strategy]);
  const getTabs = useCallback(() => runTabs({
    request: () => getStrategyTabsList(tabsConfig),
    onSuccess: ({ data }) => { setNavList(data); if (!data.length) setTableLoading(false); },
    onError: (error) => { setLoadError(errorMessage(error, '策略加载失败')); setTableLoading(false); },
  }), [runTabs, tabsConfig]);
  const getList = useCallback((force = false) => {
    if (!date || !strategy || !needsCandidates || (!force && !pendingList.current && loadedListKey === listKey)) return;
    const common = {
      date, strategyType: strategy, includeLabels: false, sector,
    };
    const config = { ...requestConfig, timeout: 90000 };
    type Selection = { rows: NSGetStrategyList.IRes; timing?: Timing };
    runLatestRequest<Selection>({
      request: async () => {
        if (profile) {
          const { data } = await request.get<Selection>('/strategy/list', {
            ...config, params: { ...common, variant: 'optimized', includeTiming: true },
          });
          if (!data.timing || !Array.isArray(data.rows)) throw new Error('优化版选股暂不可用');
          return data;
        }
        const { data } = await getStrategyList({
          ...common, ...(isTrendStrategy(strategy) ? options : {}), ...(hasTurnoverFilter ? { minTurnoverRateF } : {}),
        }, config);
        return { rows: data };
      },
      onStart: () => { pendingList.current = listKey; setLoadError(''); setTableLoading(true); setTiming(undefined); },
      onSuccess: ({ rows, timing: gate }) => { setItems(rows); setTiming(gate); setLoadedListKey(listKey); },
      onError: (error) => { setItems([]); setLoadedListKey(listKey); setLoadError(errorMessage(error, '策略加载失败，请重试')); },
      onFinally: () => { pendingList.current = ''; setTableLoading(false); },
    });
  }, [date, strategy, profile, sector, options, requestConfig, runLatestRequest, needsCandidates, listKey, loadedListKey, hasTurnoverFilter, minTurnoverRateF]);
  useEffect(() => { getTabs(); }, [getTabs]);
  useEffect(() => { getList(); }, [getList]);
  useEffect(() => { setSelectedStock(null); setObservation(null); visibleRows.current = []; }, [listKey]);
  useEffect(() => {
    if (date && strategy && (!params.get('date') || !params.get('strategyType'))) updateQuery({});
  }, [date, strategy, params, updateQuery]);
  const filtered = (listCurrent ? items : []).filter((row) => (!linkedCode || row.tsCode === linkedCode)
    && (!keyword || `${row.tsCode} ${row.name}`.toLowerCase().includes(keyword.trim().toLowerCase())));
  const riskState = useWorkbench('risk', { date }, !!date && view === 'candidates' && listCurrent && !tableLoading);
  const candidateRisks = useCandidateRisks(date, !!date && view === 'candidates' && listCurrent && !tableLoading);
  const financials = useCandidateProfit(date, items.map((row) => row.tsCode), view === 'candidates' && listCurrent && !tableLoading);
  const labels = useInsight<any[]>('candidate-labels', { date, codes: items.map((row) => row.tsCode).sort() }, needsCandidates && listCurrent && !tableLoading && items.length > 0);
  const labelsMap = new Map(labels.data?.map((row) => [row.tsCode, row]) || []);
  const context = useInsight<any[]>('candidate-context', { date, codes: items.map((row) => row.tsCode).sort() }, view === 'candidates' && visibleColumns.includes('context') && listCurrent && items.length > 0);
  const contextMap = new Map(context.data?.map((row) => [row.tsCode, row]) || []);
  const decorated = filtered.map((row) => ({
    ...row, industry: '', industries: [], topics: [], ...labelsMap.get(row.tsCode), ...contextMap.get(row.tsCode), sectorContextLoading: context.loading, sectorLabelsLoading: labels.loading,
  }));
  const openStock = (row: any, rows?: any[]) => {
    const order = new Map(visibleRows.current.map((r, i) => [r.tsCode, i]));
    const currentRows = rows || [...decorated].sort((a, b) => (order.get(a.tsCode) ?? Infinity) - (order.get(b.tsCode) ?? Infinity));
    setChartList(currentRows); setSelectedStock(row);
  };
  const switchStrategy = (key: string) => {
    savedOptions.current[strategy] = options;
    updateQuery({
      ...writeStrategyOptions(savedOptions.current[key]),
      strategyType: key,
      variant: profile && optimizedProfile(key) ? 'optimized' : undefined,
      view: needsCandidates ? 'candidates' : 'performance',
      code: undefined,
    });
  };
  useEffect(() => {
    if (params.get('view') === 'popularity' && date && allowedPath(user, '/analysis/senti')) window.location.replace(`/analysis/senti/?date=${date}&scope=all&view=popularity${linkedCode ? `&code=${linkedCode}` : ''}#popularity`);
  }, [params, date, user, linkedCode]);
  const researchHref = `/strategy/research/?id=${strategy}${profile ? '-optimized' : ''}`;
  const defaultRule = profile || ((!hasTurnoverFilter || minTurnoverRateF === 5)
    && (!isTrendStrategy(strategy) || optionKey === JSON.stringify(trendDefaults)));
  const columns = [
    ...(profile ? [{
      title: '优先序', key: 'signalRank', width: 78, fixed: 'left' as const, dataIndex: 'signalRank',
    }] : []),
    ...strategyColumns.slice(0, 1).map((column) => ({
      ...column,
      fixed: 'left' as const,
      render: (_: unknown, row: any) => <StockIdentity code={row.tsCode} name={row.name} date={date} researchHref={defaultRule ? `${researchHref}&date=${date}&code=${row.tsCode}` : undefined} onChart={(rows) => openStock(row, rows.length ? rows : undefined)} />,
    })),
    {
      title: <Tooltip title="所选交易日之前已披露的最近三个财报期扣非盈亏及最新业绩预告，悬停查看金额">近期业绩</Tooltip>, key: 'profit', width: 260, render: (_: any, row: any) => <CandidateProfit row={financials.rows.get(row.tsCode)} error={financials.error} stopped={financials.stopped} retry={financials.retry} />,
    },
    {
      title: '风险提示', key: 'risks', width: 260, render: (_: any, row: any) => <CandidateRisk base={riskState.data} state={candidateRisks} code={row.tsCode} name={row.name} date={date} />,
    },
    ...(profile?.rank === 'volumeMultiple' ? [{
      title: '当日成交量／前5日均量',
      key: 'signalVolumeMultiple',
      width: 185,
      render: (_: unknown, row: any) => (row.signalVolumeMultiple == null ? '—' : `${row.signalVolumeMultiple.toFixed(2)}倍`),
    }] : []),
    ...trendColumns(strategy),
    ...strategyColumns.slice(1).filter((column) => visibleColumns.includes(String(column.key))),
  ];
  return (
    <Layout showAsideMenu={false} headerMenuActive={EHeaderMenuKey.strategy}>
      <div className="strategy-page p-16 rounded-[6px] bg-bg-white">
        <h1 className="page-heading">策略选股</h1>
        {dateError && !date && <Alert type="error" message={dateError} showIcon action={<Button onClick={retryDate}>重试</Button>} />}
        {loadError && (needsCandidates || !navList.length) && <Alert type="error" message={loadError} showIcon action={<Button onClick={() => { if (navList.length) getList(true); else getTabs(); }}>重试</Button>} />}
        <Tabs size={screens.md ? 'middle' : 'small'} activeKey={strategy} items={navList} onChange={switchStrategy} />
        <div className="strategy-filter-stack">
          {optimizedProfile(strategy) && (
            <Space wrap>
              <strong>策略版本</strong>
              <Segmented
                aria-label="策略版本"
                value={variant}
                options={[{ label: '原版', value: 'original' }, { label: strategy === 'volumeBreakout' ? '优化版 B' : '优化版', value: 'optimized' }]}
                onChange={(value) => updateQuery({ variant: value === 'optimized' ? value : undefined, code: undefined })}
              />
              {profile && <span className="strategy-caption">{`${profile.name}默认计划持有${profile.holding}日，${profile.exit ? '动态止盈止损' : '到期收盘卖出'}`}</span>}
            </Space>
          )}
          <StrategyRules key={strategy + variant} profile={profile} strategy={strategy} options={profile ? trendDefaults : options} minTurnoverRateF={profile ? 5 : minTurnoverRateF} />
          {hasTurnoverFilter && <TurnoverFilter key={`${strategy}-${minTurnoverRateF}`} value={minTurnoverRateF} onChange={(value) => updateQuery({ [turnoverQueryKey(strategy)]: String(value), code: undefined })} />}
          {!profile && isTrendStrategy(strategy) && <TrendParameters key={`${strategy}-${optionKey}`} strategy={strategy} value={options} onChange={(value) => updateQuery({ ...writeStrategyOptions(value), code: undefined })} />}
          {needsCandidates && (
          <Space size={[24, 12]} wrap>
            <Space>
              <span>交易日期</span>
              <DatePicker aria-label="交易日期" value={date ? dayjs(date) : null} allowClear={false} onChange={(value) => { if (value) updateQuery({ date: value.format('YYYY-MM-DD'), code: undefined }); }} />
            </Space>
            <SectorFilter value={sector} onChange={(value) => updateQuery({ sector: value, code: undefined })} />
          </Space>
          )}
        </div>
        {profile && needsCandidates && listCurrent && timing && (
          <Alert
            className="mb-16"
            showIcon
            type={timing.passed ? 'success' : 'info'}
            message={(
              <Space wrap>
                <strong>{timing.passed ? '择时通过' : '择时未通过，今日不开新仓'}</strong>
                <span>{`市场宽度 ${timing.width.toFixed(2)}%`}</span>
                {timing.index != null && <span>{`上证 ${timing.index.toFixed(2)}，10日均线 ${timing.ma10?.toFixed(2)}`}</span>}
                {timing.votes != null && <span>{`情绪指标 ${timing.votes}/5，昨日涨停股今日涨幅中位数 ${timing.premium == null ? '暂无' : `${timing.premium.toFixed(2)}%`}`}</span>}
                {timing.reasons.map((reason) => <span key={reason}>{reason}</span>)}
              </Space>
            )}
          />
        )}
        {needsCandidates && <CandidateEnvironment date={date} />}
        <div className="strategy-view-toolbar">
          <Tabs activeKey={view} onChange={(key) => updateQuery({ view: key })} items={[{ key: 'candidates', label: '候选列表' }, { key: 'comparison', label: '横向比较' }, { key: 'performance', label: '策略回测' }]} />
          <Link href={researchHref}>策略研究</Link>
          {allowedPath(user, '/analysis/senti') && <Link href={`/analysis/senti/?date=${date}&scope=all&view=popularity#popularity`}>全市场人气榜</Link>}
        </div>
        {(view === 'candidates' || view === 'comparison') && (
        <>
          <div className="strategy-result-toolbar">
            <Space wrap>
              <strong>{tableLoading || !listCurrent ? '正在筛选' : `共筛出 ${items.length} 只`}</strong>
              {(keyword || linkedCode) && (
              <span>
                当前显示
                {filtered.length}
                {' '}
                只
              </span>
              )}
              <Input aria-label="搜索股票" allowClear placeholder="股票代码 / 名称" value={keyword} style={{ width: 220 }} onChange={(event) => updateQuery({ q: event.target.value })} />
            </Space>
            {view === 'candidates' && <SelectField label="显示列"><Select placeholder="请选择" aria-label="展示列" mode="multiple" maxTagCount={0} maxTagPlaceholder={(omitted) => `已选 ${omitted.length} 项`} style={{ width: 150 }} value={visibleColumns} onChange={setVisibleColumns} options={strategyColumns.slice(1).map((column) => ({ value: String(column.key), label: String(column.title) }))} /></SelectField>}
          </div>
          {linkedCode && <Alert className="mb-16" type="info" message={`定位股票 ${linkedCode}`} action={<Button onClick={() => updateQuery({ code: undefined })}>显示全部</Button>} />}
          {view === 'candidates' && (loadingCandidates ? <Loading height={240} /> : (
            <Table
              key={strategy + variant}
              rootClassName="strategy-table"
              rowKey="tsCode"
              dataSource={decorated}
              columns={columns}
              bordered
              bottomSpacing={8}
              locale={{ emptyText: loadError || (profile && timing && !timing.passed && '市场条件未达到开仓要求') || (keyword || linkedCode ? '当前筛选中未找到该股票' : '当前条件没有符合的股票') }}
              scroll={{ x: 'max-content' }}
              onChange={(_pagination, _filters, _sorter, extra) => { visibleRows.current = extra.currentDataSource; }}
              pagination={false}
            />
          ))}
          {view === 'candidates' && context.error && <Alert type="warning" message={context.error} action={<Button onClick={context.retry}>重试行业／概念表现</Button>} />}
        </>
        )}
        {labels.error && needsCandidates && <Alert type="warning" message={labels.error} action={<Button onClick={labels.retry}>重试行业</Button>} />}
        <div hidden={view !== 'comparison'}><CandidateComparison loadingCandidates={loadingCandidates} date={date} allCandidates={tableLoading || !listCurrent ? [] : items} candidates={tableLoading ? [] : decorated} active={view === 'comparison'} strategies={navList} onStock={openStock} /></div>
        {!needsCandidates && !!strategy && !!date && (
          <StrategyBacktest
            filters={profile ? {} : { ...(isTrendStrategy(strategy) ? options : {}), ...(hasTurnoverFilter ? { minTurnoverRateF } : {}) }}
            profile={profile}
            strategy={strategy}
            date={date}
            sector={sector}
            onSector={(value) => updateQuery({ sector: value })}
            initialRange={params.get('range')}
            onStock={(row, rows) => { setChartList(rows); setObservation(row); }}
          />
        )}
        <StockChart navigation={chartList} onNavigate={setSelectedStock} stock={selectedStock} date={date} strategy={strategy} options={{ ...chartOptions, ...(hasTurnoverFilter ? { minTurnoverRateF } : {}) }} onClose={() => setSelectedStock(null)} />
        <StockChart
          navigation={chartList}
          onNavigate={setObservation}
          stock={observation}
          date={observation?.date || date}
          strategy={observation?.strategy || strategy}
          options={observation?.options || chartOptions}
          onClose={() => setObservation(null)}
        />
      </div>
    </Layout>
  );
}
export default StrategyPage;
