import type { ThemeBoard } from '../analysis/limits/theme-review.types';
import { sourcePending, startWorkbenchPolling } from '../basic/components/workbench-polling';

export interface ThemeResult {
  board?: ThemeBoard;
  stopped?: boolean;
}

// ready describes the limit-up list. The theme source can still be loading.
export function watchThemes(
  date: string,
  read: (signal: AbortSignal) => Promise<ThemeBoard>,
  update: (value: ThemeResult) => void,
) {
  let board: ThemeBoard | undefined;
  const stop = () => update({ board, stopped: true });
  return startWorkbenchPolling<ThemeBoard>({
    read: async (signal) => {
      const result = await read(signal);
      if (result?.date !== date) throw Error('题材日期不匹配');
      return result;
    },
    onValue: (value) => { board = value; update({ board }); },
    onStopped: stop,
    onError: stop,
  });
}

export function themeProgress(result?: ThemeResult) {
  const board = result?.board;
  const waiting = !result?.stopped && (!board || !!board.sources?.some(sourcePending));
  const retry = !waiting && (result?.stopped || !board?.ready
    || board.sources?.some((source) => source.state !== 'ready'));
  const coverage = board?.ready && board.total > 0 && Number.isFinite(board.classified)
    ? `已归类 ${board.classified}/${board.total} 家` : '';
  let notice = '';
  if (waiting) notice = '正在更新涨停题材';
  else if (retry) notice = '题材资料未就绪或已过期';
  else if (coverage && board && board.classified < board.total) notice = '部分涨停股尚未归类';
  return { waiting, retry, notice: notice && [notice, coverage].filter(Boolean).join('，') };
}
