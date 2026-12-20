import { normalizeSiteText } from '../../discovery/urls';
import { ReviewWorkspace } from './workspace-contract';
import { Materials } from './materials-contract';
import {
  Article, ArticleImage, Research, illustratedText,
} from './article-contract';

export const internalFields = [
  ['dataState', '日期与数据状态', '记录行情日期、资料更新时间、缺失来源和统计口径。'],
  ['yesterday', '昨日判断验证', '原判断是什么？实际发生了什么？哪些被验证或否定？'],
  ['marketFacts', '市场事实', '指数、成交、涨跌广度及昨日强势股反馈，相较上一交易日有什么变化？'],
  ['marketJudgment', '市场与轮动判断', '记录市场强弱，以及持续走强或开始退潮的板块（选填）。'],
  ['themes', '涨停题材观察', '记录当日涨停集中的题材、核心个股与分歧表现（选填）。'],
  ['execution', '持仓与今日操作（可选）', '例如：今天做了什么、持仓是否按预期发展。可留空，不会自动推断为无交易。'],
  ['candidates', '明日候选与取消条件', '通常留 0–2 只待触发：位置与模式、题材证据、触发条件、取消条件、风险核验。没有合格机会写无。'],
  ['normalPlan', '明日计划', '持仓怎么处理？关注哪只票，什么条件买、什么情况放弃？未触发就等待。'],
  ['strongPlan', '明日计划：转强或高开', '什么证据确认转强？超出计划区间如何取消？'],
  ['weakPlan', '明日计划：转弱或低开', '何时停止新增？持仓失效如何处置？无法成交如何跟踪？'],
  ['lesson', '闲聊', '想写什么就写什么。默认留空，AI 不代填。'],
  ['toolEvidence', '候选与持仓工具记录', '从研究工具带入的快照，仅用于内部记录。'],
  ['holdingEvidence', '持仓分析记录', '从持仓检查工具带入的结果，仅保存在私人记录。'],
] as const;
export const publicFields = [
  ['title', '文章标题', '用市场的主要变化概括今天，不写个人收益。'],
  ['summary', '核心结论', '只填写确认可以公开的观点。'],
  ['market', '市场变化', '公开数据、变化、解释与反向证据。'],
  ['themes', '方向与题材', '公开催化、核心表现、阶段与持续性。'],
  ['watch', '后续观察', '需要验证的市场条件及判断失效条件。'],
  ['lesson', '方法与经验', '去个人化的案例与方法总结。'],
  ['sources', '资料来源与时间', '资料链接、统计截至时间及缺失说明。'],
] as const;
export interface NotebookContent { private: Record<string, string>; public: Record<string, string>; article?: Article; research?: Research; materials?: Materials; workspace?: ReviewWorkspace }
export interface SavedNotebook { date: string; revision: number; generation: number; content: NotebookContent }
export const emptyNotebook = (): NotebookContent => ({ private: Object.fromEntries(internalFields.map(([k]) => [k, ''])), public: Object.fromEntries(publicFields.map(([k]) => [k, ''])) });

export function internalText(date: string, value: NotebookContent) {
  const main = ['marketJudgment', 'themes', 'toolEvidence', 'execution', 'lesson'];
  const fields = [...main.map((key) => internalFields.find(([k]) => k === key)!), ...internalFields.filter(([key]) => !main.includes(key) && value.private[key]?.trim())];
  return [`# ${date} 每日复盘记录`, '私人笔记，仅供内部使用。', ...fields.map(([key, label]) => `## ${label}\n${value.private[key] || '未填写'}`)].join('\n\n');
}
export function documentTemplate(date: string, value: NotebookContent, manual?: { includePersonal: boolean }) {
  const evidence = value.private.toolEvidence || '';
  const picks = evidence.split(/\n\n+/).flatMap((block) => {
    const match = block.match(/^(.+?) \d{6}\.(?:SH|SZ|BJ)\n策略：([^\n]+)/m);
    return match ? [`${match[1]}｜${match[2]}`] : [];
  });
  const manualCandidateNotes = /观察与触发：(?!未填写)|风险核验：(?!未记录)|此前浏览器计划/.test(evidence);
  const fields = manual ? ['marketJudgment', 'themes'] : [
    ...(manualCandidateNotes ? ['toolEvidence'] : []), 'dataState', 'marketFacts', 'marketJudgment', 'themes', 'candidates', 'normalPlan', 'strongPlan', 'weakPlan',
  ];
  const notes = [...fields, ...(value.materials?.includeExecution ? ['execution', 'holdingEvidence', 'yesterday'] : [])]
    .filter((key) => value.private[key]?.trim()).map((key) => `${manual ? '## ' : '### 用户记录：'}${internalFields.find(([name]) => name === key)?.[1] || key}\n\n${value.private[key]}`);
  const names = value.workspace?.draft.selected.map((row) => row.name) || [];
  const watch = manual?.includePersonal && names.length ? ['## 观察名单', names.join('、')] : [];
  const summary = manual?.includePersonal && value.private.lesson?.trim() ? ['## 今日总结', value.private.lesson] : [];
  const layout = manual
    ? [...new Set(value.article?.images.map((image) => image.after).filter(Boolean))].map((name) => `### ${name}`)
    : ['> 本文由 AI 生成，仅供参考。', '## 市场数据', '### 市场概览', '### 情绪指标', '### 连板分析', '### 20日板块轮动', '## 涨停板复盘'];
  return [
    `# ${value.public.title || `${date}复盘`}`, ...layout,
    ...(manual ? watch : ['## 策略选股', ...picks]),
    ...(notes.length && !manual ? ['## 用户记录'] : []), ...notes,
    ...(value.materials?.showCalendar && value.materials.calendar.length ? ['## 投资日历', ...value.materials.calendar.map((event) => `### ${event.date} ${event.title}\n\n${event.detail}\n\n来源：${event.source}`)] : []),
    ...((value.workspace?.items || []).some((item) => item.includeInArticle) ? ['## 收录资料', ...(value.workspace?.items || []).filter((item) => item.includeInArticle).map((item) => `### ${item.title}\n\n${item.note}\n\n来源：${item.url}\n收录日期：${item.date}`)] : []),
    ...(manual ? summary : ['## 闲聊', value.private.lesson || '']),
  ].join('\n\n');
}
/** Merge model interpretation with the current original notes, never model-rewritten notes. */
export function reviewDocument(date: string, value: NotebookContent, answer: string) {
  const connected = /^### 核心判断\s*$/m.test(answer);
  const headings = connected ? ['核心判断', '市场与情绪', '主线与梯队', '板块多周期对照', '后续验证'] : ['市场概览', '情绪指标', '连板分析', '20日板块轮动', '涨停板复盘'];
  const sections = new Map<string, string>();
  answer.split(/^### /m).slice(1).forEach((section) => {
    const index = section.indexOf('\n');
    if (index > 0) sections.set(section.slice(0, index).trim(), section.slice(index).trim());
  });
  if (headings.some((heading) => !sections.get(heading))) throw Error('分析正文缺少必要章节，已保留结果和原文，请在面板中重新生成。');
  let body = documentTemplate(date, value);
  if (connected) {
    const original = body.slice(body.indexOf('## 策略选股')).split(/(?=^## )/m).filter((block) => block.slice(block.indexOf('\n')).trim()).join('');
    const appendix = value.article?.images.some((image) => ['情绪指标', '20日板块轮动', '涨停板复盘'].includes(image.after));
    body = [`# ${value.public.title || `${date}复盘`}`, '> 本文由 AI 生成，仅供参考。', ...headings.map((heading) => `### ${heading}\n\n**AI 独立分析**\n\n${sections.get(heading)}`), ...(appendix ? ['## 附图：情绪与板块明细'] : []), original].filter(Boolean).join('\n\n');
  } else {
    headings.forEach((heading) => {
      const marker = heading === '涨停板复盘' ? `## ${heading}` : `### ${heading}`;
      body = body.replace(`${marker}\n`, `${marker}\n\n**AI 独立分析**\n\n${sections.get(heading)}\n`);
    });
  }
  const legacy = publicFields.filter(([key]) => key !== 'title' && value.public[key]?.trim()).map(([key, label]) => `### ${label}\n\n${value.public[key]}`);
  if (legacy.length) body += `\n\n## 用户公开记录\n\n${legacy.join('\n\n')}`;
  return body;
}
// FNV-1a is only a change marker, never an authentication or integrity check.
/* eslint-disable no-bitwise */
export function notesSignature(value: NotebookContent) {
  const source = JSON.stringify([value.private, value.public, value.materials?.includeExecution, value.materials?.showCalendar, value.materials?.calendar, value.workspace?.items.filter((item) => item.includeInArticle)]);
  let hash = 2166136261;
  for (let i = 0; i < source.length; i += 1) hash = Math.imul(hash ^ source.charCodeAt(i), 16777619);
  return (hash >>> 0).toString(16);
}
/* eslint-enable no-bitwise */
export function currentArticleBody(date: string, value: NotebookContent) {
  return normalizeSiteText(value.article?.composition ? reviewDocument(date, value, value.article.composition.answer) : value.article?.body || '');
}
export function synchronizeArticle(date: string, value: NotebookContent): NotebookContent {
  if (!value.article?.composition) return value;
  return { ...value, article: { ...value.article, body: currentArticleBody(date, value), composition: { ...value.article.composition, notesSignature: notesSignature(value) } } };
}
// Both destinations use the same Feishu article; retain the channel argument for callers.
// eslint-disable-next-line @typescript-eslint/no-unused-vars
export function publicText(date: string, value: NotebookContent, _channel: 'wechat' | 'xueqiu') {
  if (value.article?.body.trim()) return illustratedText(currentArticleBody(date, value), value.article.images);
  if (value.article?.images.length) return illustratedText(documentTemplate(date, value), value.article.images);
  const p = value.public;
  const entries = [
    ['市场与主线', [p.market, p.themes].filter(Boolean).join('\n\n')],
    ['今日观察与应对', p.summary],
    ['明日观察计划', p.watch],
    ['一条总结', p.lesson],
    ['资料来源与时间', p.sources],
  ];
  return normalizeSiteText([`# ${p.title || `${date}复盘`}`, `复盘日期：${date}`, ...entries.filter(([, v]) => v?.trim()).map(([label, text]) => `## ${label}\n${text}`)].join('\n\n'));
}
export const escapeHtml = (text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
  .replace(/'/g, '&#39;');
export type ArticleTarget = 'feishu' | 'wechat' | 'xueqiu';
// Adapt the earlier generated heading without rewriting the saved article or notes.
function marketSectionLayout(text: string) {
  return text.replace(/(^## 市场数据\r?\n(?:(?!^## )[^\n]*\n)*)## 板块轮动\r?\n\s*(?=### 20日板块轮动(?:\r?\n|$))/gm, '$1');
}
export function articlePlainText(text: string) {
  return marketSectionLayout(text).replace(/^!\[.*?\]\((?:review-image:[^)]+|data:image\/[^)]+)\)\s*$/gm, '')
    .replace(/^#{1,6} /gm, '')
    .replace(/^> /gm, '')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}
export function noteHtml(text: string, images: ArticleImage[] = [], target: ArticleTarget = 'feishu') {
  const paragraphStyle = `margin:0 0 ${target === 'wechat' ? 16 : 12}px;font-size:${target === 'wechat' ? 16 : 15}px;line-height:1.8;color:#222;white-space:pre-wrap;overflow-wrap:anywhere;word-break:break-word;`;
  const lines = marketSectionLayout(text).split('\n');
  let tableEnd = -1;
  return `<section style="font-family:Arial,'Microsoft YaHei',sans-serif;font-size:15px;line-height:1.8;color:#222;background-color:#fff;width:100%;max-width:720px;margin:0 auto;box-sizing:border-box;overflow-wrap:anywhere;word-break:break-word;">${lines.map((line, index) => {
    if (index <= tableEnd) return '';
    if (/^\|.*\|$/.test(line.trim()) && /^\|(?:\s*:?-+:?\s*\|)+$/.test(lines[index + 1]?.trim() || '')) {
      const cells = (row: string) => row.trim().slice(1, -1).split('|').map((cell) => escapeHtml(cell.trim()));
      const header = cells(line); const rows: string[][] = [];
      tableEnd = index + 1;
      while (tableEnd + 1 < lines.length && /^\|.*\|$/.test(lines[tableEnd + 1].trim())) { tableEnd += 1; rows.push(cells(lines[tableEnd])); }
      const cellStyle = 'border:1px solid #ddd;padding:8px 6px;text-align:left;overflow-wrap:anywhere;';
      return `<table style="width:100%;border-collapse:collapse;font-size:13px;line-height:1.6;margin:12px 0 20px;"><thead><tr>${header.map((cell) => `<th style="${cellStyle}background:#f5f5f5;">${cell}</th>`).join('')}</tr></thead><tbody>${rows.map((row) => `<tr>${header.map((_, column) => `<td style="${cellStyle}">${row[column] || ''}</td>`).join('')}</tr>`).join('')}</tbody></table>`;
    }
    const imageId = line.match(/^!\[.*\]\(review-image:([a-zA-Z0-9_-]+)\)$/)?.[1];
    const embedded = line.match(/^!\[(.*)\]\((data:image\/(?:png|jpeg);base64,[a-zA-Z0-9+/]+={0,2})\)$/);
    const media = images.find((item) => item.id === imageId) || (embedded ? { data: embedded[2], caption: embedded[1], source: '' } : null);
    if (media && /^data:image\/(png|jpeg);base64,[a-zA-Z0-9+/]+={0,2}$/.test(media.data)) return `<p style="margin:16px 0 8px;padding:0;line-height:0;"><img src="${media.data}" alt="${escapeHtml(media.caption)}" style="display:block;width:100%;max-width:100%;height:auto;margin:0;border:0;"/></p><p style="${paragraphStyle}font-size:12px;color:#666;">${escapeHtml(media.caption)}${media.source ? `<br/>来源：${escapeHtml(normalizeSiteText(media.source))}` : ''}</p>`;
    const heading = line.match(/^(#{1,3}) (.*)$/);
    if (heading) {
      const level = heading[1].length;
      const label = escapeHtml(heading[2]);
      if (target === 'xueqiu') return `<p style="${paragraphStyle}margin-top:${level < 3 ? 24 : 16}px;"><strong>${label}</strong></p>`;
      return `<h${level} style="margin:${level === 1 ? 0 : 24}px 0 12px;font-size:${[24, 20, 17][level - 1]}px;font-weight:700;line-height:1.5;color:#222;overflow-wrap:anywhere;">${label}</h${level}>`;
    }
    const inline = escapeHtml(line.replace(/^> /, '')).replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
    return line ? `<p style="${paragraphStyle}">${inline}</p>` : '';
  }).join('')}</section>`;
}

/** Only the known native template can safely recover the AI sections of an older article. */
export function nativeAnswer(body: string): string | null {
  const headings = /^### 核心判断\s*$/m.test(body) ? ['核心判断', '市场与情绪', '主线与梯队', '板块多周期对照', '后续验证'] : ['市场概览', '情绪指标', '连板分析', '20日板块轮动', '涨停板复盘'];
  const blocks = body.split(/^#{2,3} /m).slice(1); const result: string[] = [];
  for (let index = 0; index < headings.length; index += 1) {
    const heading = headings[index];
    const block = blocks.find((part) => part.startsWith(`${heading}\n`));
    const text = block?.slice(heading.length).trim();
    if (!text?.startsWith('**AI 独立分析**')) return null;
    result.push(`### ${heading}\n\n${text.slice('**AI 独立分析**'.length).trim()}`);
  }
  return result.join('\n\n');
}

/** Manual export is independent of article generation and retains every recorded field. */
export function recordText(value: NotebookContent) {
  const draft = value.workspace?.draft;
  const picks = draft?.selected.map((pick) => `### ${pick.name} ${pick.tsCode}

观察与触发条件：${draft.notes[pick.tsCode] || '未填写'}

风险核验：${draft.riskNotes[pick.tsCode] || '未记录'}`) || [];
  const notes = internalFields.filter(([key]) => value.private[key]?.trim() && (key !== 'toolEvidence' || !picks.length)).map(([key, label]) => `## ${key === 'lesson' ? '当日总结' : label}

${value.private[key]}`);
  return [...notes, '## 观察股票', ...(picks.length ? picks : ['未选观察股票'])].join('\n\n');
}
