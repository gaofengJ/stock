'use client';

import { ReactNode, useCallback, useState } from 'react';
import {
  Alert, Button, Segmented, Select, Table, Tabs,
} from 'antd';
import SelectField from '@/components/SelectField';
import CChart from '@/components/CChart';
import { changeClass, numberText } from '@/utils/format';
import AttributionTable from './AttributionTable';

import {
  chartSequence, parameterChanges, parameterText, tradingStats,
} from './backtest-analysis';
import { rollingStats } from './backtest-validation';
import { readStrategyOptions } from './strategy-state';
import type { TrendOptions } from './strategy-options';

export interface ChartStock { tsCode: string; name: string; date: string; strategy: string; options: TrendOptions }
interface Trade {
  date: string; code: string; side: string; signal: string; quantity: number;
  price: number; fee: number; pnl: number | null; reason: string;
}
interface Day { date: string; assets: number; cash: number; positions: Record<string, number>; drawdown: number }
interface Event { date: string; code: string; cash?: number; shares?: number; reason?: string; side?: string }
export interface BacktestResult {
  engine: string;
  options: { capital: number; strategyType: string; variant?: 'original' | 'optimized'; holding: number; minTurnoverRateF?: number } & Record<string, unknown>;
  summary: { assets: number; totalReturn: number; drawdown: number; closed: number; winRate: number | null; fees: number };
  daily: Day[];
  benchmark: number[] | null;
  benchmarks?: { code: string; name: string; prices: number[] }[];
  openPositions?: Record<string, { marketValue: number; pnl: number }>;
  industries?: Record<string, { code: string; name: string; asOf: string } | null>;
  signalCount: number;
  generatedAt: string;
  dataVersion: string;
  rulesVersion: string;
  signals: { date: string; entry?: string; groups: Record<string, string[]> }[];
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

function saveExperiment(result: BacktestResult) {
  const link = document.createElement('a');
  link.href = URL.createObjectURL(new Blob([JSON.stringify(result)], { type: 'application/json' }));
  link.download = `回测-${result.options.strategyType}-${result.options.variant || 'original'}-${result.daily[0].date}-${result.daily.at(-1)?.date}.json`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}

const parameterLabels: Record<string, string> = {
  strategyType: '策略',
  variant: '版本',
  date: '截止日',
  startDate: '起始日',
  days: '交易日数',
  capital: '初始资金',
  positions: '最多持仓',
  holding: '持有天数',
  rank: '排序',
  sector: '板块',
  entry: '买入时点',
  cashMode: '现金不足时',
  minAmount: '最低成交额（亿）',
  minTurnoverRateF: '换手率门槛（%）',
  stopLoss: '止损（%）',
  takeProfit: '止盈（%）',
  commission: '佣金（%）',
  minimum: '最低佣金（元）',
  stamp: '印花税（%）',
  transfer: '过户费（%）',
  slippage: '滑点（%）',
  breakoutDays: '突破周期',
  volumeDays: '均量周期',
  volumeMultiple: '放量倍数',
  pullbackDays: '回踩周期',
  pullbackBelow: '回踩下限',
  pullbackAbove: '回踩上限',
  contractionRatio: '缩量比例',
  fiveMaMode: '均线模式',
  bullish: '收阳',
  expandingVolume: '放量',
  aboveMa5: '站上五日线',
};

export function ExperimentComparison({
  saved, current, validation,
}: { saved: BacktestResult; current: BacktestResult; validation?: 'cost' | 'forward' }) {
  const forward = validation === 'forward';
  const headings = validation ? ['原回测', forward ? '后续区间' : '成本调整后'] : ['存档', '当前'];
  const changed = parameterChanges(saved.options, current.options);
  const mismatch = [
    !forward && (saved.daily.length !== current.daily.length || saved.daily.some((day, i) => day.date !== current.daily[i].date)) ? '交易日' : '',
    !forward && saved.dataVersion !== current.dataVersion ? '行情批次' : '',
    saved.engine !== current.engine ? '引擎' : '',
    saved.rulesVersion !== current.rulesVersion ? '规则版本' : '',
  ].filter(Boolean);
  const fields = [
    ['totalReturn', '累计收益', '个百分点'], ['drawdown', '最大回撤', '个百分点'],
    ['winRate', '平仓胜率', '个百分点'], ['closed', '已平仓笔数', '笔'], ['fees', '费用含滑点', '元'],
  ] as const;
  return (
    <div className="bt-compare">
      {!!mismatch.length && <Alert type="warning" showIcon message={`${mismatch.join('、')}不同，结果仅供分列查看。`} />}
      <table>
        <caption>{forward ? '分段验证，各自从空仓开始' : '回测对比'}</caption>
        <thead>
          <tr>
            <th>指标</th>
            <th>{headings[0]}</th>
            <th>{headings[1]}</th>
            {!forward && !mismatch.length && <th>{validation ? '调整后减原值' : '当前减存档'}</th>}
          </tr>
        </thead>
        <tbody>
          {forward && (
            <tr>
              <th scope="row">交易日</th>
              {[saved, current].map(({ daily }) => (
                <td key={daily[0].date}>{`${daily[0].date} 至 ${daily[daily.length - 1].date}（${daily.length} 日）`}</td>
              ))}
            </tr>
          )}
          {fields.map(([key, label, unit]) => {
            const a = saved.summary[key]; const b = current.summary[key];
            const digits = key === 'closed' ? 0 : 2;
            const show = (v: number | null) => (v == null ? '—' : `${numberText(v, digits)}${unit === '个百分点' ? '%' : unit}`);
            return (
              <tr key={key}>
                <th scope="row">{label}</th>
                <td>{show(a)}</td>
                <td>{show(b)}</td>
                {!forward && !mismatch.length && <td>{a == null || b == null ? '—' : `${numberText(b - a, digits, true)} ${unit}`}</td>}
              </tr>
            );
          })}
        </tbody>
      </table>
      {changed.length ? (
        <details>
          <summary>{`参数差异（${changed.length} 项）`}</summary>
          <table>
            <thead>
              <tr>
                <th>参数</th>
                <th>{headings[0]}</th>
                <th>{headings[1]}</th>
              </tr>
            </thead>
            <tbody>
              {changed.map((key) => (
                <tr key={key}>
                  <th scope="row">{parameterLabels[key] || key}</th>
                  <td>{parameterText(key, saved.options[key])}</td>
                  <td>{parameterText(key, current.options[key])}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </details>
      ) : <span>参数一致</span>}
    </div>
  );
}

function RollingReview({ result, indexName }: { result: BacktestResult; indexName: string }) {
  return (
    <details className="bt-parameters">
      <summary>滚动收益和最差区间</summary>
      <div className="bt-rolling">
        <table>
          <thead>
            <tr>
              {['交易日数', '窗口数', '盈利占比', `跑赢${indexName}`, '最差收益', '最差区间'].map((label) => <th key={label}>{label}</th>)}
            </tr>
          </thead>
          <tbody>
            {[5, 20, 60].map((size) => {
              const stats = rollingStats(result, size);
              return stats && (
                <tr key={size}>
                  <th scope="row">{size}</th>
                  <td>{stats.count}</td>
                  <td>{percent(stats.positive)}</td>
                  <td>{percent(stats.outperform)}</td>
                  <td className={changeClass(stats.worst.gain)}>{percent(stats.worst.gain)}</td>
                  <td>{`${stats.worst.from} 至 ${stats.worst.to}`}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <p className="bt-note">按收盘资产每次向后移动一个交易日。相邻窗口有重叠，保留原持仓。仅显示有完整起止收盘数据的周期。</p>
    </details>
  );
}

function SignalDetails({ result }: { result: BacktestResult }) {
  const [reason, setReason] = useState('');
  const totals: Record<string, number> = {};
  result.signals.forEach(({ groups }) => {
    Object.entries(groups).forEach(([label, codes]) => {
      if (codes.length) totals[label] = (totals[label] || 0) + codes.length;
    });
  });
  const rows = result.signals.filter(({ groups }) => !reason || groups[reason]?.length);
  return (
    <details className="bt-signals">
      <summary>
        查看
        {result.signalCount.toLocaleString()}
        {' '}
        个信号的去向
      </summary>
      <div className="bt-details">
        <Button size="small" type={!reason ? 'primary' : 'default'} onClick={() => setReason('')}>全部</Button>
        {Object.entries(totals).map(([label, count]) => (
          <Button size="small" type={reason === label ? 'primary' : 'default'} key={label} onClick={() => setReason(label)}>
            {label}
            {' '}
            {count}
          </Button>
        ))}
      </div>
      <p>按信号日归类，每条只计一次。卖出顺延单独列在未成交与权息中。</p>
      <Table
        size="small"
        rowKey="date"
        dataSource={rows}
        pagination={{ pageSize: 10, showSizeChanger: false, hideOnSinglePage: true }}
        columns={[
          { title: '信号日', dataIndex: 'date', width: 110 },
          {
            title: '买入日', dataIndex: 'entry', width: 110, render: (day) => day || '区间外',
          },
          {
            title: '原因和股票',
            render: (_, row) => Object.entries(row.groups).filter(([label, codes]) => codes.length && (!reason || label === reason)).map(([label, codes]) => (
              <details key={label}>
                <summary>
                  {label}
                  {' '}
                  {codes.length}
                  {' '}
                  只
                </summary>
                {codes.map((c) => `${result.names[c] || ''} ${c}`).join('、')}
              </details>
            )),
          },
        ]}
      />
    </details>
  );
}

export default function BacktestReport({ result, onStock, validation }: {
  validation?: ReactNode;
  result: BacktestResult;
  onStock: (row: ChartStock, rows: ChartStock[]) => void;
}) {
  const [mode, setMode] = useState('return');
  const [tab, setTab] = useState('trades');
  const {
    summary, daily, names, trades, options, engine, signalCount,
  } = result;
  const last = daily[daily.length - 1];
  const [selected, setSelected] = useState('000001.SH');
  const choices = result.benchmarks ?? [];
  const index = choices.find((v) => v.code === selected) ?? choices[0];
  const benchmark = index?.prices ?? result.benchmark;
  const indexName = index?.name ?? '上证综指';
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
    if (benchmark && mode === 'return') lines.push(line(indexName, benchmark.map((v) => (v / benchmark[0] - 1) * 100), '#9f95d7'));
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
  }, [mode, daily, options.capital, benchmark, indexName]);
  const chartOptions = {
    ...readStrategyOptions({ get: (key) => (options[key] == null ? null : String(options[key])) }),
    minTurnoverRateF: options.minTurnoverRateF,
    variant: options.variant,
  };
  const stock = (r: Trade) => ({
    tsCode: r.code, name: names[r.code], date: r.signal, strategy: options.strategyType, options: chartOptions,
  });
  const stats = tradingStats(result);
  const rows = trades.slice().reverse();
  const notes = events(result);
  const metrics = [
    ['累计收益', percent(summary.totalReturn), changeClass(summary.totalReturn)],
    [`同期${indexName}`, percent(reference), changeClass(reference)],
    ['超额收益（百分点）', reference == null ? '—' : numberText(summary.totalReturn - reference, 2, true)],
    ['平均收盘仓位', percent(stats.exposure)],
    ['最大回撤', percent(summary.drawdown)], ['已平仓胜率', percent(summary.winRate)],
    ['盈利因子', numberText(stats.profitFactor)], ['最多连续亏损（笔）', summary.closed ? String(stats.maxStreak) : '—'],
    ['期末资产（元）', money(last.assets)], ['费用含滑点（元）', money(summary.fees)],
    ['已平仓笔数', String(summary.closed)], ['期末持股数', String(Object.keys(last.positions).length)],
  ];
  return (
    <div className="bt-report">
      <div className="bt-details">
        <strong>{parameterText('strategyType', options.strategyType)}</strong>
        <span>{`${daily[0].date} 至 ${last.date}`}</span>
        <span>{`${daily.length} 个交易日`}</span>
        <span>{`${signalCount.toLocaleString()} 个选股信号`}</span>
        {options.variant === 'optimized' && <span>{`${options.strategyType === 'volumeBreakout' ? '优化版 B' : '优化版'}，计划持有${options.holding}日`}</span>}
        <span>{engine}</span>
        {choices.length > 1 && (
          <SelectField label="比较基准">
            <Select
              aria-label="比较基准"
              value={index.code}
              options={choices.map(({ code, name }) => ({ value: code, label: name }))}
              onChange={setSelected}
              style={{ width: 132 }}
            />
          </SelectField>
        )}
        <Button size="small" onClick={() => saveExperiment(result)}>保存完整回测</Button>
      </div>
      {!trades.length && <Alert type="info" showIcon message={signalCount ? '区间内没有成交，请检查买入条件、可用资金及未成交记录。' : '区间内没有符合策略的信号，资金保持空仓。'} />}
      {!benchmark && <Alert type="warning" message="区间内缺少完整指数数据，仅展示策略结果。" />}
      <div className="bt-metrics">
        {metrics.map(([title, value, cls]) => (
          <div key={title}>
            <span>{title}</span>
            <strong className={cls}>{value}</strong>
          </div>
        ))}
      </div>
      {validation}
      <details className="bt-parameters">
        <summary>指标口径、实验参数和行情批次</summary>
        <p>超额收益为策略与所选指数同期收益率之差，只列出区间数据完整的指数。平均仓位按各交易日收盘持仓市值占总资产的比重计算，含空仓日。盈利因子为平仓总盈利除以总亏损绝对值，无亏损时不计算。连续亏损按平仓顺序统计。</p>
        <div className="bt-details">
          {Object.entries(options).map(([key, value]) => (
            <span key={key}>
              {parameterLabels[key] || key}
              {' '}
              {parameterText(key, value)}
            </span>
          ))}
        </div>
        <p style={{ overflowWrap: 'anywhere' }}>{`规则版本 ${result.rulesVersion}，行情批次 ${result.dataVersion}，生成时间 ${new Date(result.generatedAt).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai' })}（北京时间）`}</p>
      </details>
      {daily.length > 5 && <RollingReview result={{ ...result, benchmark }} indexName={indexName} />}
      {!!trades.length && <AttributionTable result={result} onStock={onStock} chartOptions={chartOptions} />}
      {result.signals && <SignalDetails result={result} />}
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
              render: (_, r) => <Button className="bt-stock" type="link" title="查看信号日 K 线" onClick={() => onStock(stock(r), chartSequence(rows.map(stock)))}>{`${names[r.code]} ${r.code}`}</Button>,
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
