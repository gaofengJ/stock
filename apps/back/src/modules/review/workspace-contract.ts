import { bounded, object } from './article-contract';

export interface WatchDraft {
  selected: { tsCode: string; name: string }[];
  notes: Record<string, string>;
  riskNotes: Record<string, string>;
  focus: string;
  exit: string;
  reason: string;
}
export interface CollectedItem {
  id: string;
  kind: 'stock' | 'news' | 'chart' | 'ai';
  date: string;
  title: string;
  url: string;
  note: string;
  createdAt: string;
  code?: string;
  name?: string;
  includeInArticle?: boolean;
}
export interface ObservationCheck {
  tsCode: string;
  sourceDate: string;
  revision: number;
  condition: string;
  verdict: string;
  triggerDate?: string;
  invalidDate?: string;
}
export interface ReviewWorkspace {
  checks?: ObservationCheck[];
  draft: WatchDraft;
  items: CollectedItem[];
}
export const emptyWorkspace = (): ReviewWorkspace => ({
  draft: {
    selected: [],
    notes: {},
    riskNotes: {},
    focus: '',
    exit: '',
    reason: '',
  },
  items: [],
});
export function validateWorkspace(input: unknown): ReviewWorkspace {
  const value = object(input);
  const draft = object(value.draft);
  if (
    !Array.isArray(draft.selected) ||
    draft.selected.length > 1000 ||
    !Array.isArray(value.items) ||
    value.items.length > 100
  )
    throw Error('观察股票或收录素材超出上限');
  const code = (raw: unknown) => {
    const text = bounded(raw, 12);
    if (!/^\d{6}\.(SH|SZ|BJ)$/.test(text)) throw Error('股票代码无效');
    return text;
  };
  const records = (raw: unknown) =>
    Object.fromEntries(
      Object.entries(object(raw)).map(([key, text]) => [
        code(key),
        bounded(text, 2000),
      ]),
    );
  const selected = draft.selected.map((raw) => {
    const row = object(raw);
    return { tsCode: code(row.tsCode), name: bounded(row.name, 100) };
  });
  if (new Set(selected.map((row) => row.tsCode)).size !== selected.length)
    throw Error('观察股票重复');
  const items = value.items.map((raw): CollectedItem => {
    const item = object(raw);
    const date = bounded(item.date, 10);
    const url = bounded(item.url, 1500);
    if (
      !/^\d{4}-\d{2}-\d{2}$/.test(date) ||
      !['stock', 'news', 'chart', 'ai'].includes(String(item.kind))
    )
      throw Error('素材类型或日期无效');
    const parsed = new URL(url, 'https://stock.invalid');
    if (
      !['http:', 'https:'].includes(parsed.protocol) ||
      parsed.username ||
      parsed.password ||
      url.startsWith('//')
    )
      throw Error('素材链接无效');
    const createdAt = bounded(item.createdAt, 40);
    if (!Number.isFinite(Date.parse(createdAt))) throw Error('素材时间无效');
    return {
      id: bounded(item.id, 200),
      kind: item.kind as CollectedItem['kind'],
      date,
      title: bounded(item.title, 300),
      url,
      note: bounded(item.note, 12000),
      createdAt,
      ...(typeof item.includeInArticle === 'boolean'
        ? { includeInArticle: item.includeInArticle }
        : {}),
      ...(item.code
        ? { code: code(item.code), name: bounded(item.name || '', 100) }
        : {}),
    };
  });
  if (
    items.some((item) => !item.id) ||
    new Set(items.map((item) => item.id)).size !== items.length
  )
    throw Error('素材标识重复或为空');
  let checks: ObservationCheck[] | undefined;
  if (value.checks !== undefined) {
    if (!Array.isArray(value.checks) || value.checks.length > 1000)
      throw Error('核对记录无效');
    checks = value.checks.map((raw) => {
      const check = object(raw);
      const day = (v: unknown) => {
        const text = bounded(v, 10);
        if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) throw Error('核对日期无效');
        return text;
      };
      const verdict = bounded(check.verdict, 4);
      if (
        !['触发', '未触发', '失效', '待核实'].includes(verdict) ||
        !Number.isSafeInteger(check.revision) ||
        Number(check.revision) < 1
      )
        throw Error('核对记录无效');
      return {
        tsCode: code(check.tsCode),
        sourceDate: day(check.sourceDate),
        revision: Number(check.revision),
        condition: bounded(check.condition, 2000),
        verdict,
        ...(check.triggerDate ? { triggerDate: day(check.triggerDate) } : {}),
        ...(check.invalidDate ? { invalidDate: day(check.invalidDate) } : {}),
      };
    });
  }
  return {
    ...(checks ? { checks } : {}),
    draft: {
      selected,
      notes: records(draft.notes),
      riskNotes: records(draft.riskNotes),
      focus: bounded(draft.focus, 2000),
      exit: bounded(draft.exit, 2000),
      reason: bounded(draft.reason, 2000),
    },
    items,
  };
}
export function mergeCollected(
  workspace: ReviewWorkspace,
  additions: CollectedItem[],
): ReviewWorkspace {
  const items = [...workspace.items];
  additions.forEach((item) => {
    const existing = items.findIndex((row) => row.id === item.id);
    if (existing < 0) items.push(item);
    else {
      const previous = items[existing];
      if (
        item.kind !== 'stock' ||
        previous.kind !== 'stock' ||
        Date.parse(item.createdAt) <= Date.parse(previous.createdAt)
      )
        return;
      items[existing] = {
        ...previous,
        url: item.url,
        createdAt: item.createdAt,
      };
    }
  });
  return validateWorkspace({ ...workspace, items });
}
