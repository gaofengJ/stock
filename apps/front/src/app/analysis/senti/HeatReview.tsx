import { Modal, Radio, Space } from 'antd';
import { useState } from 'react';
import CChart from '@/components/CChart';
import Table from '@/components/DataTable';
import { numberText } from '@/utils/format';
import StockActions from '@/components/StockActions';
import { DataState } from '../components/MarketCharts';
import usePulse from '../components/usePulse';
import {
  Day, HeatRow, keys, labels, performances, Weights,
} from './heat';
import { saveCsv } from '../components/pulse';

const pct = (n: number | null) => (n == null ? '—' : `${numberText(n)}%`);
export function HeatTrend({ row, onClose, date }: { row: HeatRow; onClose: () => void; date: string }) {
  const {
    data, loading, error, retry,
  } = usePulse<{date: string; ranks: Record<string, number>; close: number | null}[]>('heat-trend', { code: row.code }, true);
  const days = (data || []).slice(-20);
  const series = [...keys, 'eod'].map((k) => ({
    type: 'line',
    name: labels[k],
    connectNulls: false,
    data: days.map((d) => d.ranks[k] ?? null),
  }));
  return (
    <Modal open width={920} footer={null} onCancel={onClose} title={`${row.name} 跨平台人气与股价`}>
      <StockActions code={row.code} name={row.name} date={date} />
      <DataState empty={!days.length} error={error || ''} loading={loading} retry={retry}>
        <CChart
          genOptions={() => ({
            legend: { type: 'scroll' },
            tooltip: { trigger: 'axis', renderMode: 'richText' },
            grid: {
              left: 10, right: 16, bottom: 12, top: 64, containLabel: true,
            },
            xAxis: { type: 'category', data: days.map((d) => d.date) },
            yAxis: [
              {
                type: 'value', name: '名次', inverse: true, min: 1, minInterval: 1,
              },
              { type: 'value', name: '收盘价（元）', scale: true },
            ],
            series: [
              ...series,
              {
                type: 'line',
                name: '收盘价',
                yAxisIndex: 1,
                lineStyle: { type: 'dashed' },
                data: days.map((d) => d.close),
              },
            ],
          })}
        />
      </DataState>
      <p className="market-note">
        近 20 个交易日。分榜取盘后最后一次采样，日终榜来自站内历史记录。未上榜或未采集的日期留空，价格为未复权收盘价。
      </p>
    </Modal>
  );
}

export function HeatReview({ weights }: { weights: Weights }) {
  const {
    data, error, retry, loading,
  } = usePulse<Day[]>('heat-review', {}, true);
  const [mode, setMode] = useState('combined');
  const records = performances(data || [], weights, mode);
  const groups = mode === 'eod' ? (['ten', 'twenty'] as const) : (['ten', 'twenty', 'resonance'] as const);
  const rows = records.flatMap((d) => groups.map((k) => ({
    id: d.date + k,
    date: d.date,
    next: d.next,
    slot: d.slot,
    label: { ten: '前 10', twenty: '前 20', resonance: '多榜共振' }[k],
    ...d[k],
  })));
  return (
    <>
      <Space wrap>
        <Radio.Group
          value={mode}
          onChange={(e) => setMode(e.target.value)}
          optionType="button"
          options={[
            { value: 'combined', label: '多平台综合' },
            { value: 'eod', label: '同花顺日终' },
          ]}
        />
        <button
          type="button"
          className="pulse-link"
          disabled={!rows.length}
          onClick={() => saveCsv(`人气复盘-${mode}`, [
            ['榜单日', '次日', '分组', '入选', '有效', '高开率(%)', '平均涨幅(%)', '涨停率(%)', '涨停样本'],
            ...rows.map((r) => [r.date, r.next, r.label, r.total, r.n, r.high, r.avg, r.limit, r.validLimit]),
          ])}
        >
          导出 CSV
        </button>
      </Space>
      <p className="market-note">
        以次一交易日开盘价高于昨收计算高开率，以收盘价等于当日涨停价计算涨停率。无成交、缺行情或涨停价无效时排除对应样本。综合榜按当前权重重算，缺少参与计分的榜单时留空。共振统计要求六张榜数据完整。
      </p>
      {mode === 'combined' && !records.some((r) => r.ten.total) && !loading && (
        <p>尚未积累完整的盘后多平台快照，可先查看同花顺日终复盘。</p>
      )}
      <DataState empty={!rows.length} loading={loading} error={error || ''} retry={retry}>
        <Table
          size="small"
          rowKey="id"
          pagination={false}
          scroll={{ x: 880 }}
          dataSource={rows}
          columns={[
            {
              title: '榜单日',
              dataIndex: 'date',
              render: (v, r) => (
                <>
                  {v}
                  {mode === 'combined' && r.slot != null && (
                    <div className="pulse-minor">
                      {Math.floor(r.slot / 60)}
                      :
                      {String(r.slot % 60).padStart(2, '0')}
                    </div>
                  )}
                </>
              ),
            },
            { title: '次日', dataIndex: 'next', render: (v) => v || '待更新' },
            { title: '分组', dataIndex: 'label' },
            { title: '有效 / 入选', render: (_, r) => (r.total ? `${r.n} / ${r.total}` : '—') },
            { title: '高开率', dataIndex: 'high', render: pct },
            { title: '平均涨幅', dataIndex: 'avg', render: pct },
            { title: '涨停率', render: (_, r) => (r.validLimit ? `${pct(r.limit)} (${r.validLimit} 只)` : '—') },
          ]}
        />
      </DataState>
    </>
  );
}
