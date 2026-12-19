import { useState, useEffect, useRef } from 'react';
import {
  Alert, Button, Input, InputNumber, Modal, Popover, Radio, Select, Space, Tag, Tooltip,
} from 'antd';
import type { ColumnsType } from 'antd/es/table';
import Link from '@/components/Interaction';
import Table from '@/components/DataTable';
import { TableView, tableNavigationRows } from '@/components/DataTable/navigation';
import SelectField from '@/components/SelectField';
import { allowedPath } from '@/auth/client';
import { useAccount } from '@/auth/Boundary';
import { changeClass, numberText } from '@/utils/format';
import { DragonList } from '@/api/market';
import { DataState } from '../components/MarketCharts';
import { useMarket } from '../components/MarketContext';
import usePulse from '../components/usePulse';
import { Pool, saveCsv, sealShare } from '../components/pulse';
import {
  combine, defaults, Heat, HeatRow, Item, keys, labels, validWeights, Weights,
} from './heat';
import { HeatReview, HeatTrend } from './HeatReview';
import '../components/pulse.css';

const storage = 'market.heat.weights.v1';
const fmt = (n: number | null | undefined) => (n == null ? '—' : `${numberText(n, 2, true)}%`);
const clock = (at: string) => new Date(at).toLocaleTimeString('zh-CN', { hour12: false, timeZone: 'Asia/Shanghai' });
const views: Record<string, string> = {
  all: '综合热度',
  agree: '多榜共振',
  diff: '榜单分歧',
  rise: '人气异动',
  each: '分榜明细',
  concept: '概念热榜',
  review: '次日复盘',
};
const filters = [
  { label: '全部', value: 'all' },
  { label: '涨停', value: 'limit' },
  { label: '上涨', value: 'up' },
  { label: '下跌', value: 'down' },
  { label: '至少三榜', value: 'resonant' },
];

function WeightDialog({ initial, close, save }: { initial: Weights; close: () => void; save: (v: Weights) => void }) {
  const [draft, setDraft] = useState({ ...initial });
  return (
    <Modal
      open
      title="综合热度权重"
      okText="保存到本机"
      cancelText="取消"
      onCancel={close}
      onOk={() => save(draft)}
      okButtonProps={{ disabled: !validWeights(draft) }}
    >
      <p className="market-note">按各榜权重乘以名次得分后求和，最高分折算为 100。零权重榜仍参与上榜数、共振和分歧统计。仅在零权重榜出现的股票不列入综合榜。至少保留一项正权重。</p>
      <div className="pulse-weights">
        {keys.map((k) => (
          <div style={{ display: 'contents' }} key={k}>
            <span>{labels[k]}</span>
            <InputNumber
              aria-label={`${labels[k]}权重`}
              min={0}
              max={100}
              value={draft[k]}
              onChange={(v) => setDraft({ ...draft, [k]: v ?? 0 })}
            />
          </div>
        ))}
      </div>
      <Button type="link" onClick={() => setDraft({ ...defaults })}>
        恢复默认权重
      </Button>
    </Modal>
  );
}

function Details({ row, jump, missing }: { row: HeatRow; jump: (k: string) => void; missing: string[] }) {
  return (
    <div className="pulse-panel">
      <p>
        最佳第
        {' '}
        {row.best}
        {' '}
        名，平均
        {' '}
        {numberText(row.avg, 1)}
        {' '}
        名。共识度
        {' '}
        {row.consensus ?? '—'}
        。
      </p>
      {keys.map((k) => {
        const v = row.bySource[k];
        const absent = missing.includes(k) ? '未取得' : '未上榜';
        return (
          <div key={k} className="pulse-rank">
            <button className="pulse-link" type="button" onClick={() => jump(k)}>
              {labels[k]}
            </button>
            <div>
              {v ? `第 ${v.rank} 名` : absent}
              {!!v?.change && (
              <div className="pulse-minor">
                变动
                {numberText(v.change, 0, true)}
              </div>
              )}
            </div>
            <div>
              {fmt(v?.pct)}
              {v?.heat != null && (
              <div className="pulse-minor">
                热度
                {numberText(v.heat, 0)}
              </div>
              )}
            </div>
          </div>
        );
      })}
      <p>{row.tags.join('、')}</p>
    </div>
  );
}

export default function HeatBoard() {
  const sort = useRef<TableView<HeatRow> | undefined>(undefined);
  const plateSort = useRef<TableView<Item> | undefined>(undefined);
  const [view, setView] = useState('all');
  const [source, setSource] = useState('hour');
  const [minutes, setMinutes] = useState(5);
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState('all');
  const [weights, setWeights] = useState(defaults);
  const [edit, setEdit] = useState(false);
  const [trend, setTrend] = useState<HeatRow>();
  const [writeFailed, setWriteFailed] = useState(false);
  const { user } = useAccount();
  const { status } = useMarket();
  const canLimits = allowedPath(user, '/analysis/limits');
  const canDragon = allowedPath(user, '/analysis/dragon');
  const canSectors = allowedPath(user, '/analysis/sectors');
  useEffect(() => {
    try {
      const stored = JSON.parse(localStorage.getItem(storage) || 'null');
      if (validWeights(stored)) setWeights(stored);
    } catch {
      setWriteFailed(true);
    }
  }, []);
  const save = (v: Weights) => {
    setWeights(v);
    setEdit(false);
    try {
      localStorage.setItem(storage, JSON.stringify(v));
      setWriteFailed(false);
    } catch {
      setWriteFailed(true);
    }
  };
  const show = view !== 'review';
  const heat = usePulse<Heat>('heat', {}, show, 300000);
  const { data } = heat;
  const date = data?.date || '';
  const closed = !!date && date === status?.latestDate;
  const pools = usePulse<Pool>(
    closed ? 'limit-board' : 'live-limits',
    { date, scope: 'all' },
    show && canLimits && !!date,
    closed ? 0 : 300000,
  );
  const dragon = usePulse<DragonList>('dragon-list', { date }, show && closed && canDragon);
  const pool = !pools.error && pools.data?.ready && pools.data.date === date ? pools.data : null;
  const limits = new Map(pool?.items.map((s) => [s.tsCode, s]));
  const hasUp = pool && !pool.failed.includes('U');
  const hasDown = pool && !pool.failed.includes('D');
  const up = (r: HeatRow) => limits.get(r.code)?.limit === 'U';
  const { rows, comparable } = data ? combine(data, weights, minutes) : { rows: [], comparable: false };
  const text = query.trim().toLowerCase();
  const each = view === 'each';
  const pctOf = (r: HeatRow) => (each ? r.bySource[source]?.pct : r.pct);
  const switchView = (v: string) => {
    sort.current = undefined;
    plateSort.current = undefined;
    setView(v);
    setFilter('all');
    setQuery('');
  };
  const jump = (k: string) => {
    setSource(k);
    switchView('each');
  };
  const listed = rows.filter((r) => {
    if (view === 'all' && !r.raw) return false;
    if (each && !r.ranks[source]) return false;
    if (view === 'agree' && r.count < 3) return false;
    if (view === 'diff' && r.count < 2) return false;
    if (view === 'rise' && !(r.delta != null && r.delta > 0)) return false;
    if (filter === 'up' && !(Number(pctOf(r)) > 0)) return false;
    if (filter === 'down' && !(Number(pctOf(r)) < 0)) return false;
    if (filter === 'limit' && !up(r)) return false;
    if (filter === 'resonant' && r.count < 3) return false;
    return [r.code, r.name, ...r.tags].join(' ').toLowerCase().includes(text);
  });
  if (each) listed.sort((a, b) => a.ranks[source] - b.ranks[source]);
  if (view === 'rise') listed.sort((a, b) => Number(b.delta) - Number(a.delta));
  if (view === 'diff') listed.sort((a, b) => b.sd - a.sd);
  if (view === 'agree') listed.sort((a, b) => b.count - a.count || b.raw - a.raw);
  const plates = (data?.feeds.find((f) => f.key === 'concept')?.rows || []).filter((s) => (s.name + s.code).toLowerCase().includes(text));
  const maxPlate = Math.max(1, ...plates.map((s) => s.heat ?? 0));
  const plateColumns: ColumnsType<Item> = [
    { title: '热度排名', dataIndex: 'rank', sorter: (a, b) => a.rank - b.rank },
    {
      title: '概念板块',
      render: (_, r) => (canSectors ? <Link href={`/analysis/sectors/?kind=N&code=${r.code}`}>{r.name}</Link> : r.name),
    },
    {
      title: '涨跌幅', dataIndex: 'pct', render: fmt, sorter: (a, b) => Number(a.pct) - Number(b.pct),
    },
    {
      title: '热度',
      dataIndex: 'heat',
      render: (n) => (n == null ? '—' : (
        <div className="pulse-strength">
          <span>{numberText(n, 0)}</span>
          <i style={{ width: `${Math.min(100, (n * 100) / maxPlate)}%` }} />
        </div>
      )),
      sorter: (a, b) => Number(a.heat) - Number(b.heat),
    },
    {
      title: '热度变动', dataIndex: 'change', render: (v) => numberText(v, 0, true), sorter: (a, b) => Number(a.change) - Number(b.change),
    },
    { title: '板块表现', dataIndex: 'activity', render: (v) => v || '—' },
    { title: '上榜状态', dataIndex: 'label' },
  ];
  const cardRows = each ? rows.filter((r) => r.ranks[source]) : rows;
  const prices = cardRows.flatMap((r) => (pctOf(r) == null ? [] : [pctOf(r)!]));
  const stats = [
    ['覆盖股票', cardRows.length],
    [
      '涨停 / 跌停',
      `${hasUp ? cardRows.filter(up).length : '—'} / ${hasDown ? cardRows.filter((r) => limits.get(r.code)?.limit === 'D').length : '—'}`,
    ],
    ['上涨 / 下跌', prices.length ? `${prices.filter((p) => p > 0).length} / ${prices.filter((p) => p < 0).length}` : '—'],
    ['平均涨幅', fmt(prices.length ? prices.reduce((a, b) => a + b, 0) / prices.length : null)],
    ['全榜覆盖', data?.failed.some((k) => keys.includes(k)) ? '—' : cardRows.filter((r) => r.count === keys.length).length],
    ['至少三榜', cardRows.filter((r) => r.count >= 3).length],
  ];
  const columns: ColumnsType<HeatRow> = [
    {
      title: each ? '分榜' : '综合',
      width: 78,
      fixed: 'left',
      render: (_, r) => (each ? r.ranks[source] : ((r.raw && r.rank) || '—')),
      sorter: (a, b) => (each ? a.ranks[source] - b.ranks[source] : a.rank - b.rank),
    },
    {
      title: '股票',
      width: 130,
      fixed: 'left',
      render: (_, r) => (
        <Popover
          title={`${r.name} 分榜名次`}
          trigger={['hover', 'click', 'focus']}
          content={<Details row={r} jump={jump} missing={data?.failed || []} />}
        >
          <button type="button" className="pulse-link">
            {r.name}
            <div className="pulse-minor">{r.code}</div>
          </button>
        </Popover>
      ),
    },
    ...(each ? [
      {
        title: '分榜热度',
        width: 115,
        sorter: (a: HeatRow, b: HeatRow) => Number(a.bySource[source].heat) - Number(b.bySource[source].heat),
        render: (_: unknown, r: HeatRow) => numberText(r.bySource[source].heat, 0),
      },
      {
        title: '榜内变动',
        width: 104,
        sorter: (a: HeatRow, b: HeatRow) => Number(a.bySource[source].change) - Number(b.bySource[source].change),
        render: (_: unknown, r: HeatRow) => numberText(r.bySource[source].change, 0, true),
      },
    ] : []),
    ...(view === 'rise'
      ? [{
        title: '名次上升', width: 108, dataIndex: 'delta', sorter: (a: HeatRow, b: HeatRow) => Number(a.delta) - Number(b.delta),
      }]
      : []),
    {
      title: '热度分', width: 100, dataIndex: 'score', sorter: (a, b) => a.raw - b.raw, render: (n) => <b>{numberText(n, 1)}</b>,
    },
    {
      title: '涨跌幅',
      width: 112,
      sorter: (a, b) => Number(pctOf(a)) - Number(pctOf(b)),
      render: (_, r) => <span className={changeClass(pctOf(r))}>{fmt(pctOf(r))}</span>,
    },
    {
      title: '上榜数',
      width: 104,
      sorter: (a, b) => a.count - b.count,
      render: (_, r) => (
        <>
          {r.count}
          <span className="pulse-mark">
            {keys.map((k) => (
              <i key={k} title={labels[k]} className={r.ranks[k] ? 'on' : ''} />
            ))}
          </span>
        </>
      ),
    },
    {
      title: '最佳', width: 82, dataIndex: 'best', sorter: (a, b) => a.best - b.best,
    },
    {
      title: '均位', width: 85, dataIndex: 'avg', sorter: (a, b) => a.avg - b.avg, render: (v) => numberText(v, 1),
    },
    {
      title: <Tooltip title="100 除以（1 加名次标准差除以 7），至少两榜才计算。">共识度</Tooltip>,
      width: 100,
      dataIndex: 'consensus',
      sorter: (a, b) => Number(a.consensus) - Number(b.consensus),
      render: (v) => v ?? '—',
    },
    {
      title: '名次标准差', width: 118, sorter: (a, b) => a.sd - b.sd, render: (_, r) => (r.count < 2 ? '—' : numberText(r.sd, 1)),
    },
    {
      title: '连板与封单占比',
      width: 150,
      render: (_, r) => {
        const info = limits.get(r.code);
        if (!info) return '—';
        const tag = info.limitTimes > 1 ? `${info.limitTimes} 连板` : '涨停';
        const name = { U: tag, Z: '炸板', D: '跌停' }[info.limit];
        return (
          <Link
            href={
              `/analysis/limits/?${new URLSearchParams({ type: info.limit, keyword: r.code, ...(closed ? { date } : { mode: 'live' }) })}`
            }
          >
            {name}
            {' '}
            {info.limit === 'U' && sealShare(info) != null ? `${numberText(sealShare(info))}%` : ''}
          </Link>
        );
      },
    },
    {
      title: '同花顺概念',
      width: 205,
      render: (_, r) => (
        <>
          {r.tags.join('、') || '—'}
          {r.bySource.day?.label && <div className="pulse-minor">{r.bySource.day.label}</div>}
        </>
      ),
    },
    {
      title: '龙虎榜',
      width: 95,
      render: (_, r) => (dragon.data?.codes.includes(r.code) ? <Link href={`/analysis/dragon/?date=${date}&code=${r.code}`}>查看</Link> : '—'),
    },
    {
      title: '走势',
      width: 84,
      render: (_, r) => (
        <button className="pulse-link" type="button" onClick={() => setTrend(r)}>
          趋势
        </button>
      ),
    },
  ];
  const saveRows = () => {
    const file = `${views[view]}-${each ? `${labels[source]}-` : ''}${data?.today}`;
    if (view === 'concept') {
      saveCsv(file, [
        ['热度排名', '概念', '代码', '涨跌幅(%)', '热度', '热度变动', '板块表现', '上榜状态'],
        ...tableNavigationRows(plates, plateColumns, plateSort.current).map((r) => [r.rank, r.name, r.code, r.pct, r.heat, r.change, r.activity, r.label]),
      ]);
    } else {
      saveCsv(file, [
        [
          ...(each ? ['分榜名次', '分榜热度', '榜内变动'] : []),
          '综合排名',
          '名称',
          '代码',
          '热度分',
          '上榜数',
          '最佳',
          '平均名次',
          '共识度',
          '标准差',
          '涨跌幅(%)',
          '概念',
          '连板数',
          '封单占流通比(%)',
          `${minutes}分钟名次提升`,
          ...keys.map((k) => labels[k]),
        ],
        ...tableNavigationRows(listed, columns, sort.current).map((r) => {
          const info = limits.get(r.code);
          return [
            ...(each ? [r.ranks[source], r.bySource[source].heat, r.bySource[source].change] : []),
            r.raw ? r.rank : null,
            r.name,
            r.code,
            r.score,
            r.count,
            r.best,
            r.avg,
            r.consensus,
            r.sd,
            pctOf(r),
            r.tags.join('、'),
            info?.limitTimes,
            info ? sealShare(info) : null,
            r.delta,
            ...keys.map((k) => r.ranks[k]),
          ];
        }),
      ]);
    }
  };
  return (
    <>
      <div className="pulse-tools">
        <Radio.Group
          value={view}
          onChange={(e) => switchView(e.target.value)}
          optionType="button"
          options={Object.entries(views).map(([value, label]) => ({ value, label }))}
        />
        <Button onClick={() => setEdit(true)}>设置权重</Button>
        {show && (
          <>
            <Button
              loading={heat.loading}
              onClick={() => {
                heat.retry();
                pools.retry();
              }}
            >
              刷新
            </Button>
            <Button
              onClick={() => {
                heat.setAuto(!heat.auto);
                pools.setAuto(!heat.auto);
              }}
            >
              {heat.auto ? '暂停自动刷新' : '开启自动刷新'}
            </Button>
          </>
        )}
      </div>
      {edit && <WeightDialog initial={weights} save={save} close={() => setEdit(false)} />}
      {writeFailed && <Alert type="warning" message="本机存储不可用，权重只在当前页面生效。" />}
      {trend && <HeatTrend row={trend} date={date} onClose={() => setTrend(undefined)} />}
      {!show ? (
        <HeatReview weights={weights} />
      ) : (
        <DataState loading={heat.loading && !data} error={heat.error || ''} retry={heat.retry} empty={!data}>
          {data && (
          <>
            <details className="pulse-sources">
              <summary className="pulse-minor">
                {data.today}
                {' '}
                {data.feeds.length > 0 && clock(data.feeds[0].at)}
                {' '}
                北京时间采集，
                {heat.auto ? '每 5 分钟刷新' : '已暂停自动刷新'}
                。查看各榜时间和权重
              </summary>
              <Space wrap size={[8, 6]}>
                {data.feeds.map((f) => (
                  <Tag key={f.key}>
                    {labels[f.key]}
                    {' '}
                    {f.rows.length}
                    {' '}
                    只
                    {' '}
                    {clock(f.at)}
                    {' '}
                    {weights[f.key] != null ? `权重 ${weights[f.key]}` : ''}
                  </Tag>
                ))}
              </Space>
            </details>
            {!!data.failed.length && (
            <Alert type="warning" message={`${data.failed.map((k) => labels[k]).join('、')}暂不可用，综合分仅按已取得的榜单计算。`} />
            )}
            {view === 'all' && rows.length > 0 && !rows.some((r) => r.raw > 0) && (
              <Alert type="warning" message="已设置正权重的榜单全部缺失。可查看其他分榜或调整权重。" />
            )}
            {view === 'concept' ? (
              <>
                <div className="pulse-tools">
                  <Input allowClear placeholder="搜索概念或代码" value={query} onChange={(e) => setQuery(e.target.value)} />
                  <Button disabled={!plates.length} onClick={saveRows}>
                    导出 CSV
                  </Button>
                </div>
                <Table<Item>
                  size="small"
                  rowKey="code"
                  dataSource={plates}
                  pagination={false}
                  scroll={{ x: 820 }}
                  columns={plateColumns}
                  onChange={(_, filters, sorter) => { plateSort.current = { filters, sorter }; }}
                />
              </>
            ) : (
              <>
                <div className="pulse-cards pulse-heat-summary">
                  {stats.map(([l, v]) => (
                    <div className="pulse-card" key={l}>
                      <span>{l}</span>
                      <strong>{!rows.length || (each && data.failed.includes(source)) ? '—' : v}</strong>
                    </div>
                  ))}
                </div>
                <div className="pulse-tools">
                  {each && (
                  <SelectField label="分榜">
                    <Select
                      aria-label="分榜"
                      value={source}
                      onChange={(v) => { sort.current = undefined; setSource(v); }}
                      options={keys.map((k) => ({ value: k, label: labels[k] }))}
                    />
                  </SelectField>
                  )}
                  {view === 'rise' && (
                  <SelectField label="异动周期">
                    <Select
                      aria-label="异动周期"
                      value={minutes}
                      onChange={setMinutes}
                      options={[5, 30, 60].map((n) => ({ value: n, label: `${n} 分钟` }))}
                    />
                  </SelectField>
                  )}
                  <Input allowClear value={query} placeholder="搜索股票、代码或概念" onChange={(e) => setQuery(e.target.value)} />
                  <Radio.Group
                    value={filter}
                    onChange={(e) => setFilter(e.target.value)}
                    options={filters.map((f) => ({ ...f, disabled: f.value === 'limit' && !hasUp }))}
                    optionType="button"
                  />
                  <span>
                    {listed.length}
                    {' '}
                    只
                  </span>
                  <Button disabled={!listed.length} onClick={saveRows}>
                    导出 CSV
                  </Button>
                </div>
                <p className="market-note">
                  悬停或点击股票名查看各榜名次，点击榜名切换分榜。
                  {each ? '当前统计和涨幅采用所选分榜。' : '统计覆盖全部来源，涨幅取各来源中位数。'}
                  涨跌停以
                  {' '}
                  {date}
                  {' '}
                  {closed ? '盘后名单' : '东财行情池'}
                  为准。
                  {!hasUp || !hasDown ? '部分涨跌停数据暂不可用。' : ''}
                  龙虎榜盘后更新。
                  {prices.length < cardRows.length ? `有 ${cardRows.length - prices.length} 只缺少涨幅，已从涨幅统计中排除。` : ''}
                </p>
                {view === 'rise' && !comparable && (
                <Alert
                  type="info"
                  message={`缺少同日 ${minutes} 分钟前可比快照。盘中每 5 分钟采样，缺榜、跨日或休市缺口不推算名次。`}
                />
                )}
                {view === 'diff' && <p className="market-note">至少两榜上榜，按名次标准差从高到低排列。</p>}
                <Table<HeatRow>
                  key={view + source}
                  onChange={(_, filters, sorter) => { sort.current = { filters, sorter }; }}
                  size="small"
                  rowKey="code"
                  columns={columns}
                  scroll={{ x: columns.reduce((sum, col) => sum + Number(col.width), 0) }}
                  pagination={{ pageSize: 50, showSizeChanger: false }}
                  dataSource={listed}
                />
              </>
            )}
          </>
          )}
        </DataState>
      )}
    </>
  );
}
