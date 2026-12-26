import type { LocalNotebook } from './local-notebook';
import { internalFields, NotebookContent, publicFields } from './notebook-model';
import { emptyWorkspace } from './workspace-contract';

interface Difference {
  id: string;
  title: string;
  server: string;
  local: string;
  apply: (value: NotebookContent) => NotebookContent;
}

// There is no shared base copy for old drafts. Even an empty string can be
// an intentional edit, so never infer which device made a change.
export function recoveryDifferences(server: NotebookContent, draft: LocalNotebook) {
  const local = draft.content;
  const changes: Difference[] = [];
  (['private', 'public'] as const).forEach((area) => {
    const fields = area === 'private' ? internalFields : publicFields;
    fields.forEach(([key, label]) => {
      const text = local[area][key];
      if (text === undefined || text === server[area][key]) return;
      changes.push({
        id: `${area}.${key}`,
        title: area === 'public' ? `公开内容：${label}` : label,
        server: server[area][key],
        local: text,
        apply: (value) => ({ ...value, [area]: { ...value[area], [key]: text } }),
      });
    });
  });

  // Keep the watch list and its conditions together. Never mix image data
  // from one article revision with the body of another.
  const group = (id: string, title: string, before: unknown, after: unknown, apply: Difference['apply']) => {
    if (after === undefined || before === after) return;
    const a = JSON.stringify(before); const b = JSON.stringify(after);
    if (a === b) return;
    const preview = (value: unknown) => JSON.stringify(value, (key, v) => (key === 'data' ? undefined : v), 2) || '';
    changes.push({
      id, title, server: preview(before), local: preview(after), apply,
    });
  };
  const { workspace } = local;
  if (workspace) {
    const base = server.workspace || emptyWorkspace();
    (['draft', 'items', 'checks'] as const).forEach((key) => {
      group(
        key,
        { draft: '观察名单、条件与计划（整组）', checks: '观察核对记录', items: '收录素材（整组）' }[key],
        base[key],
        workspace[key],
        (value) => ({
          ...value, workspace: { ...(value.workspace || emptyWorkspace()), [key]: workspace[key] },
        }),
      );
    });
  }
  group('materials', '资料与引用设置（整组）', server.materials, local.materials, (value) => ({ ...value, materials: local.materials }));
  group('research', '研究资料（整组）', server.research, local.research, (value) => ({ ...value, research: local.research }));
  if (!draft.preserveArticle) {
    group('article', '文章和配图（整组，预览不含图片数据）', server.article, local.article, (value) => ({ ...value, article: local.article }));
  }
  return changes;
}

export function restoreSelected(server: NotebookContent, changes: Difference[], selected: string[]) {
  return changes.reduce((value, item) => (selected.includes(item.id) ? item.apply(value) : value), server);
}
