'use client';

import {
  ReactNode, useCallback, useEffect, useMemo, useRef, useState,
} from 'react';
import {
  Alert, Button, Empty, Grid, Modal, Radio,
} from 'antd';
import { LeftOutlined, RightOutlined } from '@ant-design/icons';
import request from '@/api/request';
import { errorMessage } from '@/api/errors';
import CChart from '@/components/CChart';
import candleExtremaMarks from '@/components/CChart/candle-extrema';
import { candleGrids, macdSeries } from '@/components/CChart/candle-panels';
import { calculateMacd, macdHint } from '@/components/CChart/macd';
import HelpTooltip from '@/components/HelpTooltip';
import Loading from '@/components/Loading';
import StockActions from '@/components/StockActions';
import { useSiteTheme } from '@/components/SiteTheme';
import { lightMovingAverageColors, movingAverageColors, quoteColors } from '@/colors';
import { movingAverage } from '@/app/analysis/components/market-display';
import ExpandedChart from '@/app/analysis/components/ExpandedChart';
import { createChartLoader } from './chart-loader';
import { chartPriceView, ChartPriceMode } from './chart-prices';
import { chartShortcut } from './chart-shortcuts';
import StockQuotePanel, { StockPoint, StockQuoteHandle } from './StockQuotePanel';
import { hoverAverageLabel } from '../analysis/components/overview-chart';
import type { TrendOptions } from './TrendParameters';
import {
  initialChartRange, shiftedChartRange, pagedChartRange, ChartRange,
} from './chart-navigation';
import './stock-chart.css';

interface StockChartData {
  code: string; date: string; basis: string;
  series: StockPoint[];
  evidence: { breakoutPrice?: number; breakoutDate?: string } | null;
  latestDate?: string; hasEarlier?: boolean; hasLater?: boolean;
}
const periods = [5, 10, 20, 60, 120];

export default function StockChart({
  stock, date, strategy, options, onClose, neutral = false, navigation = [], onNavigate, headerAction, stockInfo,
}: {
  headerAction?: ReactNode; stockInfo?: ReactNode;
  stock: any; date: string; strategy: string; options: TrendOptions; onClose: () => void; neutral?: boolean; navigation?: any[]; onNavigate?: (stock: any) => void;
}) {
  const [data, setData] = useState<StockChartData | null>(null);
  const small = Grid.useBreakpoint().sm === false;
  const [priceMode, setPriceMode] = useState<ChartPriceMode>('raw');
  const priceView = useMemo(() => (data ? chartPriceView(data, priceMode) : null), [data, priceMode]);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [cooldownSeconds, setCooldownSeconds] = useState(0);
  const [attempt, setAttempt] = useState(0);
  const [reset, setReset] = useState(0);
  const [range, setRange] = useState<ChartRange>({ start: 0, end: 0 });
  const [view, setView] = useState<{ identity: string; mode: string; anchor?: string; page?: { data: StockChartData; range: ChartRange; direction: number } } | null>(null);
  const { mode, colors } = useSiteTheme();
  const loader = useMemo(() => createChartLoader((params, signal) => request.get<StockChartData>('/strategy/chart', {
    params, signal, timeout: 30000, autoShowError: false,
  })), []);
  const quoteRef = useRef<StockQuoteHandle>(null);
  const chartRef = useRef<HTMLDivElement>(null);
  const onAxisHover = useCallback((hoverDate: string | null) => quoteRef.current?.select(hoverDate), []);
  const code = stock?.tsCode;
  const optionKey = JSON.stringify(options);
  const queryOptions = useMemo(() => JSON.parse(optionKey) as TrendOptions, [optionKey]);
  const identity = `${code}-${date}-${strategy}-${optionKey}`;
  const viewMode = view?.identity === identity ? view.mode : 'signal';
  const anchor = view?.identity === identity ? view.anchor : undefined;
  const page = view?.identity === identity ? view.page : undefined;
  const position = navigation.findIndex((row) => row.tsCode === code && (!stock?.date || row.date === stock.date));
  const chartTitle = [stock?.name, code, neutral ? '日K' : '信号形态', stock?.strategy && stock?.date ? `信号日 ${date}` : ''].filter(Boolean).join(' ');
  let chartStatus = '正在加载行情';
  if (error) chartStatus = '行情加载失败';
  else if (cooldownSeconds > 0) chartStatus = `请求较多，${cooldownSeconds} 秒后自动继续`;
  else if (data && !loading) chartStatus = `${data.series[range.start]?.date || ''} ～ ${data.series[range.end]?.date || ''}`;
  useEffect(() => {
    if (!code || (!loading && !error)) { setCooldownSeconds(0); return undefined; }
    const timer = setInterval(() => setCooldownSeconds(loader.cooldownSeconds()), 250);
    return () => clearInterval(timer);
  }, [code, loading, error, loader]);
  useEffect(() => { setView(null); setAttempt(0); }, [identity]);
  useEffect(() => {
    if (!code) return undefined;
    let active = true;
    const task = loader.acquire({
      date,
      code,
      strategyType: strategy,
      ...queryOptions,
      ...(viewMode === 'signal' ? { chartAroundSignal: true } : {}),
      ...(viewMode === 'latest' ? { chartLatest: true } : {}),
      ...(viewMode === 'before' ? { chartBefore: anchor } : {}),
      ...(viewMode === 'after' ? { chartAfter: anchor } : {}),
    }, attempt > 0, 120);
    setLoading(true); setError(''); setData(null); quoteRef.current?.select(null);
    task.promise.then((response) => {
      if (!active) return;

      if (page) {
        const merged = pagedChartRange(page.data.series, response.data.series, page.range, page.direction);
        setData({
          ...response.data,
          series: merged.series,
          hasEarlier: merged.clippedEarlier || (page.direction < 0 ? response.data.hasEarlier : page.data.hasEarlier),
          hasLater: merged.clippedLater || (page.direction > 0 ? response.data.hasLater : page.data.hasLater),
        });
        setRange(merged.range);
      } else {
        setData(response.data);
        setRange(initialChartRange(response.data.series.map((row) => row.date), date, viewMode, anchor));
      }
      setReset((v) => v + 1);
    }).catch((e) => { if (active) setError(errorMessage(e, 'K线加载失败')); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; task.release(); };
  }, [code, date, strategy, queryOptions, viewMode, anchor, page, attempt, loader]);
  const nextStock = position >= 0 ? navigation[position + 1] : undefined;
  const nextCode = nextStock?.tsCode;
  const nextDate = nextStock?.date || date;
  const nextStrategy = nextStock?.strategies?.[0]?.key || strategy;
  useEffect(() => {
    if (!code || loading || !data || !nextCode || !onNavigate) return undefined;
    const task = loader.acquire({
      date: nextDate, code: nextCode, strategyType: nextStrategy, ...queryOptions, chartAroundSignal: true,
    }, false, 400);
    task.promise.catch(() => {}).finally(task.release);
    return task.release;
  }, [code, loading, data, nextCode, nextDate, nextStrategy, queryOptions, loader, onNavigate]);
  const onZoomChange = useCallback((start: number, end: number) => {
    const last = (data?.series.length || 1) - 1;
    const next = { start: Math.round((start * last) / 100), end: Math.round((end * last) / 100) };
    setRange((current) => (current.start === next.start && current.end === next.end ? current : next));
  }, [data]);
  const canMoveEarlier = !!data?.series.length && !loading && (range.start > 0 || !!data.hasEarlier);
  const canMoveLater = !!data?.series.length && !loading && (range.end < data.series.length - 1 || !!data.hasLater);
  const moveTime = useCallback((direction: number) => {
    if (!data?.series.length || loading) return;
    if ((direction < 0 && !canMoveEarlier) || (direction > 0 && !canMoveLater)) return;
    const edge = direction < 0 ? range.start <= 120 && data.hasEarlier : range.end === data.series.length - 1 && data.hasLater;
    if (edge) {
      chartRef.current?.focus({ preventScroll: true });
      setLoading(true);
      setView({
        identity, mode: direction < 0 ? 'before' : 'after', anchor: data.series[direction < 0 ? range.start : range.end].date, page: { data, range, direction },
      });
    } else {
      setRange(shiftedChartRange(range, data.series.length, direction));
      quoteRef.current?.select(null);
    }
  }, [data, loading, canMoveEarlier, canMoveLater, range, identity]);
  const navigateStock = useCallback((direction: number) => {
    const next = position >= 0 ? navigation[position + direction] : undefined;
    if (!next || !onNavigate) return;
    // A navigation button may become disabled at the boundary; keep keys in the dialog.
    chartRef.current?.focus({ preventScroll: true });
    onNavigate(next);
  }, [position, navigation, onNavigate]);
  useEffect(() => {
    if (!code) return undefined;
    const navigate = (event: KeyboardEvent) => {
      // Only the focused chart handles keys, never a background chart, form or popup.
      const action = chartShortcut(event, chartRef.current);
      if (action?.kind === 'time') {
        event.preventDefault();
        moveTime(action.direction);
      } else if (action?.kind === 'stock' && onNavigate && position >= 0) {
        event.preventDefault();
        navigateStock(action.direction);
      }
    };
    window.addEventListener('keydown', navigate);
    return () => window.removeEventListener('keydown', navigate);
  }, [code, onNavigate, position, moveTime, navigateStock]);
  const focusTime = (modeName: 'signal' | 'latest') => {
    const dates = data?.series.map((row) => row.date) || [];
    const within = modeName === 'signal' ? dates.includes(date) : dates.at(-1) === data?.latestDate;
    if (within) {
      setRange(initialChartRange(dates, date, modeName));
    } else {
      chartRef.current?.focus({ preventScroll: true });
      setView({ identity, mode: modeName });
    }
  };
  const candles = (priceView?.series || []).map((row) => ({
    date: row.date,
    start: row.date,
    end: row.date,
    value: row.open == null || row.close == null || row.low == null || row.high == null ? null : [row.open, row.close, row.low, row.high] as [number, number, number, number],
  }));
  const macd = calculateMacd(candles.map((c) => c.value?.[1]));
  const palette = mode === 'dark' ? movingAverageColors : lightMovingAverageColors;
  const lineColors = [palette[0], palette[1], palette[2], palette[4], palette[5]];
  const ma = periods.map((period) => movingAverage(candles, period));
  const markerLines: any[] = [{ name: neutral ? '观察日' : '信号日', xAxis: date, label: { formatter: neutral ? '观察日' : '信号日', position: 'insideEndTop' } }];
  if (!neutral && priceView?.evidence?.breakoutPrice != null) markerLines.push({ name: '突破位', yAxis: priceView.evidence.breakoutPrice, label: { formatter: priceMode === 'raw' ? '突破位（信号日口径）{c}' : '突破位 {c}', position: 'insideEndTop' } });
  if (!neutral && data?.evidence?.breakoutDate) markerLines.push({ name: '突破日', xAxis: data.evidence.breakoutDate, label: { formatter: '突破日', position: 'insideEndTop' } });
  const earlier = <Button className="strategy-chart-nav strategy-chart-prev" aria-label="查看更早K线" title="更早1个交易日（←）" icon={<LeftOutlined />} disabled={!canMoveEarlier} onClick={() => moveTime(-1)} />;
  const later = <Button className="strategy-chart-nav strategy-chart-next" aria-label="查看更新K线" title="更新1个交易日（→）" icon={<RightOutlined />} disabled={!canMoveLater} onClick={() => moveTime(1)} />;
  return (
    <Modal
      className="strategy-stock-modal"
      wrapClassName="strategy-stock-modal-wrap"
      open={!!stock}
      title={(
        <div className="strategy-chart-title">
          {headerAction}
          <span className="strategy-chart-stock-title" title={chartTitle}>{chartTitle}</span>
          {onNavigate && navigation.length > 1 && (
            <span className="strategy-chart-stock-navigation">
              <Button size="small" aria-label="上一只股票" title="上一只股票（↑）" icon={<LeftOutlined />} disabled={position <= 0} onClick={() => navigateStock(-1)} />
              <span className="strategy-chart-position" title="按 ↑ / ↓ 切换股票" aria-live="polite">
                {position + 1}
                {' '}
                /
                {' '}
                {navigation.length}
              </span>
              <Button size="small" aria-label="下一只股票" title="下一只股票（↓）" icon={<RightOutlined />} disabled={position < 0 || position >= navigation.length - 1} onClick={() => navigateStock(1)} />
            </span>
          )}
        </div>
    )}
      onCancel={onClose}
      footer={null}
      width="calc(100vw - 32px)"
      style={{
        top: 16, margin: '0 auto', maxWidth: 'calc(100vw - 32px)', paddingBottom: 0,
      }}
      destroyOnClose
      keyboard
    >
      <div className="strategy-chart-summary">
        <HelpTooltip label="MACD计算口径" title={macdHint} />
        {code && <StockActions key={code} code={code} name={stock?.name} date={date} showCollect={!headerAction} chartOpen onDetails={onClose} />}
        <span>
          {neutral ? '观察日期' : '信号日期'}
          {' '}
          {date}
        </span>
        {data && (
        <span>
          {priceView?.basis}
          价格
        </span>
        )}
        {data && data.basis !== '不复权' && (
        <Radio.Group
          size="small"
          aria-label="K线价格口径"
          optionType="button"
          value={priceMode}
          onChange={(event) => setPriceMode(event.target.value)}
          options={[{ label: '实际价格', value: 'raw' }, { label: '策略复权', value: 'strategy' }]}
        />
        )}
        <Button size="small" disabled={loading || !data} onClick={() => focusTime('signal')}>{neutral ? '回到观察日' : '回到信号日'}</Button>
        <Button size="small" disabled={loading || !data} onClick={() => focusTime('latest')}>查看最新</Button>
        <span className="strategy-chart-visible-range" aria-live="polite">
          {small && earlier}
          {chartStatus}
          {small && later}
        </span>
        {!small && <span>{onNavigate && navigation.length > 1 ? '↑ / ↓ 切换股票，← / → 平移1个交易日；拖动下方滑块缩放，悬停查看行情。' : '← / → 平移1个交易日；拖动下方滑块缩放，悬停查看行情。'}</span>}
      </div>
      {stockInfo}
      <div ref={chartRef} tabIndex={-1} role="region" aria-label="个股K线图" className="strategy-chart-stage has-navigation">
        {!small && earlier}
        {!small && later}
        {!!stock && (
        <ExpandedChart render={(height) => (
          <>
            {loading && cooldownSeconds > 0 && <Alert type="info" message={`请求较多，${cooldownSeconds} 秒后自动继续加载，可继续切换股票。`} />}
            {loading && <Loading height={height} />}
            {!loading && error && <Alert type="error" message={error} action={<Button disabled={cooldownSeconds > 0} onClick={() => setAttempt((v) => v + 1)}>{cooldownSeconds > 0 ? `${cooldownSeconds} 秒后可重试` : '重试'}</Button>} />}
            {!loading && !error && !candles.some((c) => c.value) && <Empty description="暂无可用行情" />}
            {!loading && !error && candles.some((c) => c.value) && (
            <StockQuotePanel key={`${code}-${date}`} ref={quoteRef} series={priceView?.series || []} basis={priceView?.basis || ''}>
              <CChart
                key={`${code}-${date}-${reset}`}
                height={height}
                onAxisHover={onAxisHover}
                onZoomChange={onZoomChange}
                formatHoverLegend={(name, hoverDate) => hoverAverageLabel(name, hoverDate, candles, [...periods.map((n, i) => ({ name: `MA${n}`, values: ma[i] })), { name: 'DIF', values: macd.dif }, { name: 'DEA', values: macd.dea }, { name: 'MACD', values: macd.histogram }])}
                genOptions={() => ({
                  animation: false,
                  legend: { type: 'scroll', top: 4, data: [...periods.map((n) => `MA${n}`), 'DIF', 'DEA', 'MACD'] },
                  tooltip: {
                    trigger: 'axis',
                    showContent: false,
                    axisPointer: { type: 'cross' },
                  },
                  axisPointer: { link: [{ xAxisIndex: 'all' }] },
                  grid: small ? candleGrids(height, 60, 52).map((grid) => ({ ...grid, right: 20 })) : candleGrids(height, 60, 76),
                  xAxis: [
                    {
                      type: 'category', data: candles.map((c) => c.date), axisLabel: { show: false }, axisTick: { alignWithLabel: true },
                    },
                    {
                      type: 'category', gridIndex: 1, data: candles.map((c) => c.date), axisTick: { show: false }, axisLabel: { show: false },
                    },
                    {
                      type: 'category', gridIndex: 2, data: candles.map((c) => c.date), axisLabel: { hideOverlap: true, formatter: (v: string) => v.slice(5) }, axisTick: { alignWithLabel: true },
                    },
                  ],
                  yAxis: [{
                    scale: true, boundaryGap: ['12%', '12%'], name: `${priceView?.basis}（元）`, splitNumber: 5,
                  }, {
                    scale: true, min: 0, gridIndex: 1, name: '成交量（万手）', nameGap: 16, splitNumber: 1,
                  }, {
                    type: 'value', gridIndex: 2, name: 'MACD(12,26,9)', nameGap: 16, splitNumber: 2, scale: true,
                  }],
                  dataZoom: [{
                    type: 'inside', xAxisIndex: [0, 1, 2], startValue: range.start, endValue: range.end, zoomOnMouseWheel: 'ctrl',
                  },
                  {
                    type: 'slider', xAxisIndex: [0, 1, 2], bottom: 0, height: 22, startValue: range.start, endValue: range.end,
                  }],
                  series: [
                    {
                      type: 'candlestick',
                      name: '日K',
                      markPoint: candleExtremaMarks(colors.text, colors.surfaceMuted),
                      data: candles.map((c) => c.value || ['-', '-', '-', '-']),
                      itemStyle: {
                        color: quoteColors.up, color0: quoteColors.down, borderColor: quoteColors.up, borderColor0: quoteColors.down,
                      },
                      markLine: {
                        silent: true, symbol: ['none', 'none'], lineStyle: { type: 'dashed', color: colors.secondary, opacity: 0.55 }, label: { color: colors.secondary }, data: markerLines,
                      },
                    },
                    ...periods.map((n, i) => ({
                      type: 'line' as const, name: `MA${n}`, data: ma[i], symbol: 'none', connectNulls: false, lineStyle: { width: 1, color: lineColors[i] }, itemStyle: { color: lineColors[i] },
                    })),
                    {
                      type: 'bar', name: '成交量', xAxisIndex: 1, yAxisIndex: 1, data: (priceView?.series || []).map((row) => ({ value: row.vol == null ? null : row.vol / 10000, itemStyle: { color: Number(row.close) >= Number(row.open) ? quoteColors.up : quoteColors.down } })),
                    },
                    ...macdSeries(macd),
                  ],
                })}
              />
            </StockQuotePanel>
            )}
          </>
        )}
        />
        )}
      </div>
    </Modal>
  );
}
