import {
  useCallback, useEffect, useRef, useState,
} from 'react';
import { marketRequest } from '@/api/market';
import { errorMessage } from '@/api/errors';

export default function usePulse<T>(path: string, params: Record<string, unknown>, enabled: boolean, interval: number | ((data?: T) => number) = 0) {
  const key = JSON.stringify([path, params]);
  const [result, setResult] = useState<{ key: string; data?: T; error?: string; pending?: boolean }>({ key: '' });
  const [auto, setEnabled] = useState(true);
  const automatic = useRef(true);
  const reschedule = useRef<() => void>(() => {});
  const setAuto = (value: boolean) => {
    automatic.current = value;
    setEnabled(value);
    reschedule.current();
  };
  const [attempt, setAttempt] = useState(0);
  const retry = useCallback(() => setAttempt((n) => n + 1), []);
  useEffect(() => {
    if (!enabled) return undefined;
    let active = true;
    let busy = false;
    let timer: ReturnType<typeof setTimeout>;
    const controller = new AbortController();
    const [endpoint, query] = JSON.parse(key);
    const refresh = async () => {
      if (busy) return;
      clearTimeout(timer);
      busy = true;
      setResult((old) => ({ key, data: old.key === key ? old.data : undefined, pending: true }));
      const start = Date.now();
      let delay = typeof interval === 'number' ? interval : interval();
      try {
        const { data } = await marketRequest<T>(endpoint, query, { signal: controller.signal, race: false, autoShowError: false });
        if (typeof interval === 'function') delay = interval(data);
        if (active) setResult({ key, data });
      } catch (err) {
        if (active) setResult((old) => ({ ...old, error: errorMessage(err, '刷新失败'), pending: false }));
      } finally {
        busy = false;
        if (active && automatic.current && delay && !document.hidden) timer = setTimeout(refresh, Math.max(1000, delay - (Date.now() - start)));
      }
    };
    const wake = () => {
      if (document.hidden || !automatic.current) clearTimeout(timer);
      else if (interval) refresh();
    };
    reschedule.current = wake;
    refresh();
    document.addEventListener('visibilitychange', wake);
    return () => {
      active = false;
      reschedule.current = () => {};
      controller.abort();
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', wake);
    };
  }, [key, enabled, attempt, interval]);
  const current = enabled && result.key === key ? result : null;
  return {
    data: current?.data, error: current?.error, loading: enabled && (!current || !!current.pending), retry, auto, setAuto,
  };
}
