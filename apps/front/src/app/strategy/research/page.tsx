'use client';

import { useState } from 'react';
import {
  Alert, Button, Segmented, Space,
} from 'antd';
import { useSearchParams } from 'next/navigation';
import Layout from '@/components/Layout';
import { EHeaderMenuKey } from '@/components/Layout/enum';
import Link from '@/components/Interaction';
import useInsight from '../useInsight';
import report from '../../../../public/research/r1.json';
import './research.css';

type WindowKey = '250' | '500' | '1553';
type Result = {
  hits: number; pending: number; mature: number; days: number; matched: number; missing: number;
  mean: number | null; failure: number | null; excess: number | null; alerts: string[];
};
type Group = Record<string, Result[]>;
type Monitor = {
  version: string; sessions: number; measured: number; late: number; through: string | null;
  ranges: Record<string, Group>; months: { end: string; results: Group; width: number }[];
};

const periods = [{ label: '250 日', value: '250' }, { label: '500 日', value: '500' }, { label: '长历史', value: '1553' }];
const starts = { 250: '2025-12-16', 500: '2024-12-05', 1553: '2020-08-03' };
const digits = (n: number | null) => (n == null ? '—' : n.toFixed(2));
function Change({ value, unit = '%' }: { value: number | null; unit?: string }) {
  if (value == null) return <span>—</span>;
  return (
    <span style={{ color: value < 0 ? 'var(--quote-down)' : 'var(--quote-up)' }}>
      {value > 0 && '+'}
      {digits(value)}
      {unit}
    </span>
  );
}

function Tracking({ id, name }: { id: string; name: string }) {
  const {
    data, error, retry, loading,
  } = useInsight<Monitor>('research', { date: report.cutoff });
  const [period, setPeriod] = useState('0');
  const rows = data?.ranges[period]?.[id] || [];
  const alerts = rows[1]?.alerts || [];
  return (
    <section className="sr-watch">
      <h2>冻结后跟踪</h2>
      {error && <Alert type="warning" message={error} action={<Button onClick={retry}>重试</Button>} />}
      {loading && <p>正在读取新增交易日</p>}
      {data && !data.sessions && (
      <p>
        自
        {report.cutoff}
        {' '}
        收盘后开始记录。已积累 0 / 60 个交易日，满 60 日后首次复核。每个信号等 5 个交易日再计算收益。
      </p>
      )}
      {data && data.sessions > 0 && (
        <>
          <p>
            截至
            {data.through}
            ，已累计
            {data.sessions}
            {' '}
            个交易日，结算
            {data.measured}
            {' '}
            日，排除事后补录
            {data.late}
            {' '}
            日。
            {data.sessions < 60 ? '未满 60 日，仅作观察。' : '已满首次复核窗口，参数保持冻结。'}
          </p>
          <Segmented aria-label="新增样本区间" value={period} options={['20', '60', '120', '250', '0'].map((v) => ({ label: v === '0' ? '全部' : `${v} 日`, value: v }))} onChange={(v) => setPeriod(String(v))} />
          <div className="sr-scroll">
            <table>
              <thead>
                <tr>
                  <th>{name}</th>
                  <th>入选</th>
                  <th>已到期</th>
                  <th>待到期</th>
                  <th>缺行情</th>
                  <th>匹配日</th>
                  <th>五日超额</th>
                  <th>跌至少 5%</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((x, i) => (
                  <tr key={i === 0 ? 'original' : 'candidate'}>
                    <th>{i ? '研究候选' : '现行预设'}</th>
                    <td>{x.hits}</td>
                    <td>{x.mature}</td>
                    <td>{x.pending}</td>
                    <td>{x.missing}</td>
                    <td>{x.days}</td>
                    <td><Change value={x.excess} unit=" 个百分点" /></td>
                    <td>{x.failure == null ? '—' : `${digits(x.failure)}%`}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {!!alerts.length && (
          <p>
            候选需复核的日期为
            {alerts.join('、')}
            。当日到期至少 5 只且半数跌幅达到 5%，或匹配超额低于等于 −3 个百分点。
          </p>
          )}
          <details>
            <summary>逐月查看已到期信号</summary>
            {data.months.map((m) => (
              <p key={m.end}>
                {m.end.slice(0, 7)}
                {' '}
                现行超额
                {' '}
                {digits(m.results[id][0].excess)}
                {' '}
                研究超额
                {' '}
                {digits(m.results[id][1].excess)}
                {' '}
                期末宽度
                {' '}
                {digits(m.width)}
                %
              </p>
            ))}
          </details>
        </>
      )}
    </section>
  );
}

type CandidateRow = {tsCode:string;name:string;amount:number;close:number;pctChg:number;turnoverRateF:number;signalVolumeMultiple?:number};
function Evidence({ id, date, code }: { id:string; date:string; code:string }) {
  const key = id.replace('-optimized', '');
  const {
    data, loading, error, retry,
  } = useInsight<CandidateRow[]>('list', {
    date, strategyType: key, includeLabels: false, variant: key === id ? 'original' : 'optimized',
  });
  if (loading) return <p>正在核对当日候选</p>;
  if (error) return <Alert type="warning" message={error} action={<Button onClick={retry}>重试</Button>} />;
  const candidates = [...(data || [])];
  if (key === id) candidates.sort((a, b) => Number(b.amount) - Number(a.amount) || a.tsCode.localeCompare(b.tsCode));
  const index = candidates.findIndex((a) => a.tsCode === code);
  const hit = candidates[index];
  if (!hit) {
    return (
      <p>
        {date}
        {' '}
        的现行默认候选中没有
        {' '}
        {code}
        ，请核对自定义条件。
      </p>
    );
  }
  return (
    <div className="sr-evidence">
      <strong>
        {hit.name}
        {' '}
        {code}
      </strong>
      <p>
        {date}
        {' '}
        全市场默认候选排第
        {' '}
        {index + 1}
        {' '}
        /
        {' '}
        {candidates.length}
        。收盘
        {' '}
        {digits(Number(hit.close))}
        {' '}
        元，涨幅
        {' '}
        {digits(Number(hit.pctChg))}
        %，成交额
        {' '}
        {digits(Number(hit.amount) / 100000)}
        {' '}
        亿元，自由流通换手
        {' '}
        {digits(Number(hit.turnoverRateF))}
        %。
        {hit.signalVolumeMultiple != null && `量比 ${digits(Number(hit.signalVolumeMultiple))}。`}
      </p>
      <p>{report.rows.find((v) => v.id === id)?.formula}</p>
      <Link href={`/strategy/?strategyType=${key}&variant=${key === id ? 'original' : 'optimized'}&date=${date}&code=${code}`}>查看当日行情和后续 K 线</Link>
    </div>
  );
}

export default function StrategyResearch() {
  const params = useSearchParams();
  const code = params.get('code') || '';
  const date = params.get('date') || '';
  const selected = report.rows.find((row) => row.id === params.get('id')) || report.rows[9];
  const [period, setPeriod] = useState<WindowKey>(periods.some((x) => x.value === params.get('period')) ? params.get('period') as WindowKey : '500');
  const [id, setId] = useState(selected.id);
  const row = report.rows.find((r) => r.id === id)!;
  const k = row.windows[period];
  const strategy = id.replace('-optimized', '');
  const query = `strategyType=${strategy}&variant=${strategy === id ? 'original' : 'optimized'}`;
  const change = (pick: string, win: WindowKey) => {
    setId(pick);
    setPeriod(win);
    const extra = pick === id && code && date ? `&date=${encodeURIComponent(date)}&code=${encodeURIComponent(code)}` : '';
    window.history.replaceState(null, '', `?id=${pick}&period=${win}${extra}`);
  };
  return (
    <Layout showAsideMenu={false} headerMenuActive={EHeaderMenuKey.strategy}>
      <main className="strategy-research bg-bg-white">
        <div className="sr-bar">
          <div>
            <h1 className="page-heading">策略研究</h1>
            <p>
              9 个原版与 3 个优化版 截至
              {report.cutoff}
            </p>
          </div>
          <Space wrap size={18}>
            <Link href={`/strategy/?${query}`}>查看候选</Link>
            <Link href={`/strategy/?${query}&view=performance`}>手动回测</Link>
          </Space>
        </div>
        <div className="sr-bar">
          <Segmented aria-label="历史研究区间" options={periods} value={period} onChange={(v) => change(id, v as WindowKey)} />
          <span>
            {starts[period]}
            {' '}
            至
            {' '}
            {report.cutoff}
            ，共
            {' '}
            {period}
            {' '}
            个交易日
          </span>
        </div>
        <section className="sr-focus" aria-live="polite">
          <h2>{row.label}</h2>
          {id === params.get('id') && /^\d{6}\.(SH|SZ|BJ)$/.test(code) && /^\d{4}-\d{2}-\d{2}$/.test(date) && <Evidence id={id} date={date} code={code} />}
          <p>{row.assessment}</p>
          <dl>
            <div>
              <dt>五日匹配超额</dt>
              <dd><Change value={k.excess} unit=" 个百分点" /></dd>
            </div>
            <div>
              <dt>次日开盘至第五日</dt>
              <dd><Change value={k.opened} /></dd>
            </div>
            <div>
              <dt>费用后净收益</dt>
              <dd><Change value={k.net} /></dd>
            </div>
            <div>
              <dt>最大回撤</dt>
              <dd><Change value={k.risk} /></dd>
            </div>
          </dl>
          <details>
            <summary>命中条件与排序</summary>
            <p>
              {row.formula}
              {' '}
              按
              {row.order}
              ，计划持有
              {' '}
              {row.holding}
              {' '}
              日。
            </p>
            <p>
              五日超额的 95% 区间为
              {digits(k.low)}
              {' '}
              至
              {digits(k.high)}
              {' '}
              个百分点。匹配
              {k.matched}
              {' '}
              个股票日，尚未到期
              {k.pending}
              {' '}
              个。
            </p>
          </details>
        </section>
        <div className="sr-bar">
          <h2>版本对比</h2>
          <span>选择策略名称切换研究结论。超额和增益单位为百分点。</span>
        </div>
        <div className="sr-scroll">
          <table>
            <thead><tr>{['策略', '信号日', '入选次数', '可买率', '五日超额', '前五增益', '净收益', '统一执行', '最大回撤'].map((v) => <th key={v}>{v}</th>)}</tr></thead>
            <tbody>
              {report.rows.map((item) => {
                const x = item.windows[period];
                return (
                  <tr key={item.id} className={item.id === id ? 'sr-active' : ''}>
                    <th scope="row"><button type="button" aria-pressed={item.id === id} onClick={() => change(item.id, period)}>{item.label}</button></th>
                    <td>{x.days}</td>
                    <td>{x.hits.toLocaleString('zh-CN')}</td>
                    <td>
                      {digits(x.buy)}
                      %
                    </td>
                    <td><Change value={x.excess} unit="" /></td>
                    <td><Change value={x.lift} unit="" /></td>
                    <td><Change value={x.net} /></td>
                    <td><Change value={x.uniform} /></td>
                    <td>
                      {digits(x.risk)}
                      %
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        <details>
          <summary>数据口径及版本记录</summary>
          <p>按收盘形成信号，同日同板块、相似市值和成交额的未入选股票作对照。前五增益比较当天前五与全名单。次日开盘收益仅含可买样本，未扣交易费用。</p>
          <p>每个窗口独立从 10 万元起算，最多 5 只，次日开盘买入。统一执行使用成交额降序和固定持有 5 日。三段历史相互重叠。</p>
          <p>
            研究版校正了历史异常收盘和复权跳变。形态规则用原价，趋势使用连续复权价。
            {row.label}
            {' '}
            在网站原行情口径下的 500 日净收益为
            {digits(row.original)}
            %。
          </p>
          <Link href="/research/r1.json" download="R1-20261225.json">
            下载
            {report.id}
            {' '}
            研究快照
          </Link>
        </details>
        <section>
          <h2>参数复核</h2>
          <p>
            {row.label}
            {' '}
            的研究候选为「
            {row.candidate}
            」。这项实验只用于观察，现行参数保持不变。
          </p>
          <p>
            按 500 日窗口，先取 200 日筛选，随后三段各 60 日，最后 120 日作历史复核。四段超额变化依次为
            {row.folds.map(digits).join('、')}
            {' '}
            个百分点。多重校正后 q 值为
            {row.q.toFixed(3)}
            。
          </p>
          <div className="sr-grid">
            <div>
              <span>近 500 日净收益</span>
              <p>
                现行
                <Change value={row.windows['500'].net} />
                {' '}
                候选
                <Change value={row.candidateNet} />
              </p>
            </div>
            <div>
              <span>更早 500 日净收益</span>
              <p>
                现行
                <Change value={row.prior} />
                {' '}
                候选
                <Change value={row.priorCandidate} />
              </p>
            </div>
            <div>
              <span>近 500 日费用压力</span>
              <p>
                佣金与滑点加倍
                <Change value={row.stress} />
              </p>
            </div>
          </div>
        </section>
        <Tracking id={id} name={row.label} />
        <p>历史回测不代表未来表现。所有参数调整仅用于研究。</p>
      </main>
    </Layout>
  );
}
