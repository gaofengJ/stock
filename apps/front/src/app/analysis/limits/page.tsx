'use client';

import SelectField from '@/components/SelectField';
import Link, { InteractionButton } from '@/components/Interaction';

import { useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { useAccount } from '@/auth/Boundary';
import { allowedPath } from '@/auth/client';
import {
  Alert, Button, Input, Select, Space, Tabs, Tooltip,
} from 'antd';
import type { ColumnsType } from 'antd/es/table';
import HelpTooltip from '@/components/HelpTooltip';
import Table from '@/components/DataTable';
import { TableView, tableNavigationRows } from '@/components/DataTable/navigation';
import { changeClass, scaledNumber } from '@/utils/format';
import { DragonList, LimitRow } from '@/api/market';
import SectorFilter from '@/components/SectorFilter';
import { updatePageQuery } from '@/utils/update-page-query';
import SectorLinks from '@/components/SectorLinks';
import { StockIdentity } from '@/components/StockActions';
import LiveBoards from './LiveBoards';
import usePulse from '../components/usePulse';
import {
  Pool, PoolRow, exportPool, isOne, isResealed, sealShare,
} from '../components/pulse';
import PoolCards from './PoolCards';
import RiskStatus from './RiskStatus';
import ThemeReview from './ThemeReview';
import './limits.sass';
import { RiskTags, useWorkbench } from '../../basic/components/workbench';
import LegacyPage from './LegacyPage';
import MarketCompatibility from '../components/MarketCompatibility';
import MarketShell from '../components/MarketShell';
import useMarketData from '../components/useMarketData';
import { DataState, numberText, SectionTitle } from '../components/MarketCharts';
import DragonDrawer from '../components/DragonDrawer';
import { useMarket } from '../components/MarketContext';
import { linkedLimitType } from '../components/market-navigation';

const defaultColumns = [
  'risk',
  'pctChg',
  'limitTimes',
  'topics',
  'firstTime',
  'lastTime',
  'openTimes',
  'fdAmount',
  'sealShare',
  'amount',
  'totalMv',
  'floatMv',
];
const fieldNames: Record<string, string> = {
  risk: '风险提示',
  pctChg: '涨跌幅',
  limitTimes: '连板数',
  topics: '所属概念',
  industry: '所属行业',
  close: '收盘价',
  upStat: '近期涨停记录',
  firstTime: '首次封板',
  lastTime: '最后封板',
  openTimes: '开板次数',
  turnoverRatio: '换手率',
  amount: '成交额',
  totalMv: '总市值',
  sealShare: '封单占流通比',
  fdAmount: '封单额',
  floatMv: '流通市值',
};
// Minimum widths keep compact values readable; text columns get more of the spare space.
const columnSizing: Record<string, { width: number; grow: number }> = {
  stock: { width: 160, grow: 0 },
  risk: { width: 184, grow: 0.4 },
  topics: { width: 260, grow: 3 },
  industry: { width: 130, grow: 1.2 },
  pctChg: { width: 96, grow: 0.4 },
  limitTimes: { width: 80, grow: 0.2 },
  close: { width: 96, grow: 0.4 },
  upStat: { width: 116, grow: 0.5 },
  firstTime: { width: 96, grow: 0.4 },
  lastTime: { width: 96, grow: 0.4 },
  openTimes: { width: 80, grow: 0.2 },
  turnoverRatio: { width: 96, grow: 0.4 },
  amount: { width: 112, grow: 0.4 },
  totalMv: { width: 116, grow: 0.4 },
  sealShare: { width: 130, grow: 0.4 },
  fdAmount: { width: 104, grow: 0.4 },
  floatMv: { width: 120, grow: 0.4 },
  action: { width: 72, grow: 0.2 },
};

const monitorInterval = (pool?: Pool) => (pool?.active === false ? 300000 : 10000);

function LimitsPage() {
  const params = useSearchParams();
  const keyword = params.get('keyword') || '';
  const type = linkedLimitType(params.get('type'));
  const live = params.get('mode') === 'live';
  const themeView = !live && !params.has('type');
  const detailTab = themeView ? 'themes' : type;
  const quick = type === 'U' ? params.get('show') : null;
  const sector = params.get('sector') || undefined;
  const requestedHeight = Number(params.get('height'));
  const height = [1, 2, 3, 4].includes(requestedHeight) ? requestedHeight : undefined;
  const [visibleColumns, setVisibleColumns] = useState(defaultColumns);
  const {
    date, scope, marketLink, status,
  } = useMarket();
  const filter = (changes: Record<string, string | undefined>) => updatePageQuery({ date, scope, ...changes });
  const resultsRef = useRef<HTMLDivElement>(null);
  const [tableWidth, setTableWidth] = useState(0);
  useEffect(() => {
    const element = resultsRef.current;
    if (!element) return undefined;
    const observer = new ResizeObserver(([entry]) => setTableWidth(entry.contentRect.width));
    observer.observe(element);
    return () => observer.disconnect();
  }, [date, themeView, live]);
  const [stock, setStock] = useState<LimitRow | null>(null);
  const risks = useWorkbench('risk', { date }, !!date && !themeView && !live);
  const { user } = useAccount();
  const canReadDragon = allowedPath(user, '/analysis/dragon');
  const dragonHref = (code?: string) => marketLink('/analysis/dragon', { ...(sector ? { sector } : {}), ...(code ? { code } : {}) });
  const dragon = useMarketData<DragonList>('dragon-list', { days: 20 }, !themeView && !live);
  const dragonCodes = new Set(dragon.data?.codes || []);
  const {
    data, loading, error, retry, auto, setAuto,
  } = usePulse<Pool>(
    live ? 'live-limits' : 'limit-board',
    { date: live ? undefined : date, scope, sector },
    !themeView && !!date,
    live ? monitorInterval : 0,
  );
  const activeDate = data?.date || date;
  const tableKey = JSON.stringify([live, activeDate, type, height, keyword, sector]);
  const sort = useRef<{ key: string; view: TableView<PoolRow> } | undefined>(undefined);
  const rows = (data?.items || []).filter((r) => {
    if (r.limit !== type) return false;
    if (
      keyword
      && ![r.tsCode, r.name, r.industry, r.eastIndustry, ...(r.topics || []).map((t) => t.name)].join(' ').toLowerCase().includes(keyword.toLowerCase())
    ) return false;
    if (type === 'U' && height && (height === 4 ? r.limitTimes < 4 : r.limitTimes !== height)) return false;
    if (quick === 'one') return isOne(r);
    if (quick === 'chain') return r.limitTimes >= 2;
    if (quick === 'resealed') return isResealed(r);
    return true;
  });
  const incomplete = data?.failed.includes(type);
  const raw = (v: unknown) => (v === null || v === undefined || v === '' ? '—' : String(v));
  const amount = (v: string | null) => scaledNumber(v, 100000000);
  const riskData = risks.data?.date === date ? risks.data : null;
  const optionalFields = Object.entries(fieldNames).filter(
    ([key]) => (!live || key !== 'risk')
      && (type === 'U' || !['limitTimes', 'upStat', 'sealShare'].includes(key))
      && !(live && type === 'Z' && ['lastTime', 'fdAmount'].includes(key))
      && !(live && type === 'D' && key === 'firstTime'),
  );
  const allColumns: ColumnsType<PoolRow> = [
    {
      title: '股票',
      key: 'stock',
      fixed: 'left',
      render: (_, r) => <StockIdentity code={r.tsCode} name={r.name} date={activeDate} />,
    },
    {
      title: '风险提示',
      key: 'risk',
      render: (_, r) => <RiskTags data={riskData} code={r.tsCode} date={date} showSourceState={false} compact />,
    },
    {
      title: '所属行业',
      key: 'industry',
      render: (_, r) => (r.industries?.length || !r.eastIndustry
        ? <SectorLinks stock={r} date={live ? status?.latestDate || undefined : date} />
        : (
          <span>
            {r.eastIndustry}
            （东财）
          </span>
        )),
    },
    {
      title: (
        <span>
          所属概念
          <HelpTooltip label="所属概念" title="展示同花顺概念分类；当日涨停原因需结合相关公告与市场信息核实。" />
        </span>
      ),
      key: 'topics',
      render: (_, r) => (
        <>
          {(!live || !!r.topics?.length) && <SectorLinks stock={r} type="N" moves={data?.changes} date={data?.sectorDate || date} />}
          {live && <LiveBoards code={r.tsCode} date={activeDate} />}
        </>
      ),
    },
    {
      title: '涨跌幅',
      dataIndex: 'pctChg',
      align: 'right',
      render: (v) => (
        <span className={changeClass(v)}>
          {numberText(v, 2, true)}
          {v == null ? '' : '%'}
        </span>
      ),
      sorter: (a, b) => Number(a.pctChg) - Number(b.pctChg),
    },
    {
      title: live ? '现价(元)' : '收盘价(元)',
      dataIndex: 'close',
      sorter: (a, b) => Number(a.close) - Number(b.close),
      align: 'right',
      render: (v) => numberText(v),
    },
    {
      title: '连板数',
      dataIndex: 'limitTimes',
      align: 'center',
      render: (v) => <strong>{raw(v)}</strong>,
      sorter: (a, b) => a.limitTimes - b.limitTimes,
    },
    {
      title: '近期涨停记录',
      dataIndex: 'upStat',
      align: 'center',
      render: (v: string | null) => (v?.includes('/') ? `${v.split('/')[1]}天${v.split('/')[0]}板` : raw(v)),
    },
    {
      title: '首次封板',
      dataIndex: 'firstTime',
      sorter: (a, b) => String(a.firstTime || '').localeCompare(b.firstTime || ''),
      align: 'center',
      render: raw,
    },
    {
      title: '最后封板',
      dataIndex: 'lastTime',
      sorter: (a, b) => String(a.lastTime || '').localeCompare(b.lastTime || ''),
      defaultSortOrder: type === 'U' ? 'descend' : undefined,
      align: 'center',
      render: raw,
    },
    {
      title: '开板次数',
      dataIndex: 'openTimes',
      sorter: (a, b) => Number(a.openTimes) - Number(b.openTimes),
      align: 'center',
      render: raw,
    },
    {
      title: '换手率(%)',
      dataIndex: 'turnoverRatio',
      sorter: (a, b) => Number(a.turnoverRatio) - Number(b.turnoverRatio),
      align: 'right',
      render: (v) => numberText(v),
    },
    {
      title: '成交额(亿)',
      dataIndex: 'amount',
      align: 'right',
      render: amount,
      sorter: (a, b) => Number(a.amount) - Number(b.amount),
    },
    {
      title: '总市值(亿)',
      dataIndex: 'totalMv',
      align: 'right',
      render: amount,
      sorter: (a, b) => Number(a.totalMv) - Number(b.totalMv),
    },
    {
      title: '封单占流通比',
      key: 'sealShare',
      align: 'right',
      render: (_, r) => (sealShare(r) == null ? '—' : `${numberText(sealShare(r))}%`),
      sorter: (a, b) => (sealShare(a) ?? -1) - (sealShare(b) ?? -1),
    },
    {
      title: '封单额(亿)',
      dataIndex: 'fdAmount',
      sorter: (a, b) => Number(a.fdAmount) - Number(b.fdAmount),
      align: 'right',
      render: amount,
    },
    {
      title: '流通市值(亿)',
      dataIndex: 'floatMv',
      sorter: (a, b) => Number(a.floatMv) - Number(b.floatMv),
      align: 'right',
      render: amount,
    },
    {
      title: canReadDragon ? <Link href={dragonHref()}>龙虎榜</Link> : '龙虎榜',
      key: 'action',
      fixed: 'right',
      align: 'center',
      render: (_, r) => {
        if (dragon.loading) return <span className="quote-flat">核对中</span>;
        if (dragon.error) {
          return (
            <Tooltip title="榜单查询失败">
              <Button type="default" size="small" onClick={dragon.retry}>
                重试
              </Button>
            </Tooltip>
          );
        }
        if (!dragonCodes.has(r.tsCode)) {
          return (
            <Tooltip title="当日未上榜">
              <span className="quote-flat">—</span>
            </Tooltip>
          );
        }
        return canReadDragon ? (
          <Link href={dragonHref(r.tsCode)} aria-label={`查看${r.name}龙虎榜`}>
            查看
          </Link>
        ) : (
          <InteractionButton intent="preview" onClick={() => setStock(r)}>
            查看
          </InteractionButton>
        );
      },
    },
  ];
  const order = [
    'stock',
    'pctChg',
    'limitTimes',
    'risk',
    'topics',
    'industry',
    'close',
    'upStat',
    'firstTime',
    'lastTime',
    'openTimes',
    'turnoverRatio',
    'amount',
    'fdAmount',
    'sealShare',
    'totalMv',
    'floatMv',
    'action',
  ];
  const selectedColumns = allColumns
    .map((column) => ({ ...column, key: String(column.key || ('dataIndex' in column ? column.dataIndex : '')) }))
    .filter(
      (column) => column.key === 'stock'
        || (!live && column.key === 'action')
        || (visibleColumns.includes(column.key) && optionalFields.some(([key]) => key === column.key)),
    )
    .sort((a, b) => order.indexOf(a.key) - order.indexOf(b.key));
  const minimumWidth = selectedColumns.reduce((sum, column) => sum + columnSizing[column.key].width, 0);
  const totalGrow = selectedColumns.reduce((sum, column) => sum + columnSizing[column.key].grow, 0);
  const spareWidth = Math.max(0, tableWidth - 16 - minimumWidth);
  const columns = selectedColumns.map((column) => ({
    ...column,
    width: columnSizing[column.key].width + Math.floor((spareWidth * columnSizing[column.key].grow) / (totalGrow || 1)),
    className: ['stock', 'topics', 'industry', 'risk'].includes(column.key) ? undefined : 'limits-value-cell',
  }));
  return (
    <MarketShell dateFilter={!live} title="涨停复盘" path="/analysis/limits">
      <div className="limits-review-content">
        <Tabs
          className="market-tabs limits-tabs"
          activeKey={live ? 'monitor' : detailTab}
          onChange={(value) => (value === 'monitor'
            ? filter({
              mode: 'live', type: 'U', show: undefined, height: undefined,
            })
            : filter({
              type: value === 'themes' ? undefined : value, height: undefined, show: undefined, mode: undefined,
            }))}
          items={[
            { key: 'themes', label: '题材复盘' },
            { key: 'U', label: '涨停明细' },
            { key: 'Z', label: '炸板明细' },
            { key: 'D', label: '跌停明细' },
            { key: 'monitor', label: '盘中监控' },
          ]}
        />
        {live && (
          <div className="pulse-tools">
            {['U', 'Z', 'D'].map((k, i) => (
              <Button
                key={k}
                type={type === k ? 'primary' : 'default'}
                onClick={() => filter({ type: k, height: undefined, show: undefined })}
              >
                {['涨停池', '炸板池', '跌停池'][i]}
              </Button>
            ))}
            <span>
              东财
              {' '}
              {data?.date}
              {' '}
              {data && (data.active ? '交易时段' : '非交易时段')}
              {' '}
              {data?.at && new Date(data.at).toLocaleTimeString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false })}
            </span>
            <Button loading={loading} onClick={retry}>
              刷新
            </Button>
            <Button onClick={() => setAuto(!auto)}>{auto ? '暂停刷新' : '自动刷新'}</Button>
            <span className="pulse-minor">交易时段每 10 秒刷新，休市时行情缓存 5 分钟。</span>
          </div>
        )}
        {!themeView && !error && data?.ready && (
          <>
            <PoolCards pool={data} />
            <p className="market-note">
              按市场和板块范围统计。悬停或点击卡片查看明细。
              {data.sectorDate ? `概念按同花顺 ${data.sectorDate} 日线涨幅排序。` : '当日同花顺板块涨幅暂缺。'}
              {live && '悬停「东财板块」查看最新涨幅。'}
            </p>
          </>
        )}
        {!!data?.failed.length && (
          <Alert
            type="warning"
            message={`${data.failed.map((k) => ({ U: '涨停', Z: '炸板', D: '跌停' })[k]).join('、')}池暂不可用，相关统计留空。`}
          />
        )}
        <div className="market-filter-row limits-filters">
          <SectorFilter value={sector} onChange={(value) => filter({ sector: value })} />
          <Input.Search
            className="market-filter-keyword limits-keyword"
            allowClear
            placeholder={themeView ? '股票名称／代码' : '名称／代码／板块'}
            key={keyword}
            defaultValue={keyword}
            onChange={(event) => {
              if (!event.target.value && keyword) filter({ keyword: undefined });
            }}
            onSearch={(value) => filter({ keyword: value.trim() })}
          />
          {type === 'U' && (
            <SelectField label="连板数">
              <Select
                className="limits-height-filter"
                aria-label="连板数筛选"
                allowClear
                placeholder="全部"
                value={height}
                onChange={(value) => filter({ height: value ? String(value) : undefined })}
                options={[
                  { value: 1, label: '首板' },
                  { value: 2, label: '二板' },
                  { value: 3, label: '三板' },
                  { value: 4, label: '四板及以上' },
                ]}
              />
            </SelectField>
          )}
          {!themeView
            && type === 'U'
            && [
              ['chain', '仅看连板'],
              ['one', '仅看一字板'],
              ['resealed', '仅看回封'],
            ].map(([k, label]) => (
              <Button
                key={k}
                type={quick === k ? 'primary' : 'default'}
                onClick={() => filter({ show: quick === k ? undefined : k, height: undefined })}
              >
                {label}
              </Button>
            ))}
        </div>
        {themeView ? (
          <ThemeReview key={`${date}:${scope}`} keyword={keyword} height={height} sector={sector} />
        ) : (
          <>
            {!live && (
              <RiskStatus
                data={riskData}
                loading={risks.loading}
                error={risks.error}
                retry={risks.retry}
                pollingStopped={risks.pollingStopped}
                recovering={risks.recovering}
              />
            )}
            <div className="limits-table-toolbar">
              <SectionTitle
                title={incomplete ? '股票列表' : `股票列表（${rows.length}）`}
                description={live ? '东财公开池按最新状态展示。' : '非ST样本，涨停与炸板按收盘状态区分。可通过展示列查看其他指标。'}
              />
              <Space wrap>
                <Button size="small" disabled={!rows.length || !!error} onClick={() => exportPool(tableNavigationRows(rows, columns, sort.current?.key === tableKey ? sort.current.view : undefined), activeDate, type)}>
                  导出 CSV
                </Button>
                <SelectField label="显示列">
                  <Select
                    placeholder="请选择"
                    aria-label="展示列"
                    mode="multiple"
                    maxTagCount={0}
                    maxTagPlaceholder={(omitted) => `已选 ${omitted.length} 项`}
                    style={{ width: 150 }}
                    value={visibleColumns.filter((key) => optionalFields.some(([field]) => field === key))}
                    onChange={(keys) => setVisibleColumns([...keys, ...visibleColumns.filter((key) => !optionalFields.some(([field]) => field === key))])}
                    options={optionalFields.map(([value, label]) => ({ value, label }))}
                  />
                </SelectField>
                <Button size="small" onClick={() => setVisibleColumns(defaultColumns)}>
                  恢复默认列
                </Button>
              </Space>
            </div>
            <div className="limits-results" ref={resultsRef}>
              <DataState loading={loading && !data} error={error || ''} retry={retry} empty={!data?.ready || !!incomplete}>
                <Table<PoolRow>
                  key={tableKey}
                  onChange={(_, filters, sorter) => { sort.current = { key: tableKey, view: { filters, sorter } }; }}
                  locale={{ emptyText: keyword || height || sector || quick ? '没有符合筛选条件的股票' : '该范围当日无此类事件' }}
                  rowKey="tsCode"
                  dataSource={rows}
                  size="small"
                  tableLayout="fixed"
                  bordered
                  scroll={{ x: columns.reduce((sum, column) => sum + Number(column.width), 0) }}
                  pagination={false}
                  columns={columns}
                />
              </DataState>
            </div>
            <DragonDrawer stock={stock} date={date} close={() => setStock(null)} />
          </>
        )}
      </div>
    </MarketShell>
  );
}

export default function Page() {
  return (
    <MarketCompatibility legacy={<LegacyPage />}>
      <LimitsPage />
    </MarketCompatibility>
  );
}
