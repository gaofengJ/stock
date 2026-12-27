import { useState } from 'react';
import {
  Alert, Button, DatePicker, InputNumber, Progress, Segmented,
} from 'antd';
import dayjs from 'dayjs';
import BacktestReport, { BacktestResult, ChartStock, ExperimentComparison } from './BacktestReport';
import { Check, validationParams } from './backtest-validation';
import useBacktest from './useBacktest';

export default function BacktestValidation({ base, onStock }: {
  base: BacktestResult;
  onStock: (row: ChartStock, rows: ChartStock[]) => void;
}) {
  const last = base.daily[base.daily.length - 1].date;
  const [check, setCheck] = useState<Check>('forward');
  const [end, setEnd] = useState(dayjs().format('YYYY-MM-DD'));
  const original = { commission: Number(base.options.commission), slippage: Number(base.options.slippage) };
  const [costs, setCosts] = useState(original);
  const {
    job, busy, error, run,
  } = useBacktest(JSON.stringify(validationParams(base, check, end, costs)));
  const forward = check === 'forward';
  const unchanged = original.commission === costs.commission && original.slippage === costs.slippage;
  const target = job?.result;
  const [showDetails, setShowDetails] = useState(false);
  const feeField = (key: keyof typeof costs, label: string, max: number, step: number) => (
    <label className="bt-number" htmlFor={`check-${key}`}>
      <span>{`${label}（原值 ${original[key]}%）`}</span>
      <InputNumber
        id={`check-${key}`}
        min={0}
        max={max}
        precision={5}
        step={step}
        value={costs[key]}
        disabled={busy}
        onChange={(value) => { if (value != null) setCosts({ ...costs, [key]: value }); }}
      />
    </label>
  );
  return (
    <details className="bt-validation">
      <summary>验证策略</summary>
      <div className="bt-settings">
        <div className="bt-details">
          <Segmented
            aria-label="验证方式"
            disabled={busy}
            value={check}
            options={[{ label: '后续区间', value: 'forward' }, { label: '成本敏感性', value: 'cost' }]}
            onChange={setCheck}
          />
          <span>{`原回测 ${base.daily[0].date} 至 ${last}`}</span>
        </div>
        {forward ? (
          <>
            <div className="bt-details">
              <span>验证截止日</span>
              <DatePicker
                aria-label="验证截止日"
                disabled={busy}
                allowClear={false}
                value={dayjs(end)}
                disabledDate={(v) => !v.isAfter(dayjs(last), 'day') || v.isAfter(dayjs(), 'day')}
                onChange={(v) => { if (v) setEnd(v.format('YYYY-MM-DD')); }}
              />
            </div>
            <p>沿用原参数，从原回测结束后的首个交易日空仓开始。需有 2 至 500 个已收盘交易日。若用这段数据调过参，请换用更新的日期验证。</p>
          </>
        ) : (
          <>
            <div className="bt-fields">
              {feeField('commission', '双边佣金 %', 5, 0.005)}
              {feeField('slippage', '单边滑点 %', 10, 0.05)}
            </div>
            <p>调整佣金或滑点后重新撮合，保留原日期、最低佣金和其他参数。可用资金变化可能影响成交。</p>
          </>
        )}
        <div className="bt-details">
          <Button type="primary" onClick={() => { setShowDetails(false); run(); }} loading={busy} disabled={forward ? end <= last : unchanged}>运行验证</Button>
          {forward && end <= last && <span>当前没有后续日期，可先回测更早的区间。</span>}
          {busy && <span role="status">{job?.message || '正在准备验证'}</span>}
        </div>
        {busy && <Progress percent={job?.percent ?? 0} status="active" />}
        {error && <Alert type="error" showIcon message={error} />}
        {target && (
          <div aria-live="polite">
            <ExperimentComparison saved={base} current={target} validation={check} />
            <details onToggle={(event) => setShowDetails(event.currentTarget.open)}>
              <summary>查看验证明细和保存结果</summary>
              {showDetails && <BacktestReport result={target} onStock={onStock} />}
            </details>
          </div>
        )}
      </div>
    </details>
  );
}
