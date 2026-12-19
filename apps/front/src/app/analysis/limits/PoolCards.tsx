import { Popover } from 'antd';
import { changeClass, numberText, scaledNumber } from '@/utils/format';
import {
  Pool, PoolRow, sealShare, summarize,
} from '../components/pulse';
import '../components/pulse.css';

function Names({ rows, field }: { rows: PoolRow[]; field?: (r: PoolRow) => React.ReactNode }) {
  return (
    <div className="pulse-names">
      {rows.length
        ? rows.map((r) => (
          <span key={r.tsCode}>
            {r.name}
            {' '}
            {field?.(r)}
          </span>
        ))
        : '无'}
    </div>
  );
}
const pct = (r: PoolRow) => (
  <b className={changeClass(r.pctChg)}>
    {numberText(r.pctChg, 2, true)}
    %
  </b>
);
const fund = (r: PoolRow) => (r.fdAmount == null ? '—' : `${scaledNumber(r.fdAmount, 10000)}万`);
const share = (r: PoolRow) => (sealShare(r) == null ? '—' : `${numberText(sealShare(r))}%`);

export default function PoolCards({ pool }: { pool: Pool }) {
  const {
    up, down, broken, rate, one, chains, industries, industrySource, total, funded, resealed,
  } = summarize(pool);
  const missing = (key: string) => pool.failed.includes(key);
  const leaders = chains.length ? chains : up.filter((r) => r.limitTimes === 1).sort((a, b) => Number(b.fdAmount) - Number(a.fdAmount));
  const highest = leaders[0]?.limitTimes;
  const levels = Array.from(new Set(chains.map((r) => r.limitTimes)));
  const brokenList = (
    <>
      <b>炸板未封住</b>
      <Names rows={broken} field={pct} />
    </>
  );
  const top = leaders.filter((r) => r.limitTimes === highest);
  const cards = [
    {
      title: '涨停 / 跌停',
      value: (
        <>
          <span className="quote-up">{missing('U') ? '—' : up.length}</span>
          {' '}
          /
          {' '}
          <span className="quote-down">{missing('D') ? '—' : down.length}</span>
        </>
      ),
      content: (
        <>
          <b>涨停</b>
          {missing('U') ? '待更新' : <Names rows={up} />}
          <b>跌停</b>
          {missing('D') ? '待更新' : <Names rows={down} />}
        </>
      ),
    },
    {
      title: '封板率',
      value: rate == null ? '—' : `${numberText(rate, 1)}%`,
      content: (
        <>
          <p>涨停家数除以涨停与炸板未封住家数之和。</p>
          {!missing('Z') && brokenList}
        </>
      ),
    },
    {
      title: '连板家数',
      source: 'U',
      value: chains.length,
      content: (
        <>
          {levels.map((n) => (
            <div key={n}>
              <b>
                {n}
                {' '}
                板
              </b>
              <Names rows={chains.filter((r) => r.limitTimes === n)} />
            </div>
          ))}
          首板
          {' '}
          {up.filter((r) => r.limitTimes === 1).length}
          {' '}
          只
        </>
      ),
    },
    {
      title: '最高连板',
      source: 'U',
      value: highest ? `${highest} 板` : '—',
      content: (
        <>
          <b>按封单额排序</b>
          <Names rows={top} field={fund} />
        </>
      ),
    },
    {
      title: '一字板',
      source: 'U',
      value: one.length,
      content: (
        <>
          <p>
            首封不晚于 09:25，开板次数为零。封单合计
            {' '}
            {one.every((r) => r.fdAmount != null)
              ? `${scaledNumber(
                one.reduce((n, r) => n + Number(r.fdAmount), 0),
                1e8,
              )} 亿`
              : '—'}
          </p>
          <Names rows={one} field={fund} />
        </>
      ),
    },
    {
      title: '炸板 / 回封',
      value: `${missing('Z') ? '—' : broken.length} / ${missing('U') ? '—' : resealed.length}`,
      content: (
        <>
          {!missing('Z') && brokenList}
          {!missing('U') && (
            <>
              <b>开板后回封</b>
              <Names rows={resealed} field={(r) => `${r.openTimes} 次`} />
            </>
          )}
        </>
      ),
    },
    {
      title: '封单总额',
      source: 'U',
      value: funded.length === up.length ? `${scaledNumber(total, 1e8)} 亿` : '—',
      content: (
        <>
          <p>
            有封单金额
            {' '}
            {funded.length}
            {' '}
            只，平均
            {' '}
            {funded.length ? `${scaledNumber(total / funded.length, 10000)} 万` : '—'}
            。末列为封单占流通市值比例。
          </p>
          {funded.map((r, i) => (
            <div key={r.tsCode} className="pulse-rank">
              <span>
                {i + 1}
                {' '}
                {r.name}
              </span>
              <span>{fund(r)}</span>
              <span>{share(r)}</span>
            </div>
          ))}
        </>
      ),
    },
    {
      title: `${industrySource}行业涨停`,
      source: 'U',
      value: industries.length ? `${industries[0][0]} ${industries[0][1].length}` : '—',
      content: industries.map(([key, list]) => (
        <div key={key}>
          <b>
            {key}
            {' '}
            {list.length}
            {' '}
            家
          </b>
          <Names rows={list} />
        </div>
      )),
    },
  ];
  return (
    <div className="pulse-cards">
      {cards.map((c) => (
        <Popover
          key={c.title}
          title={`${pool.date} ${c.title}`}
          trigger={['hover', 'focus', 'click']}
          content={<div className="pulse-panel">{c.source && missing(c.source) ? '来源暂不可用' : c.content}</div>}
        >
          <button type="button" className="pulse-card">
            <span>{c.title}</span>
            <strong>{c.source && missing(c.source) ? '—' : c.value}</strong>
          </button>
        </Popover>
      ))}
    </div>
  );
}
