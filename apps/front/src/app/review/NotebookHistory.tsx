'use client';

import { useEffect, useState } from 'react';
import {
  Alert, Button, Collapse, Input, Modal, Pagination, Select, Space,
} from 'antd';
import Link from 'next/link';
import SelectField from '@/components/SelectField';
import request from '@/api/request';
import { StockLink } from '@/components/StockActions';
import { changeClass, numberText } from '@/utils/format';
import { errorMessage } from '@/api/errors';
import { legacyDraft } from './review-draft';
import { internalText, NotebookContent } from './notebook-model';
import { ObservationCheck, WatchDraft } from './workspace-contract';

export interface NotebookSnapshot {
  date: string; revision: number; generation?: number; content: NotebookContent | null;
  versions?: { revision: number; createdAt: string }[];
  previous?: { date: string; revision: number; content: NotebookContent } | null;
}
interface HistoryDate { date: string; revision: number }
export function useNotebookDates(revision?: number, stock = '') {
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState<{ key: string; dates: HistoryDate[]; error: string }>();
  const key = JSON.stringify([revision, stock, attempt]);
  useEffect(() => {
    if (revision === undefined) return undefined;
    const controller = new AbortController();
    request.get<HistoryDate[]>('/review/notebook/dates', {
      params: stock ? { stock } : {}, signal: controller.signal, autoShowError: false,
    }).then(({ data }) => {
      if (!Array.isArray(data)) throw Error('历史日期暂不可用');
      if (!controller.signal.aborted) setResult({ key, dates: data, error: '' });
    }).catch((error) => {
      if (!controller.signal.aborted) setResult({ key, dates: [], error: errorMessage(error) });
    });
    return () => controller.abort();
  }, [key, revision, stock]);
  const current = result?.key === key ? result : undefined;
  return {
    dates: current?.dates || [], loading: !current, error: current?.error, retry: () => setAttempt((value) => value + 1),
  };
}

export default function NotebookHistory({ snapshot, allDates }: {
  snapshot: NotebookSnapshot; allDates: ReturnType<typeof useNotebookDates>;
}) {
  const [month, setMonth] = useState('');
  const [stock, setStock] = useState('');
  const [page, setPage] = useState(1);
  const matches = useNotebookDates(stock ? snapshot.revision : undefined, stock);
  const results = stock ? matches : allDates;
  const months = [...new Set(allDates.dates.map((row) => row.date.slice(0, 7)))];
  const dates = results.dates.filter((row) => row.date.startsWith(month));
  const pageSize = 12;
  const currentPage = Math.min(page, Math.max(1, Math.ceil(dates.length / pageSize)));
  const [history, setHistory] = useState<NotebookSnapshot | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const readVersion = async (revision: number) => {
    setBusy(true); setError('');
    try {
      const { data } = await request.get<NotebookSnapshot>('/review/notebook', {
        params: {
          date: snapshot.date, revision, previous: 0, publicationBodies: 0, assetReferences: 1,
        },
        autoShowError: false,
      }); setHistory(data);
    } catch (e) { setError(errorMessage(e)); } finally { setBusy(false); }
  };
  return (
    <>
      <Collapse items={[{
        key: 'history',
        label: '历史记录与恢复',
        children: (
          <div className="notebook-history-content">
            {error && <Alert type="warning" message={error} />}
            <Space wrap>
              <SelectField label="记录月份">
                <Select
                  aria-label="记录月份"
                  value={month}
                  style={{ minWidth: 140 }}
                  options={[{ value: '', label: '全部月份' }, ...months.map((value) => ({ value, label: value }))]}
                  onChange={(value) => { setMonth(value); setPage(1); }}
                />
              </SelectField>
              <Input.Search
                aria-label="搜索历史观察股"
                placeholder="股票名称或代码"
                allowClear
                maxLength={100}
                onSearch={(value) => { setStock(value.trim()); setPage(1); }}
              />
            </Space>
            {results.error && <Alert type="warning" message={results.error} action={<Button onClick={results.retry}>重试</Button>} />}
            {results.loading && <span role="status">正在读取历史复盘</span>}
            {!results.loading && !results.error && !dates.length && <span>{stock || month ? '没有符合条件的历史复盘' : '尚无已保存复盘'}</span>}
            <Space wrap>
              {dates.slice((currentPage - 1) * pageSize, currentPage * pageSize).map((row) => (
                <Link key={row.date} href={`/review/?date=${row.date}`}>
                  {`${row.date}（版本 ${row.revision}）`}
                </Link>
              ))}
            </Space>
            <Pagination
              size="small"
              current={currentPage}
              pageSize={pageSize}
              total={dates.length}
              hideOnSinglePage
              showSizeChanger={false}
              onChange={setPage}
            />
            <SelectField label="本日历史版本"><Select aria-label="查看历史版本" placeholder="选择本日历史版本（只读）" loading={busy} style={{ width: 280 }} value={history?.revision} options={(snapshot.versions || []).map((row) => ({ value: row.revision, label: `版本 ${row.revision}：${row.createdAt}` }))} onChange={readVersion} /></SelectField>
            <Link href="/domain-transfer/">从旧 IP 恢复本机草稿</Link>
          </div>
        ),
      }]}
      />
      <Modal className="notebook-history-modal" title={`${snapshot.date} 历史版本 ${history?.revision || ''}（只读）`} width={850} open={!!history} onCancel={() => setHistory(null)} footer={<Button onClick={() => setHistory(null)}>关闭</Button>}>
        <p>查看历史不会修改当前复盘。下方展示记录与正文，历史原图仍保留在服务器。</p>
        <pre style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{history?.content ? `${internalText(snapshot.date, history.content)}\n\n${history.content.article?.body || ''}` : ''}</pre>
      </Modal>
    </>
  );
}

interface Observation {
  tsCode: string; close: number; pct: number | null; priorHigh: number | null; volumeRatio: number | null;
}

interface Track {
  sourceDate: string; revision: number; tsCode: string; name: string;
  sessions: string[]; returns: (number | null)[];
}

export function PreviousObservations({
  date, previous, draft, verification, onVerify, onCopy, ineligible, checks = [],
}: {
  date: string; previous: NotebookSnapshot['previous']; draft: WatchDraft; verification: string;
  checks?: ObservationCheck[];
  onVerify: (value: string, checks?: ObservationCheck[]) => void; onCopy: (value: WatchDraft) => void; ineligible: (code: string) => string;
}) {
  const last = previous?.content.workspace?.draft || legacyDraft(previous?.content.private.toolEvidence);
  const picks = last.selected;
  const [quotes, setQuotes] = useState<Map<string, Observation>>();
  const [attempt, setAttempt] = useState(0);
  const [failed, setFailed] = useState(false);
  const [tracking, setTracking] = useState<Track[]>();
  const [trackingFailed, setTrackingFailed] = useState(false);
  const sourceDate = previous?.date;
  const revision = previous?.revision;
  useEffect(() => {
    if (!sourceDate) return undefined;
    const controller = new AbortController();
    setTracking(undefined); setTrackingFailed(false);
    request.get<Track[]>('/review/notebook/tracking', { params: { date }, signal: controller.signal, autoShowError: false })
      .then(({ data }) => { if (!controller.signal.aborted) setTracking(data); })
      .catch(() => { if (!controller.signal.aborted) setTrackingFailed(true); });
    return () => controller.abort();
  }, [date, sourceDate, revision, attempt]);
  useEffect(() => {
    if (!picks.length || !sourceDate) return undefined;
    const controller = new AbortController();
    setQuotes(undefined); setFailed(false);
    request.get<{ date: string; sourceDate: string; revision: number; items: Observation[] }>('/review/notebook/observations', {
      params: { date }, signal: controller.signal, autoShowError: false,
    }).then(({ data }) => {
      if (controller.signal.aborted) return;
      if (data.date !== date || data.sourceDate !== sourceDate || data.revision !== revision) throw Error('观察日期或版本已变更');
      setQuotes(new Map(data.items.map((r) => [r.tsCode, r])));
    }).catch(() => { if (!controller.signal.aborted) setFailed(true); });
    return () => controller.abort();
  }, [date, picks.length, sourceDate, revision, attempt]);
  const prefix = (pick: WatchDraft['selected'][number]) => `${previous?.date} ${pick.name} ${pick.tsCode}：`;
  const lines = verification.split('\n');
  const results = ['触发', '未触发', '失效', '待核实'];
  const entries = new Set(picks.flatMap((pick) => results.map((value) => prefix(pick) + value)));
  const structured = (line: string) => entries.has(line);
  const checked = new Set(lines.filter(structured));
  const checkFor = (code: string) => checks.find((r) => r.tsCode === code && r.sourceDate === sourceDate && r.revision === revision);
  const isSelected = (pick: WatchDraft['selected'][number], value: string) => {
    const record = checkFor(pick.tsCode);
    if (record) return record.verdict === value;
    return !checks.some((r) => r.tsCode === pick.tsCode && r.sourceDate === sourceDate) && checked.has(prefix(pick) + value);
  };
  const reviewed = picks.filter((pick) => results.some((v) => v !== '待核实' && isSelected(pick, v))).length;
  const carry = (rows: typeof picks) => {
    const next = { ...draft, selected: [...draft.selected], notes: { ...draft.notes } };
    rows.forEach((pick) => {
      if (ineligible(pick.tsCode) || next.selected.some((item) => item.tsCode === pick.tsCode)) return;
      next.selected.push(pick);
      if (!Object.hasOwn(next.notes, pick.tsCode) && last.notes[pick.tsCode]) next.notes[pick.tsCode] = last.notes[pick.tsCode];
    });
    onCopy(next);
  };
  if (!previous && !verification) return null;
  return (
    <section id="desk-last" className="notebook-panel review-previous">
      <div className="desk-row">
        <h3>{previous ? `上次观察 ${previous.date}` : '上次观察'}</h3>
        {!!picks.length && <span role="status">{`已核对 ${reviewed} / ${picks.length}`}</span>}
      </div>
      {failed && <Alert type="warning" message="核对行情暂缺，原观察条件已保留" action={<Button size="small" onClick={() => setAttempt(attempt + 1)}>重试</Button>} />}
      {previous?.content.private.marketJudgment && <p>{previous.content.private.marketJudgment}</p>}
      {picks.map((pick) => {
        const key = prefix(pick);
        const quote = quotes?.get(pick.tsCode);
        const record = checkFor(pick.tsCode);
        const saveCheck = (value: string, next?: ObservationCheck) => {
          const remaining = checks.filter((r) => r !== record);
          onVerify(value, next ? [...remaining, next] : remaining);
        };
        const carried = draft.selected.some((item) => item.tsCode === pick.tsCode);
        const reason = carried ? '' : ineligible(pick.tsCode);
        return (
          <div className="notebook-previous-pick" key={pick.tsCode}>
            <div className="desk-row">
              <StockLink code={pick.tsCode} name={pick.name} date={date} showCollect={false} navigation={picks} />
              <Button size="small" disabled={carried || !!reason} aria-label={`沿用${pick.name}`} onClick={() => carry([pick])}>{carried ? '已在今日名单' : '继续观察'}</Button>
            </div>
            <p>{last.notes[pick.tsCode] || '上次未填写条件'}</p>
            {quote ? (
              <div className="desk-links">
                <span className={changeClass(quote.pct)}>{`收盘 ${numberText(quote.close)}${quote.pct == null ? '' : `（${numberText(quote.pct, 2, true)}%）`}`}</span>
                {quote.priorHigh != null && <span>{`上一交易日最高 ${numberText(quote.priorHigh)}`}</span>}
                {quote.volumeRatio != null && <span>{`前 5 日均量的 ${numberText(quote.volumeRatio)} 倍`}</span>}
              </div>
            ) : !failed && <small>{quotes ? '当日无有效行情' : '正在核对行情…'}</small>}
            {last.riskNotes[pick.tsCode] && <small>{`${previous?.date} 风险记录：${last.riskNotes[pick.tsCode]}`}</small>}
            <div role="group" aria-label={`${pick.name}上次观察验证`} className="desk-verdict">
              {results.map((value) => {
                const selected = isSelected(pick, value);
                return (
                  <Button
                    key={value}
                    size="small"
                    aria-label={value}
                    aria-pressed={selected}
                    onClick={() => {
                      const rest = lines.filter((line) => !results.some((v) => line === key + v));
                      if (selected) saveCheck(rest.join('\n'));
                      else {
                        saveCheck([...(verification ? rest : []), key + value].join('\n'), {
                          tsCode: pick.tsCode,
                          sourceDate: previous!.date,
                          revision: previous!.revision,
                          condition: last.notes[pick.tsCode] || '',
                          verdict: value,
                          ...(value === '触发' ? { triggerDate: record?.triggerDate || date } : {}),
                          ...(value === '失效' ? { triggerDate: record?.triggerDate, invalidDate: date } : {}),
                        });
                      }
                    }}
                  >
                    {value}
                  </Button>
                );
              })}
            </div>
            {record && (['triggerDate', 'invalidDate'] as const).map((field) => record[field] && (
              <label key={field} htmlFor={`${pick.tsCode}-${field}`}>
                {field === 'triggerDate' ? '首次触发日' : '失效日'}
                <input
                  id={`${pick.tsCode}-${field}`}
                  type="date"
                  min={record.sourceDate}
                  max={date}
                  value={record[field]}
                  onChange={(e) => {
                    const day = e.target.value;
                    if (day > record.sourceDate && day <= date
                        && !(field === 'triggerDate' && record.invalidDate && day > record.invalidDate)
                        && !(field === 'invalidDate' && record.triggerDate && day < record.triggerDate)) {
                      saveCheck(verification, { ...record, [field]: day });
                    }
                  }}
                />
              </label>
            ))}
            {reason && <small>{reason}</small>}
          </div>
        );
      })}
      {trackingFailed && <Alert type="warning" message="观察表现暂时不可用" action={<Button size="small" onClick={() => setAttempt(attempt + 1)}>重试</Button>} />}
      {!!tracking?.length && (
      <details>
        <summary>{`最近五篇复盘的观察表现（${tracking.length} 条）`}</summary>
        <p className="review-caption">从观察日收盘起按日涨跌幅累计，截止本次复盘日。停牌或数据缺失时不补算。</p>
        <div style={{ overflowX: 'auto' }}>
          <table style={{ width: '100%', minWidth: 440, textAlign: 'left' }}>
            <thead>
              <tr>
                <th>观察日</th>
                <th>股票</th>
                {[1, 3, 5].map((n) => (
                  <th key={n}>
                    {`第 ${n} 日`}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {tracking.map((row) => (
                <tr key={row.sourceDate + row.tsCode}>
                  <td><Link href={`/review/?date=${row.sourceDate}`}>{row.sourceDate}</Link></td>
                  <td>
                    {row.name}
                    {' '}
                    {row.tsCode}
                  </td>
                  {[1, 3, 5].map((n) => {
                    const value = row.returns[n - 1];
                    const blank = value === undefined ? '未到期' : '缺数据';
                    return <td key={n} title={row.sessions[n - 1]} className={changeClass(value ?? null)}>{value == null ? blank : `${numberText(value, 2, true)}%`}</td>;
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </details>
      )}
      {!!checks.length && (
      <details>
        <summary>核对时的原始条件和版本</summary>
        {checks.map((row) => (
          <p key={row.sourceDate + row.tsCode + row.revision}>
            {row.sourceDate}
            {' '}
            版本
            {' '}
            {row.revision}
            {' '}
            {row.tsCode}
            {' '}
            {row.condition || '未填写条件'}
            {' '}
            {row.verdict}
            {' '}
            {row.triggerDate && `首次触发 ${row.triggerDate}`}
            {' '}
            {row.invalidDate && `失效 ${row.invalidDate}`}
          </p>
        ))}
      </details>
      )}
      {picks.length > 1 && <Button disabled={picks.every((pick) => !!ineligible(pick.tsCode) || draft.selected.some((row) => row.tsCode === pick.tsCode))} onClick={() => carry(picks)}>沿用全部可加入的观察</Button>}
      <details>
        <summary>补充验证说明</summary>
        <Input.TextArea
          aria-label="补充验证说明"
          maxLength={4000}
          value={lines.filter((line) => !structured(line)).join('\n')}
          onChange={(event) => onVerify([...lines.filter(structured), event.target.value].join('\n'))}
        />
      </details>
    </section>
  );
}
