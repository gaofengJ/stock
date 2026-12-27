'use client';

import { useEffect, useRef, useState } from 'react';
import {
  Alert, Button, Collapse, DatePicker, InputNumber, Progress, Segmented, Select, Space,
} from 'antd';
import dayjs from 'dayjs';
import request from '@/api/request';
import { errorMessage } from '@/api/errors';
import SelectField from '@/components/SelectField';
import SectorFilter from '@/components/SectorFilter';
import BacktestReport, { BacktestResult, ChartStock, ExperimentComparison } from './BacktestReport';
import { parameterText, savedSettings } from './backtest-analysis';
import type { OptimizedProfile } from './optimized';
import './backtest.css';

const defaults = {
  capital: 100000,
  positions: 5,
  holding: 5,
  rank: 'amount',
  entry: 'open',
  minAmount: 0,
  cashMode: 'skip',
  takeProfit: 0,
  stopLoss: 0,
  commission: 0.025,
  minimum: 5,
  stamp: 0.05,
  transfer: 0.001,
  slippage: 0.1,
};
type Settings = typeof defaults;
type NumericKey = { [K in keyof Settings]: Settings[K] extends number ? K : never }[keyof Settings];
const choices = (items: string[][]) => items.map(([value, label]) => ({ value, label }));
const ranks = choices([['amount', '成交额从高到低'], ['turnover', '自由流通换手率从高到低'], ['change', '涨幅从高到低']]);
const entries = choices([['open', '次日开盘'], ['close', '次日收盘']]);
const cashModes = choices([['skip', '跳过该笔'], ['reduce', '按可用资金缩量']]);

interface Props {
  filters?: Record<string, unknown>;
  profile?: OptimizedProfile;
  date: string;
  initialRange: string | null;
  strategy: string;
  sector?: string;
  onSector: (value?: string) => void;
  onStock: (row: ChartStock, rows: ChartStock[]) => void;
}
interface Job {
  id: string;
  message: string;
  status: 'queued' | 'running' | 'done' | 'failed';
  percent: number;
  result?: BacktestResult;
}

export default function StrategyBacktest({
  strategy, profile, filters, date, initialRange, sector, onSector, onStock,
}: Props) {
  const [range, setRange] = useState(initialRange === '20' || initialRange === '60' ? initialRange : '250');
  const [end, setEnd] = useState(date);
  const [start, setStart] = useState(dayjs(date).subtract(1, 'year').format('YYYY-MM-DD'));
  const preset = profile ? { ...defaults, holding: profile.holding, rank: profile.rank } : defaults;
  const settingsKey = profile ? strategy : 'original';
  const [overrides, setOverrides] = useState<Record<string, Settings>>({});
  const settings = overrides[settingsKey] ?? preset;
  const setSettings = (value: Settings) => setOverrides((all) => ({ ...all, [settingsKey]: value }));
  const [job, setJob] = useState<Job>();
  const [error, setError] = useState('');
  const [saved, setSaved] = useState<BacktestResult>();
  const reusable = saved && savedSettings(saved.options, strategy, !!profile, preset);
  const [fileError, setFileError] = useState('');
  const openExperiment = async (file: File) => {
    try {
      const report = JSON.parse(await file.text()) as BacktestResult;
      if (!report.rulesVersion || !report.dataVersion || !report.summary || !report.options
          || !report.names || !Array.isArray(report.daily) || !report.daily.length || !Number.isFinite(report.signalCount)
          || !report.daily.every((d) => d?.date && d.positions && Number.isFinite(d.assets) && Number.isFinite(d.drawdown))
          || (report.benchmark != null && !Array.isArray(report.benchmark))
          || ![report.signals, report.trades, report.actions, report.skips].every(Array.isArray)) throw Error();
      setSaved(report);
      setFileError('');
    } catch {
      setFileError('无法读取回测文件，请选择“保存完整回测”生成的 JSON 文件。');
    }
  };
  const [busy, setBusy] = useState(false);
  const runId = useRef(0);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const params = JSON.stringify({
    strategyType: strategy,
    ...filters,
    ...(profile ? { variant: 'optimized' } : {}),
    date: end,
    ...(range === 'custom' ? { startDate: start } : { days: Number(range) }),
    sector,
    ...settings,
  });
  useEffect(() => {
    setJob(undefined); setError(''); setBusy(false);
    return () => { runId.current += 1; clearTimeout(timer.current); };
  }, [params]);

  const run = () => {
    const id = runId.current + 1;
    runId.current = id;
    clearTimeout(timer.current);
    setBusy(true); setJob(undefined); setError('');
    const poll = async (task?: string) => {
      try {
        const { data } = await request.get<Job>(task ? `/strategy/backtest/${task}` : '/strategy/backtest', {
          params: task ? undefined : JSON.parse(params), timeout: 20000,
        });
        if (runId.current !== id) return;
        setJob(data);
        if (data.status === 'queued' || data.status === 'running') {
          timer.current = setTimeout(() => poll(data.id), task ? 1500 : 500);
          return;
        }
        if (data.status === 'failed') setError(data.message);
        setBusy(false);
      } catch (e) {
        if (runId.current !== id) return;
        setBusy(false); setError(errorMessage(e, '回测请求失败，请稍后重试'));
      }
    };
    poll();
  };

  const patch = (fields: Partial<Settings>) => setSettings({ ...settings, ...fields });
  const numeric = (key: NumericKey, label: string, min: number, max: number, precision = 0, step = 1) => (
    <label className="bt-number" htmlFor={`bt-${key}`}>
      <span>{label}</span>
      <InputNumber
        id={`bt-${key}`}
        aria-label={label}
        min={min}
        max={max}
        step={step}
        precision={precision}
        value={settings[key]}
        onChange={(v) => { if (v != null) patch({ [key]: v }); }}
      />
    </label>
  );
  const custom = range === 'custom';
  const changed = !!sector || JSON.stringify(settings) !== JSON.stringify(preset);
  return (
    <section className="backtest" aria-label="策略回测">
      <div className="bt-controls">
        <div className="bt-period">
          <strong>回测周期</strong>
          <Segmented aria-label="回测周期" value={range} onChange={setRange} options={choices([['20', '近20日'], ['60', '近60日'], ['250', '近250日'], ['custom', '自定义']])} />
          {custom ? (
            <DatePicker.RangePicker
              placeholder={['起始日期', '截止日期']}
              value={[dayjs(start), dayjs(end)]}
              disabledDate={(v) => v.isAfter(dayjs(), 'day')}
              allowClear={false}
              onChange={(_, [from, to]) => { if (from && to) { setStart(from); setEnd(to); } }}
            />
          ) : (
            <Space>
              <span>截至</span>
              <DatePicker aria-label="回测截止日期" allowClear={false} value={dayjs(end)} disabledDate={(v) => v.isAfter(dayjs(), 'day')} onChange={(v) => { if (v) setEnd(v.format('YYYY-MM-DD')); }} />
            </Space>
          )}
          <Button className="bt-start" type="primary" onClick={run} loading={busy}>{busy ? '正在回测' : '开始回测'}</Button>
        </div>
        <div className="bt-overview">
          <span>{`本金 ${settings.capital.toLocaleString('zh-CN')} 元`}</span>
          <span>{`最多持有 ${settings.positions} 只`}</span>
          <span>
            {entries.find((v) => v.value === settings.entry)?.label}
            买入
          </span>
          <span>{`${profile?.exit ? '计划' : ''}第 ${settings.holding} 个交易日收盘卖出`}</span>
          {profile && <span>{profile.priority}</span>}
          {profile?.exit && <span>动态止盈止损</span>}
          {settings.takeProfit > 0 && <span>{`止盈 ${settings.takeProfit}%`}</span>}
          {settings.stopLoss > 0 && <span>{`止损 ${settings.stopLoss}%`}</span>}
          {sector && <span>已限定板块</span>}
        </div>
      </div>
      <Collapse
        size="small"
        items={[{
          key: 'settings',
          label: changed ? '高级设置（已调整）' : '高级设置',
          children: (
            <div className="bt-settings">
              <div className="bt-settings-title">
                <strong>资金与持仓</strong>
                <Button size="small" disabled={!changed} onClick={() => { setSettings(preset); onSector(undefined); }}>恢复默认</Button>
              </div>
              <div className="bt-fields">
                {numeric('capital', '初始资金（元）', 1000, 100000000, 0, 10000)}
                {numeric('positions', '最多持股数（1 至 20）', 1, 20)}
                <SelectField label="资金不足时"><Select value={settings.cashMode} options={cashModes} onChange={(cashMode) => patch({ cashMode })} /></SelectField>
              </div>
              <strong>买入条件</strong>
              <div className="bt-fields">
                {profile ? <span>{`候选优先级按${profile.priority}排序`}</span> : <SelectField label="候选优先级"><Select value={settings.rank} onChange={(rank) => patch({ rank })} options={ranks} /></SelectField>}
                <SelectField label="买入时间"><Select value={settings.entry} onChange={(entry) => patch({ entry })} options={entries} /></SelectField>
                {numeric('minAmount', '最低成交额（亿元，0 不额外限制）', 0, 1000000, 2, 0.5)}
              </div>
              <SectorFilter value={sector} onChange={onSector} />
              <strong>卖出条件</strong>
              <div className="bt-fields">
                {numeric('holding', '持有交易日（2 至 60）', 2, 60)}
                {!profile?.exit && numeric('takeProfit', '止盈（%，0 关闭）', 0, 1000, 2)}
                {!profile?.exit && numeric('stopLoss', '止损（%，0 关闭）', 0, 100, 2)}
              </div>
              {profile?.exit && <p>{`${profile.exit}波动单位按信号日近10日平均振幅计算，限制在2%至6%。`}</p>}
              <p>买入当天计为第 1 日。收盘按含买入费用及分红的持仓成本判断止盈止损，触发后从下一交易日开盘尝试卖出。停牌或跌停时顺延。</p>
              <strong>费用与滑点</strong>
              <div className="bt-fields">
                {numeric('commission', '双边佣金（%）', 0, 5, 5, 0.005)}
                {numeric('minimum', '单笔最低佣金（元）', 0, 1000, 2)}
                {numeric('stamp', '卖出印花税（%）', 0, 5, 5, 0.01)}
                {numeric('transfer', '双边过户费（%）', 0, 5, 5, 0.001)}
                {numeric('slippage', '单边滑点（%）', 0, 10, 5, 0.05)}
              </div>
              <p>费率按百分数填写，例如 0.025 表示万分之 2.5。滑点按成交金额计入费用。免佣时请同时将最低佣金设为 0。</p>
            </div>
          ),
        }]}
      />
      {busy && (
        <div role="status" className="bt-progress">
          {job?.message || '正在准备回测'}
          <Progress percent={job?.percent ?? 0} status="active" />
          <small>首次回测可能需要补算历史信号，请稍候。</small>
        </div>
      )}
      {error && <Alert type="error" showIcon message={error} action={<Button onClick={run}>重试</Button>} />}
      <div className="bt-details">
        <label htmlFor="bt-open-file">
          打开已保存的回测
          <input
            id="bt-open-file"
            type="file"
            accept=".json"
            onChange={(e) => {
              const file = e.target.files?.[0]; if (file) openExperiment(file);
              e.target.value = '';
            }}
          />
        </label>
        {saved && <Button size="small" onClick={() => setSaved(undefined)}>关闭存档</Button>}
      </div>
      {fileError && <Alert type="error" message={fileError} showIcon />}
      {saved && (
      <section className="bt-archive">
        <strong>
          {`存档 ${parameterText('strategyType', saved.options.strategyType)} ${saved.options.variant === 'optimized' ? '优化版' : '原版'}`}
        </strong>
        <div className="bt-details">
          {reusable && (
            <Button
              size="small"
              disabled={busy || JSON.stringify(reusable) === JSON.stringify(settings)}
              onClick={() => setSettings(reusable)}
            >
              套用交易设置
            </Button>
          )}
          <span>{reusable ? '保留当前日期、选股条件和板块。修改后手动开始回测。' : '切换到存档对应的策略和版本后可套用交易设置。'}</span>
        </div>
        {job?.result && <ExperimentComparison saved={saved} current={job.result} />}
        <details open={!job?.result}>
          <summary>查看存档结果和参数</summary>
          <BacktestReport result={saved} onStock={onStock} />
        </details>
      </section>
      )}
      {job?.result && <BacktestReport result={job.result} onStock={onStock} />}
      <p className="bt-note">
        {profile ? '使用优化版选股、择时和排序规则。' : '使用当前策略的选股参数。'}
        每次回测从空仓开始，可选 2 至 500 个交易日。按上一交易日总资产等权分配，参考信号日收盘价按百股取整。停牌或涨停时跳过买入，期末持仓按收盘价估值。分红按税前金额计入。日线模拟无法还原排队和部分成交。
      </p>
    </section>
  );
}
