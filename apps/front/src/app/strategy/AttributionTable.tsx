import { useState } from 'react';
import { Button, Segmented, Table } from 'antd';
import { changeClass, numberText } from '@/utils/format';
import { attribution, drawdownPeriod } from './attribution';
import type { BacktestResult, ChartStock } from './BacktestReport';

const display = (value: number | null) => <span className={changeClass(value)}>{numberText(value)}</span>;

export default function AttributionTable({ result, onStock, chartOptions }: {
  result: BacktestResult;
  onStock: (row: ChartStock, rows: ChartStock[]) => void;
  chartOptions: ChartStock['options'];
}) {
  const [group, setGroup] = useState<'stock' | 'industry'>('stock');
  const [open, setOpen] = useState(false);
  const { rows, top, averageDays } = attribution(result, group);
  const { current, longest } = drawdownPeriod(result.daily);
  const stock = group === 'stock';
  const charts = rows.map((r) => ({
    tsCode: r.key, name: r.name, date: r.signal, strategy: result.options.strategyType, options: chartOptions,
  }));
  return (
    <details className="bt-parameters" onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary>盈亏贡献和持仓风险</summary>
      <div className="bt-details bt-attribution">
        <Segmented
          aria-label="收益归因方式"
          value={group}
          onChange={setGroup}
          options={[{ value: 'stock', label: '按个股' }, { value: 'industry', label: '按行业', disabled: !result.industries }]}
        />
        {top && <span>{`期末占比最高 ${top.name} ${numberText(top.weight)}%`}</span>}
        {averageDays != null && <span>{`平均持有 ${numberText(averageDays)} 个交易日`}</span>}
        <span>{`最长回撤期 ${longest} 个交易日`}</span>
        {!!current && <span>{`期末连续 ${current} 个交易日未回到前高`}</span>}
      </div>
      {open && (
        <Table
          key={group}
          size="small"
          rowKey="key"
          dataSource={rows}
          pagination={{ defaultPageSize: 10, hideOnSinglePage: true }}
          scroll={{ x: 980 }}
          columns={[
            {
              title: stock ? '股票' : '行业',
              fixed: 'left',
              width: 166,
              render: (_, row) => {
                const target = charts.find((r) => r.tsCode === row.key);
                return stock && target ? (
                  <Button type="link" className="bt-stock" title="查看最近信号日 K 线" onClick={() => onStock(target, charts)}>
                    {`${row.name} ${row.key}`}
                  </Button>
                ) : row.name;
              },
            },
            ...(stock && result.industries ? [{ title: '期末行业', dataIndex: 'sector', width: 110 }] : []),
            {
              title: '贡献（百分点）', dataIndex: 'contribution', align: 'right', render: display, width: 128,
            },
            {
              title: '净盈亏（元）', dataIndex: 'net', align: 'right', render: display,
            },
            {
              title: '平仓盈亏', dataIndex: 'realized', align: 'right', render: display,
            },
            {
              title: '持仓盈亏', dataIndex: 'floating', align: 'right', render: display,
            },
            { title: '平仓笔数', dataIndex: 'closed', align: 'right' },
            {
              title: '费用含滑点', dataIndex: 'fee', align: 'right', render: (v) => numberText(v),
            },
            {
              title: '期末占比', dataIndex: 'weight', align: 'right', render: (v) => (v == null ? '—' : `${numberText(v)}%`),
            },
          ]}
        />
      )}
      <p className="bt-note">
        贡献按净盈亏占初始本金计算，已计入费用和权息。期末占比按持仓市值占总资产计算。平均持有日数只统计平仓交易，含买卖两日。
        {result.industries ? '行业按期末可得的同花顺成分归类，缺失或多重归属记为未分类。' : '旧存档缺少行业和持仓估值，相关字段留空。'}
      </p>
    </details>
  );
}
