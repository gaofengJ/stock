import { useEffect, useRef, useState } from 'react';
import request from '@/api/request';
import { errorMessage } from '@/api/errors';
import type { BacktestResult } from './BacktestReport';

interface Job {
  id: string;
  message: string;
  status: 'queued' | 'running' | 'done' | 'failed';
  percent: number;
  result?: BacktestResult;
}

export default function useBacktest(params: string) {
  const [job, setJob] = useState<Job>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const runId = useRef(0);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => {
    setJob(undefined); setError(''); setBusy(false);
    return () => { runId.current += 1; clearTimeout(timer.current); };
  }, [params]);

  const run = () => {
    const id = runId.current + 1;
    runId.current = id;
    clearTimeout(timer.current);
    setBusy(true); setJob(undefined); setError('');
    const poll = async (task?: string) => {
      try {
        const { data } = await request.get<Job>(task ? `/strategy/backtest/${task}` : '/strategy/backtest', {
          params: task ? undefined : JSON.parse(params), timeout: 20000,
        });
        if (runId.current !== id) return;
        setJob(data);
        if (data.status === 'queued' || data.status === 'running') {
          timer.current = setTimeout(() => poll(data.id), task ? 1500 : 500);
          return;
        }
        if (data.status === 'failed') setError(data.message);
        setBusy(false);
      } catch (e) {
        if (runId.current !== id) return;
        setBusy(false); setError(errorMessage(e, '回测请求失败，请稍后重试'));
      }
    };
    poll();
  };

  return {
    job, busy, error, run,
  };
}
