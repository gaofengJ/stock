'use client';

/* eslint jsx-a11y/label-has-associated-control: ["error", { "assert": "htmlFor" }] */

import {
  ReactNode, useCallback, useEffect, useRef, useState,
} from 'react';
import {
  Alert, Button, Card, Checkbox, Collapse, Image, Input, Modal, Space,
} from 'antd';
import dynamic from 'next/dynamic';
import { useRouter } from 'next/navigation';
import { useAccount } from '@/auth/Boundary';
import { registerLeaveGuard, mayLeaveResearch } from '@/utils/research-navigation';
import { useCollection } from '@/components/ResearchCollection';
import { acknowledgeCollection } from '@/components/ResearchCollection/store';
import request from '@/api/request';
import { marketRequest, MarketStatus } from '@/api/market';
import { errorMessage } from '@/api/errors';
import TaskState from '@/components/PersonalAi/TaskState';
import { isPersonalAiOwner } from '@/auth/client';
import { draftKey, legacyDraft, parseDraft } from './review-draft';
import { localNotebook, LocalNotebook } from './local-notebook';
import {
  ReviewWorkspace, WatchDraft, CollectedItem, emptyWorkspace, mergeCollected, validateWorkspace,
} from './workspace-contract';
import NotebookHistory, { NotebookSnapshot, PreviousObservations, useNotebookDates } from './NotebookHistory';
import StoredImages from './StoredImages';
import NotebookRecovery from './NotebookRecovery';
import type { BriefFacts } from './ReviewBrief';
import ReviewMarketFacts from './ReviewMarketFacts';
import InvestmentCalendar from '../basic/components/InvestmentCalendar';
import { Materials, emptyMaterials, validateMaterials } from './materials-contract';
import { loadResearch } from './research';
import {
  emptyNotebook, publicFields, internalFields, NotebookContent, SavedNotebook, synchronizeArticle, recordText,
} from './notebook-model';
import { leavesDocument } from './navigation-guard';
import { Article, emptyArticle } from './article-contract';
import { notebookPayload, toolEvidenceError } from './notebook-limits';
import {
  capturePlatform, captureSources, currentPlatformImages, mergePlatformImages, missingPlatformImages,
} from './platform-images';
import './notebook.css';
import './desk.css';

const ReviewBrief = dynamic(() => import('./ReviewBrief'), { ssr: false });
const ArticleEditor = dynamic(() => import('./ArticleEditor'), { ssr: false });

export interface DeskPanels {
  hasPicks: boolean;
  market: ReactNode;
  judgement: ReactNode;
  summary: ReactNode;
}

// Position against the actual scroll area. A fixed pixel offset misses wrapped
// toolbars and scrollIntoView can leave a focused textarea behind the toolbar.
function jumpTo(id: string) {
  const target = document.getElementById(id);
  if (!target) return;
  const field = target.closest('.notebook-field') || target;
  const notes = target.closest<HTMLElement>('.desk-notes');
  const page = target.closest<HTMLElement>('.platform-content');
  const toolbar = page?.querySelector<HTMLElement>('.notebook-toolbar');
  if (target instanceof HTMLTextAreaElement) target.focus({ preventScroll: true });
  if (notes && getComputedStyle(notes).overflowY === 'auto') {
    notes.scrollTop += field.getBoundingClientRect().top - notes.getBoundingClientRect().top - 8;
    if (notes.getBoundingClientRect().top < (toolbar?.getBoundingClientRect().bottom || 0)) page?.scrollTo({ top: 0 });
  } else if (page && toolbar) {
    page.scrollTop += field.getBoundingClientRect().top - page.getBoundingClientRect().top - toolbar.offsetHeight - 16;
  }
}

type Snapshot = NotebookSnapshot;
interface NotebookTools {
  panels: DeskPanels;
  capture: (text: string) => void;
  generation: number; refresh: number; savedDraft?: WatchDraft;
  onDraft: (draft: WatchDraft) => void; items: CollectedItem[];
  onInclude: (id: string, checked: boolean) => void;
  previous?: (ineligible: (code: string) => string, carry: (value: WatchDraft) => void) => ReactNode;
}
export default function Notebook({
  date, dateControl, renderTools = () => null, onDirty, mode = 'record',
}: {
  mode?: 'record' | 'publish'; date: string; dateControl?: (saved: Set<string>) => ReactNode;
  renderTools?: (tools: NotebookTools) => ReactNode; onDirty: (value: boolean) => void;
}) {
  const [brief, setBrief] = useState<BriefFacts>();
  const [sourceField, setSourceField] = useState('');
  const publishing = mode === 'publish' && !sourceField;
  const switchView = (view: string) => {
    document.querySelector('.platform-content')?.scrollTo({ top: 0 });
    setSourceField('');
    const url = new URL(window.location.href);
    url.searchParams.set('view', view); url.searchParams.delete('aiTask');
    window.history.pushState(null, '', url);
  };
  useEffect(() => { if (sourceField) jumpTo(`note-${sourceField}`); }, [sourceField]);

  const { user } = useAccount(); const owner = user!.id; const router = useRouter();
  const inbox = useCollection(owner, date);
  const [removedItem, setRemovedItem] = useState<CollectedItem | null>(null);
  const [recovery, setRecovery] = useState<LocalNotebook | null>(null);
  const [localError, setLocalError] = useState('');
  const [leaveOpen, setLeaveOpen] = useState(false);
  const leaveResult = useRef<((value: boolean) => void) | null>(null);
  const writes = useRef(Promise.resolve());
  const [content, setContent] = useState<NotebookContent>(emptyNotebook);
  const current = useRef(content); current.current = content;
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const allDates = useNotebookDates(snapshot?.revision);
  const [dirty, setDirty] = useState(false);
  const dirtyRef = useRef(dirty); dirtyRef.current = dirty;
  const persistenceRef = useRef<() => Promise<void>>(async () => {});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [conflict, setConflict] = useState(false);
  const [status, setStatus] = useState('正在读取复盘');
  const [calendarDate, setCalendarDate] = useState(date);
  const [researchBusy, setResearchBusy] = useState(false);
  const [sourceRefresh, setSourceRefresh] = useState(0);
  const [attempt, setAttempt] = useState(0);
  const editCounter = useRef(0);
  const saving = useRef(false);
  const [persistedEdit, setPersistedEdit] = useState(-1);
  const captureAbort = useRef<AbortController>(undefined);
  const captureTask = useRef<Promise<string> | null>(null);
  useEffect(() => { onDirty(dirty); }, [dirty, onDirty]);
  useEffect(() => () => captureAbort.current?.abort(), []);
  useEffect(() => {
    let active = true;
    const abort = new AbortController();
    setConflict(false); setSnapshot(null); setContent(emptyNotebook()); setDirty(false); setError(''); setStatus('正在读取复盘');
    request.get<Snapshot>('/review/notebook', {
      params: {
        date, publicationBodies: 0, previous: 1, assetReferences: 1,
      },
      signal: abort.signal,
      autoShowError: false,
    })
      .then(async ({ data }) => {
        let local: LocalNotebook | null = null;
        try { local = await localNotebook(owner, date); } catch { if (active) setLocalError('本机草稿读取不可用，请在离开前保存到服务器'); }
        if (!active) return;
        const recoverable = local && local.generation === (data.generation || 0);
        const sameVersion = recoverable && local!.revision === data.revision;
        const next = sameVersion ? { ...local!.content } : data.content || emptyNotebook();
        if (sameVersion && local!.preserveArticle) next.article = data.content?.article;
        if (!next.workspace) {
          let draft = legacyDraft(next.private.toolEvidence);
          try { const key = (data.generation || 0) ? `${draftKey(owner, date)}:reset-${data.generation}` : draftKey(owner, date); const cached = parseDraft(localStorage.getItem(key)); if (cached.selected.length || cached.focus || cached.exit || cached.reason) draft = cached; } catch { /* Saved legacy text remains available. */ }
          next.workspace = { ...emptyWorkspace(), draft };
        }
        current.current = next; setSnapshot(data); setContent(next); setDirty(!!sameVersion); setError('');
        if (recoverable && !sameVersion) setRecovery(local);
        const serverStatus = data.revision ? `已读取服务器记录，版本 ${data.revision}` : '当天尚未保存到服务器';
        setStatus(sameVersion ? '已恢复本机未保存草稿，请核对后保存' : serverStatus);
      })
      .catch((e) => { if (active) { setError(errorMessage(e)); setStatus('读取失败，重试后可编辑'); } });
    return () => { active = false; abort.abort(); };
  }, [date, attempt, owner]);
  const persist = useCallback(async () => {
    if (!snapshot || recovery || !dirtyRef.current) return;
    const value: LocalNotebook = {
      revision: snapshot.revision, generation: snapshot.generation || 0, content: current.current, preserveArticle: current.current.article === snapshot.content?.article, savedAt: new Date().toISOString(),
    };
    const edit = editCounter.current;
    const work = writes.current.catch(() => {}).then(() => (dirtyRef.current && editCounter.current === edit ? localNotebook(owner, date, value) : null)).then(() => {});
    writes.current = work;
    try { await work; if (dirtyRef.current && edit === editCounter.current) setPersistedEdit(edit); setLocalError(''); } catch { setLocalError('本机草稿保存失败，请保持页面打开并保存到服务器'); throw Error('本机草稿尚未保存'); }
  }, [owner, date, snapshot, recovery]);
  useEffect(() => {
    if (!dirty || !snapshot) return undefined;
    const timer = window.setTimeout(() => { persist().catch(() => {}); }, 250);
    return () => { window.clearTimeout(timer); };
  }, [content, dirty, snapshot, persist]);
  persistenceRef.current = persist;
  useEffect(() => () => { if (dirtyRef.current) persistenceRef.current().catch(() => {}); }, []);
  useEffect(() => {
    if (!dirty) return undefined;
    const leave = (event: BeforeUnloadEvent) => { persist().catch(() => {}); event.preventDefault(); event.returnValue = ''; };
    const unregister = registerLeaveGuard(() => new Promise<boolean>((resolve) => { if (leaveResult.current) { resolve(false); return; } leaveResult.current = resolve; setLeaveOpen(true); }));
    const block = (event: MouseEvent) => {
      const anchor = event.target instanceof Element ? event.target.closest('a') : null;
      if (anchor && leavesDocument(anchor, event, window.location.href)) {
        event.preventDefault(); event.stopPropagation();
        const url = anchor.href;
        mayLeaveResearch().then((allowed) => { if (allowed) { if (new URL(url).origin === window.location.origin) router.push(url); else window.location.assign(url); } });
      }
    };
    window.addEventListener('beforeunload', leave); document.addEventListener('click', block, true);
    return () => { unregister(); window.removeEventListener('beforeunload', leave); document.removeEventListener('click', block, true); };
  }, [dirty, persist, router]);
  const finishLeave = (value: boolean) => { setLeaveOpen(false); const resolve = leaveResult.current; leaveResult.current = null; resolve?.(value); };
  const changed = useCallback((next: NotebookContent) => { editCounter.current += 1; dirtyRef.current = true; current.current = next; setContent(next); setDirty(true); }, []);
  const changeWorkspace = useCallback((workspace: ReviewWorkspace) => { try { changed({ ...current.current, workspace: validateWorkspace(workspace) }); } catch (e) { setError(errorMessage(e)); } }, [changed]);
  const changeDraft = useCallback((draft: WatchDraft) => changeWorkspace({ ...(current.current.workspace || emptyWorkspace()), draft }), [changeWorkspace]);
  useEffect(() => {
    if (!snapshot || recovery || !inbox.length) return;
    const original = current.current.workspace || emptyWorkspace();
    try { const next = mergeCollected(original, inbox); if (JSON.stringify(next) !== JSON.stringify(original)) changeWorkspace(next); } catch (e) { setError(errorMessage(e)); }
  }, [snapshot, recovery, inbox, changeWorkspace]);
  const change = (key: string, value: string) => {
    if (key === 'yesterday' && value.length > 4000) { setError('上次观察验证最多 4000 字，请精简补充说明。'); return; }
    changed({ ...current.current, private: { ...current.current.private, [key]: value } });
  };
  const save = async (): Promise<SavedNotebook | null> => {
    if (!snapshot || recovery || saving.current || researchBusy) return null;
    saving.current = true;
    setBusy(true); setError(''); const edit = editCounter.current;
    try {
      const value = current.current;
      const references = value.article?.images.some((image) => image.data.startsWith('review-asset:'));
      const recordOnly = !publishing && (value.article === snapshot.content?.article || !!references);
      if (references && (!recordOnly || JSON.stringify(value.article) !== JSON.stringify(snapshot.content?.article))) {
        throw Error('请先在图文页读取原版本配图，再保存合并后的记录。');
      }
      const saved = publishing ? synchronizeArticle(date, value) : value;
      const payload = notebookPayload(date, snapshot.revision, snapshot.generation || 0, recordOnly ? { ...saved, article: undefined } : saved);
      const { data } = await request.post<{ revision: number }>('/review/notebook', recordOnly ? { ...payload, mode: 'record' } : payload, { autoShowError: false, timeout: 190000 });
      setSnapshot({ ...snapshot, revision: data.revision, content: saved });
      if (editCounter.current !== edit) { setStatus('已保存先前内容，新的修改仍需保存。'); return null; }
      const cleanup = writes.current.catch(() => {}).then(async () => { if (editCounter.current === edit) await localNotebook(owner, date, null); }).catch(() => {});
      writes.current = cleanup; await cleanup;
      if (editCounter.current !== edit) { setStatus('已保存先前内容，新的修改仍需保存。'); return null; }
      current.current = saved; setContent(saved); dirtyRef.current = false;
      try { acknowledgeCollection(owner, date, (saved.workspace?.items || []).map((item) => item.id)); } catch { setLocalError('服务器已保存，但本机待收录列表未能清理'); }
      setDirty(false);
      setStatus(`记录与图片已保存到服务器，版本 ${data.revision}`);
      return {
        date, revision: data.revision, generation: snapshot.generation || 0, content: saved,
      };
    } catch (e) {
      const versionConflict = (e as { status?: number }).status === 409;
      setConflict(versionConflict);
      setError(versionConflict ? '服务器记录已变化，本页修改仍保留。可先导出原文，或读取新版后核对本机草稿。' : errorMessage(e));
      return null;
    } finally { saving.current = false; setBusy(false); }
  };
  const captureCandidates = useCallback((text: string) => {
    if (current.current.private.toolEvidence === text) return;
    editCounter.current += 1; dirtyRef.current = true;
    const next = { ...current.current, private: { ...current.current.private, toolEvidence: text } };
    current.current = next; setContent(next); setDirty(true);
  }, []);
  const imagesReady = useCallback((source: Article, result: Article) => {
    if (current.current.article !== source) return;
    current.current = { ...current.current, article: result }; setContent(current.current);
    setSnapshot((old) => (old?.content?.article === source ? { ...old, content: { ...old.content, article: result } } : old));
  }, []);
  const storedImages = content.article?.images.some((image) => image.data.startsWith('review-asset:'));
  let visibleStatus = status;
  if (dirty) visibleStatus = persistedEdit === editCounter.current ? '已存本机，点击保存同步到服务器' : '有未同步的修改';
  if (researchBusy) visibleStatus = status;
  if (busy) visibleStatus = '正在保存到服务器…';
  let viewAction = content.article?.body ? '查看成稿' : '制作图文';
  if (publishing) viewAction = '返回当日记录';
  if (sourceField) viewAction = '返回核稿';
  const evidenceError = toolEvidenceError(content.private.toolEvidence);
  const materials = content.materials || emptyMaterials();
  const changeMaterials = (value: Materials) => {
    try { changed({ ...current.current, materials: validateMaterials(value) }); } catch (e) { setError((e as Error).message); }
  };
  // Optional callbacks extend the existing capture API.
  // eslint-disable-next-line default-param-last
  const importMarket = useCallback((onlyMissing = false, outerSignal?: AbortSignal, progress?: (text: string) => void, groupKey?: string): Promise<string> => {
    if (captureTask.current) return captureTask.current;
    if (!snapshot) return Promise.resolve('复盘记录尚未读取完成，请稍后重试。');
    const abort = new AbortController(); captureAbort.current = abort;
    const stop = () => abort.abort(); outerSignal?.addEventListener('abort', stop, { once: true }); if (outerSignal?.aborted) abort.abort();
    const report = (text: string) => { setStatus(text); progress?.(text); };
    if (!onlyMissing) setSourceRefresh((value) => value + 1);
    setResearchBusy(true); setError(''); setStatus('正在读取当日资料并生成平台图片');
    const task = (async () => {
      try {
        const { data: before } = await marketRequest<MarketStatus>('status', {}, { signal: abort.signal, autoShowError: false });
        if (!before.revision) throw new Error('暂时无法确认数据版本，请稍后重试');
        let keys = captureSources.map((item) => item.key);
        if (onlyMissing) keys = missingPlatformImages(currentPlatformImages(current.current.article?.images || [], before.revision));
        if (groupKey) keys = [groupKey];
        if (!keys.length) return '';
        const mergeRevision = groupKey ? undefined : before.revision;
        const [research, captured] = await Promise.all([loadResearch(date, abort.signal), capturePlatform(date, abort.signal, report, keys, before.revision, async (_image, group) => {
          const { data: statusNow } = await marketRequest<MarketStatus>('status', {}, { signal: abort.signal, autoShowError: false });
          if (statusNow.revision !== before.revision) throw Error('数据版本变化，请重新准备');
          changed({ ...current.current, article: mergePlatformImages(current.current.article || emptyArticle(), group, mergeRevision) });
        }, currentPlatformImages(current.current.article?.images || [], before.revision))]);
        if (abort.signal.aborted) throw new DOMException('已停止准备，完成的图片已保留', 'AbortError');
        const { data: after } = await marketRequest<MarketStatus>('status', {}, { signal: abort.signal, autoShowError: false });
        if (before.revision !== after.revision) throw new Error('准备期间数据已更新，原有记录已保留。请重新准备，避免混用不同版本的数据。');
        changed({ ...current.current, research, article: mergePlatformImages(current.current.article || emptyArticle(), captured.images, mergeRevision) });
        setStatus(`已将 ${captured.images.length} 张平台图片加入文档模板，请保存记录。`);
        const warning = captured.failures.length ? `以下图片暂未取得：${captured.failures.join('、')}。已保留成功图片与原有记录，可再次更新重试。` : '';
        setError(warning); return warning;
      } catch (e) { if (abort.signal.aborted) { setStatus('已停止，完成的图片已保留'); throw new DOMException('已停止准备，未发起 AI 分析', 'AbortError'); } const warning = errorMessage(e); setError(warning); return warning; } finally { outerSignal?.removeEventListener('abort', stop); captureTask.current = null; setResearchBusy(false); }
    })();
    captureTask.current = task;
    return task;
  }, [snapshot, date, changed]);
  const renderField = (key: string) => {
    const field = internalFields.find(([k]) => k === key)!;
    return (
      <div className="notebook-field" key={key}>
        <label htmlFor={`note-${key}`}>{key === 'lesson' ? '经验与反思' : field[1]}</label>
        <Input.TextArea id={`note-${key}`} disabled={!snapshot} value={content.private[key]} placeholder={key === 'lesson' ? '记录今天的经验、反思或待核实事项' : field[2]} autoSize={{ minRows: key === 'marketJudgment' ? 3 : 2 }} maxLength={4000} onChange={(e) => change(key, e.target.value)} />
      </div>
    );
  };
  const [citation, setCitation] = useState('');
  const cite = useCallback((key: 'marketJudgment' | 'themes', text: string) => {
    const before = current.current.private[key] || '';
    const next = [before, text].filter(Boolean).join('\n');
    if (before.split('\n').includes(text)) setCitation('这条数据已在笔记中');
    else if (next.length > 4000) setCitation('加上这条数据将超过 4000 字，请先精简笔记');
    else {
      changed({ ...current.current, private: { ...current.current.private, [key]: next } });
      setCitation(key === 'themes' ? '已写入题材观察' : '已写入市场判断');
    }
    requestAnimationFrame(() => {
      const field = document.getElementById(`note-${key}`) as HTMLTextAreaElement | null;
      field?.focus({ preventScroll: true });
      field?.setSelectionRange(field.value.length, field.value.length);
      const notes = field?.closest<HTMLElement>('.desk-notes');
      const bounds = field?.getBoundingClientRect();
      if (bounds && (bounds.top < (document.querySelector('.notebook-toolbar')?.getBoundingClientRect().bottom || 0)
        || bounds.bottom > Math.min(window.innerHeight, notes?.getBoundingClientRect().bottom || Infinity))) jumpTo(`note-${key}`);
    });
  }, [changed]);
  const allItems = content.workspace?.items || [];
  const hasPicks = !!snapshot?.previous && !!(snapshot.previous.content.workspace?.draft || legacyDraft(snapshot.previous.content.private.toolEvidence)).selected.length;
  const archiveFields = internalFields.filter(([key]) => !['marketJudgment', 'themes', 'lesson', 'execution', 'yesterday'].includes(key) && content.private[key]?.trim());
  const hasArchive = archiveFields.length || Object.values(content.public).some(Boolean) || (!isPersonalAiOwner(user) && content.article);
  const includeItem = (id: string, checked: boolean) => {
    const workspace = current.current.workspace || emptyWorkspace();
    changeWorkspace({ ...workspace, items: workspace.items.map((row) => (row.id === id ? { ...row, includeInArticle: checked } : row)) });
  };
  const collection = (
    <Collapse items={[{
      key: 'collection',
      label: `已收录素材（${allItems.length}）`,
      children: (
        <>
          {allItems.map((item) => (
            <div className="research-item" key={item.id}>
              <strong>{item.title}</strong>
              <a href={item.url} target="_blank" rel="noreferrer">查看来源与当时条件</a>
              <Input.TextArea aria-label={`${item.title}素材备注`} value={item.note} maxLength={12000} onChange={(event) => changeWorkspace({ ...current.current.workspace!, items: current.current.workspace!.items.map((row) => (row.id === item.id ? { ...row, note: event.target.value } : row)) })} />
              <Checkbox checked={!!item.includeInArticle} onChange={(event) => includeItem(item.id, event.target.checked)}>纳入复盘文档</Checkbox>
              <Button onClick={() => { setRemovedItem(item); try { acknowledgeCollection(owner, date, [item.id]); } catch { setLocalError('本机待收录列表清理失败，请在保存后核对'); } changeWorkspace({ ...current.current.workspace!, items: current.current.workspace!.items.filter((row) => row.id !== item.id) }); }}>移除素材</Button>
            </div>
          ))}
          {removedItem && <Button onClick={() => { changeWorkspace({ ...current.current.workspace!, items: [...current.current.workspace!.items, removedItem] }); setRemovedItem(null); }}>撤销移除素材</Button>}
          {!allItems.length && <p>从股票、资讯、图表或 AI 结果收录，素材随本篇复盘保存。</p>}
        </>
      ),
    }]}
    />
  );
  return (
    <div className="review-notebook notebook-panel">
      <div className="notebook-toolbar">
        <div className="notebook-toolbar-main">
          <div className="notebook-save-status">
            <h1>{publishing ? '图文复盘' : '每日复盘'}</h1>
            {dateControl?.(new Set(allDates.dates.map((row) => row.date))) || <strong>{date}</strong>}
            <span role="status">{visibleStatus}</span>
          </div>
          <Space wrap size={12} className="notebook-toolbar-actions">
            {isPersonalAiOwner(user) && (
            <Button
              disabled={!snapshot || researchBusy || busy}
              onClick={() => {
                if (sourceField) setSourceField('');
                else switchView(publishing ? 'notes' : 'article');
              }}
            >
              {viewAction}
            </Button>
            )}
            {!publishing && (
            <Button
              disabled={!snapshot}
              onClick={() => {
                const url = URL.createObjectURL(new Blob([recordText(current.current)], { type: 'text/markdown;charset=utf-8' }));
                const anchor = document.createElement('a'); anchor.href = url; anchor.download = `${date}-复盘记录.md`; anchor.click(); setTimeout(() => URL.revokeObjectURL(url), 1000);
              }}
            >
              导出记录
            </Button>
            )}
            <Button type="primary" aria-label="保存复盘" aria-busy={busy} disabled={!dirty || busy || researchBusy} loading={busy} onClick={save}>保存复盘</Button>
          </Space>
        </div>
        {!publishing && snapshot && (
          <nav className="desk-shortcuts" aria-label="复盘记录">
            {[['review-market', '看市场'], ['note-marketJudgment', '写判断'], ['desk-picker', '选股票'], ...(snapshot.previous ? [['desk-last', '核对上次']] : []), ['review-plan', '看名单']].map(([id, label]) => (
              <Button
                size="small"
                key={id}
                onClick={() => jumpTo(id)}
              >
                {label}
              </Button>
            ))}
          </nav>
        )}
      </div>
      {localError && <Alert type="error" message={localError} />}
      {error && <Alert type="warning" message={error} action={(!snapshot || conflict) && <Button disabled={busy} onClick={async () => { try { if (conflict) await persist(); setAttempt((x) => x + 1); } catch { /* Keep editing if local storage failed. */ } }}>{conflict ? '读取新版并核对草稿' : '重新读取'}</Button>} />}
      {evidenceError && evidenceError !== error && <Alert type="warning" message={evidenceError} />}
      {!publishing && snapshot && renderTools({
        capture: captureCandidates,
        generation: snapshot.generation || 0,
        refresh: sourceRefresh,
        savedDraft: content.workspace?.draft,
        onDraft: changeDraft,
        items: allItems,
        onInclude: includeItem,
        panels: {
          hasPicks,
          market: <ReviewMarketFacts date={date} onCite={cite} onBrief={isPersonalAiOwner(user) ? setBrief : undefined} />,
          judgement: (
            <section className="desk-writing">
              <div className="desk-row">
                <h2>我的复盘</h2>
                <div className="desk-links">
                  {snapshot.previous && <Button size="small" type="text" onClick={() => jumpTo('desk-last')}>核对上次</Button>}
                  <Button size="small" type="text" onClick={() => jumpTo('review-plan')}>{`观察名单 ${content.workspace?.draft.selected.length || 0}`}</Button>
                  <Button size="small" type="text" onClick={() => jumpTo('note-lesson')}>写总结</Button>
                </div>
              </div>
              {citation && <span role="status" className="review-caption">{citation}</span>}
              {renderField('marketJudgment')}
              {renderField('themes')}
              {(allItems.length > 0 || removedItem) && collection}
            </section>
          ),
          summary: (
            <section className="desk-writing">
              {renderField('lesson')}
              <details>
                <summary>今日操作（默认仅自己可见）</summary>
                {renderField('execution')}
              </details>
            </section>
          ),
        },
        previous: snapshot.previous || content.private.yesterday ? (ineligible, carry) => (
          <PreviousObservations
            date={date}
            previous={snapshot.previous}
            draft={content.workspace?.draft || emptyWorkspace().draft}
            verification={content.private.yesterday || ''}
            checks={content.workspace?.checks}
            onVerify={(value, checks) => {
              if (!checks) { change('yesterday', value); return; }
              if (value.length > 4000) { setError('上次观察验证最多 4000 字，请精简补充说明。'); return; }
              const original = current.current;
              const next = validateWorkspace({ ...(original.workspace || emptyWorkspace()), checks });
              changed({ ...original, workspace: next, private: { ...original.private, yesterday: value } });
            }}
            onCopy={carry}
            ineligible={ineligible}
          />
        ) : undefined,
      })}
      {!publishing && snapshot && <NotebookHistory snapshot={snapshot} allDates={allDates} />}
      {!publishing && !!hasArchive && (
      <Collapse items={[{
        key: 'archive',
        label: '其他既有记录与图文',
        children: (
          <div className="notebook-panel">
            {archiveFields.map(([key]) => renderField(key))}
            {Object.entries(content.public).filter(([, value]) => value.trim()).map(([key, value]) => (
              <div key={key}>
                <strong>{publicFields.find(([field]) => field === key)?.[1] || '既有记录'}</strong>
                <pre className="notebook-text">{value}</pre>
              </div>
            ))}
            {!isPersonalAiOwner(user) && content.article?.body && (
              <>
                <strong>已保存图文正文</strong>
                <pre className="notebook-text">{content.article.body}</pre>
              </>
            )}
            {!isPersonalAiOwner(user) && !!content.article?.images.length && <Image.PreviewGroup><div className="notebook-platform-images">{content.article.images.map((image) => <Image key={image.id} src={image.data.replace(/^review-asset:/, '/api/review/notebook/images/')} alt={image.caption} />)}</div></Image.PreviewGroup>}
          </div>
        ),
      }]}
      />
      )}
      {brief && isPersonalAiOwner(user) && (
        <ReviewBrief
          date={date}
          facts={brief}
          judgment={content.private.marketJudgment || ''}
          themes={content.private.themes || ''}
          names={content.workspace?.draft?.selected.map((row) => row.name) || []}
          onClose={() => setBrief(undefined)}
        />
      )}
      {mode === 'publish' && (
      <Card hidden={!publishing} id="review-document" title="生成与编辑图文" className="notebook-document">
        <div className="notebook-field">
          <label htmlFor="review-document-title">文章名称</label>
          <Input id="review-document-title" value={content.public.title || `${date}复盘`} disabled={!snapshot || storedImages} maxLength={200} onChange={(e) => changed({ ...current.current, public: { ...current.current.public, title: e.target.value }, ...(current.current.article?.body ? { article: { ...current.current.article, body: current.current.article.body.replace(/^# [^\n]+/, `# ${e.target.value || `${date}复盘`}`) } } : {}) })} />
        </div>
        {storedImages && content.article ? <StoredImages article={content.article} onReady={imagesReady} /> : snapshot && (
          <TaskState reviewDate={date}>
            <ArticleEditor
              date={date}
              generation={snapshot.generation || 0}
              revision={snapshot.revision}
              content={content}
              disabled={researchBusy || busy}
              dirty={dirty}
              onSave={save}
              onStatus={setStatus}
              onMaterials={changeMaterials}
              editingSource={!!sourceField}
              onEditSource={setSourceField}
              onChange={(article) => changed({ ...current.current, article })}
              prepareImages={async (signal, progress) => { const warning = await importMarket(true, signal, progress); if (warning) throw Error(warning); }}
              materialTools={(
                <div className="notebook-detail-fields">
                  {collection}
                  <h3>平台配图</h3>
                  {captureSources.map((group) => {
                    const missing = missingPlatformImages(content.article?.images || []).includes(group.key);
                    return (
                      <div key={group.key} className="review-image-group">
                        <span>{group.title}</span>
                        <Button size="small" disabled={researchBusy || busy} onClick={() => { importMarket(false, undefined, undefined, group.key).catch(() => {}); }}>{missing ? '获取配图' : '更新配图'}</Button>
                      </div>
                    );
                  })}
                  {researchBusy && <Button onClick={() => captureAbort.current?.abort()}>停止准备</Button>}
                  <Checkbox checked={materials.showCalendar} onChange={(e) => changeMaterials({ ...materials, showCalendar: e.target.checked })}>显示投资日历</Checkbox>
                  {materials.showCalendar && <InvestmentCalendar date={calendarDate} onDate={setCalendarDate} selected={materials.calendar} onSelect={(calendar) => changeMaterials({ ...materials, calendar })} />}
                </div>
)}
            />
          </TaskState>
        )}
      </Card>
      )}
      <Modal
        className="review-dialog"
        centered
        title="离开前处理未保存复盘"
        open={leaveOpen}
        onCancel={() => finishLeave(false)}
        footer={(
          <Space wrap>
            <Button onClick={() => finishLeave(false)}>继续编辑</Button>
            <Button onClick={async () => { try { await persist(); finishLeave(true); } catch { finishLeave(false); } }}>保留本机草稿并离开</Button>
            <Button type="primary" loading={busy} onClick={async () => { if (await save()) finishLeave(true); }}>保存并离开</Button>
          </Space>
)}
      >
        <p>记录和图片尚未同步到服务器。保留本机草稿后，可在本设备返回继续编辑。</p>
      </Modal>
      {recovery && snapshot && (
        <NotebookRecovery
          server={content}
          revision={snapshot.revision}
          draft={recovery}
          onClose={() => setRecovery(null)}
          onRestore={(next) => {
            changed(next);
            setRecovery(null);
            setStatus('已恢复选中内容，请核对后保存');
          }}
        />
      )}
    </div>
  );
}
