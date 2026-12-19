'use client';

import { useCallback, useState } from 'react';
import {
  Alert, Button, Segmented, Table, Tabs,
} from 'antd';
import CChart from '@/components/CChart';
import { changeClass, numberText } from '@/utils/format';

export interface ChartStock { tsCode: string; name: string; date: string }
interface Trade {
  date: string; code: string; side: string; signal: string; quantity: number;
  price: number; fee: number; pnl: number | null; reason: string;
}
interface Day { date: string; assets: number; cash: number; positions: Record<string, number>; drawdown: number }
interface Event { date: string; code: string; cash?: number; shares?: number; reason?: string; side?: string }
export interface BacktestResult {
  engine: string;
  options: { capital: number; strategyType: string; variant?: 'original' | 'optimized'; holding: number };
  summary: { assets: number; totalReturn: number; drawdown: number; closed: number; winRate: number | null; fees: number };
  daily: Day[];
  benchmark: number[] | null;
  signalCount: number;
  names: Record<string, string>;
  trades: Trade[];
  skips: Event[];
  actions: Event[];
}

const percent = (v: number | null) => (v == null ? '—' : `${numberText(v)}%`);
const direction = (side: string) => (side === 'B' ? '买入' : '卖出');
const money = (v: number | null) => numberText(v);
const events = (r: BacktestResult) => [...r.skips, ...r.actions].sort((a, b) => b.date.localeCompare(a.date));

function download(result: BacktestResult, tab: string) {
  const { trades, daily, names } = result;
  const name = { trades: '成交明细', daily: '每日资产', events: '未成交与权息' }[tab];
  let rows: (string | number | null)[][];
  if (tab === 'trades') {
    rows = [
      ['交易日', '代码', '名称', '方向', '成交价', '股数', '费用含滑点', '平仓盈亏', '原因', '信号日'],
      ...trades.map((r) => [r.date, r.code, names[r.code], direction(r.side), r.price, r.quantity, r.fee, r.pnl, r.reason, r.signal]),
    ];
  } else if (tab === 'daily') {
    rows = [
      ['日期', '总资产', '可用现金', '回撤（%）', '持仓股数'],
      ...daily.map((r) => [r.date, r.assets, r.cash, r.drawdown, JSON.stringify(r.positions)]),
    ];
  } else {
    rows = [
      ['日期', '代码', '名称', '类型', '原因', '分红', '转增股数'],
      ...events(result).map((r) => [r.date, r.code, names[r.code], r.side ? direction(r.side) : '权息', r.reason || '', r.cash ?? null, r.shares ?? null]),
    ];
  }
  const csv = rows.map((row) => row.map((value) => {
    const safe = typeof value === 'string' && /^[\s=+@-]/.test(value) ? `'${value}` : String(value ?? '');
    return `"${safe.replaceAll('"', '""')}"`;
  }).join(',')).join('\r\n');
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob(['\ufeff', csv], { type: 'text/csv;charset=utf-8' }));
  a.download = `${name}-${result.options.strategyType}${result.options.variant === 'optimized' ? '-优化版' : ''}-${daily[0].date}-${daily[daily.length - 1].date}.csv`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

export default function BacktestReport({ result, onStock }: {
  result: BacktestResult;
  onStock: (row: ChartStock, rows: ChartStock[]) => void;
}) {
  const [mode, setMode] = useState('return');
  const [tab, setTab] = useState('trades');
  const {
    summary, daily, names, benchmark, trades, options, engine, signalCount,
  } = result;
  const last = daily[daily.length - 1];
  const reference = benchmark && (benchmark[benchmark.length - 1] / benchmark[0] - 1) * 100;
  const chart = useCallback(() => {
    const line = (name: string, values: number[], color: string) => ({
      name,
      type: 'line',
      showSymbol: false,
      lineStyle: { width: 2 },
      itemStyle: { color },
      data: values.map((v) => Number(v.toFixed(2))),
    });
    const lines = mode === 'return' ? [line('策略收益', daily.map((r) => (r.assets / options.capital - 1) * 100), '#3989ed')]
      : [line('策略回撤', daily.map((r) => r.drawdown), '#da8752')];
    if (benchmark && mode === 'return') lines.push(line('上证综指', benchmark.map((v) => (v / benchmark[0] - 1) * 100), '#9f95d7'));
    return {
      animation: false,
      legend: { top: 0 },
      grid: {
        top: 48, bottom: 38, left: 56, right: 22,
      },
      xAxis: { type: 'category', boundaryGap: false, data: daily.map((d) => d.date) },
      yAxis: { type: 'value', axisLabel: { formatter: '{value}%' } },
      tooltip: { trigger: 'axis', confine: true, valueFormatter: (v: number) => percent(v) },
      series: lines,
    };
  }, [mode, daily, options.capital, benchmark]);
  const stock = (r: Trade) => ({ tsCode: r.code, name: names[r.code], date: r.signal });
  const rows = trades.slice().reverse();
  const notes = events(result);
  const metrics = [
    ['累计收益', percent(summary.totalReturn), changeClass(summary.totalReturn)],
    ['同期上证综指', percent(reference), changeClass(reference)],
    ['最大回撤', percent(summary.drawdown)], ['已平仓胜率', percent(summary.winRate)],
    ['期末资产（元）', money(last.assets)], ['费用含滑点（元）', money(summary.fees)],
    ['已平仓笔数', String(summary.closed)], ['期末持股数', String(Object.keys(last.positions).length)],
  ];
  return (
    <div className="bt-report">
      <div className="bt-details">
        <strong>{`${daily[0].date} 至 ${last.date}`}</strong>
        <span>{`${daily.length} 个交易日`}</span>
        <span>{`${signalCount.toLocaleString()} 个选股信号`}</span>
        {options.variant === 'optimized' && <span>{`${options.strategyType === 'volumeBreakout' ? '优化版 B' : '优化版'}，计划持有${options.holding}日`}</span>}
        <span>{engine}</span>
      </div>
      {!trades.length && <Alert type="info" showIcon message={signalCount ? '区间内没有成交，请检查买入条件、可用资金及未成交记录。' : '区间内没有符合策略的信号，资金保持空仓。'} />}
      {!benchmark && <Alert type="warning" message="区间内上证综指数据不完整，仅展示策略结果。" />}
      <div className="bt-metrics">
        {metrics.map(([title, value, cls]) => (
          <div key={title}>
            <span>{title}</span>
            <strong className={cls}>{value}</strong>
          </div>
        ))}
      </div>
      <div className="bt-chart">
        <Segmented aria-label="图表指标" value={mode} onChange={setMode} options={[{ value: 'return', label: '累计收益' }, { value: 'drawdown', label: '回撤' }]} />
        {/* ECharts merges series by default. The drawdown view must drop the benchmark return. */}
        <CChart key={mode} genOptions={chart} height={316} />
      </div>
      <div className="bt-table-tabs">
        <Tabs
          activeKey={tab}
          onChange={setTab}
          items={[
            { key: 'trades', label: `成交明细（${trades.length}）` },
            { key: 'daily', label: '每日资产' },
            { key: 'events', label: `未成交与权息（${notes.length}）` },
          ]}
        />
        <Button size="small" onClick={() => download(result, tab)}>下载当前明细</Button>
      </div>
      {tab === 'trades' && (
        <Table<Trade>
          rowKey={(r) => r.date + r.code + r.side}
          dataSource={rows}
          size="small"
          scroll={{ x: 1060 }}
          columns={[
            {
              title: '股票',
              width: 172,
              fixed: 'left',
              render: (_, r) => <Button className="bt-stock" type="link" title="查看信号日 K 线" onClick={() => onStock(stock(r), rows.map(stock))}>{`${names[r.code]} ${r.code}`}</Button>,
            },
            { title: '成交日', dataIndex: 'date', width: 110 },
            {
              title: '方向', dataIndex: 'side', width: 65, render: direction,
            },
            {
              title: '成交价', dataIndex: 'price', align: 'right', render: money,
            },
            { title: '股数', dataIndex: 'quantity', align: 'right' },
            {
              title: '费用含滑点', dataIndex: 'fee', align: 'right', render: money,
            },
            {
              title: '平仓盈亏（元）', dataIndex: 'pnl', align: 'right', render: (v) => <span className={changeClass(v)}>{money(v)}</span>,
            },
            { title: '成交原因', dataIndex: 'reason' },
            { title: '信号日', dataIndex: 'signal' },
          ]}
        />
      )}
      {tab === 'daily' && (
        <Table<Day>
          rowKey="date"
          dataSource={daily.slice().reverse()}
          size="small"
          scroll={{ x: 840 }}
          columns={[
            {
              title: '交易日', dataIndex: 'date', fixed: 'left', width: 110,
            },
            {
              title: '总资产（元）', dataIndex: 'assets', render: money, align: 'right', width: 138,
            },
            {
              title: '可用资金（元）', dataIndex: 'cash', render: money, align: 'right', width: 138,
            },
            {
              title: '回撤', dataIndex: 'drawdown', render: percent, align: 'right', width: 95,
            },
            { title: '收盘持仓', render: (_, r) => Object.entries(r.positions).map(([c, q]) => `${names[c]} ${q} 股`).join('、') || '空仓' },
          ]}
        />
      )}
      {tab === 'events' && (
        <Table<Event>
          rowKey={(r) => r.date + r.code + (r.reason || '')}
          dataSource={notes}
          size="small"
          scroll={{ x: 670 }}
          columns={[
            { title: '日期', dataIndex: 'date' },
            { title: '股票', render: (_, r) => `${names[r.code]} ${r.code}` },
            { title: '类型', render: (_, r) => (r.side ? `${direction(r.side)}未成交` : '分红送转') },
            { title: '说明', render: (_, r) => r.reason || `分红 ${numberText(r.cash)} 元，新增 ${r.shares} 股` },
          ]}
        />
      )}
    </div>
  );
}
