import { useCallback, useEffect, useRef, useState } from 'react';

import { fetchMonitor } from './monitor-data.mjs';

const pollInterval = 15000;

export function useMonitor() {
  const [view, setView] = useState({ snapshot: null, loading: true, failed: false });
  const pending = useRef(null);

  const refresh = useCallback(async () => {
    if (pending.current) return;
    const controller = new AbortController();
    pending.current = controller;
    setView((current) => ({ ...current, loading: true }));
    try {
      const snapshot = await fetchMonitor('/monitor/status', controller.signal);
      if (!controller.signal.aborted) setView({ snapshot, loading: false, failed: false });
    } catch {
      if (!controller.signal.aborted) {
        setView((current) => ({ ...current, loading: false, failed: true }));
      }
    } finally {
      if (pending.current === controller) pending.current = null;
    }
  }, []);

  useEffect(() => {
    void refresh();
    const timer = setInterval(refresh, pollInterval);
    return () => {
      clearInterval(timer);
      pending.current?.abort();
      pending.current = null;
    };
  }, [refresh]);

  return { ...view, refresh };
}

export function useIncident(id) {
  const [result, setResult] = useState(null);
  useEffect(() => {
    if (!id) return;
    const controller = new AbortController();
    const path = '/monitor/incident?' + new URLSearchParams({ id });
    void fetchMonitor(path, controller.signal)
      .then((detail) => {
        if (!controller.signal.aborted) setResult({ id, detail });
      })
      .catch(() => {
        if (!controller.signal.aborted) setResult({ id, failed: true });
      });
    return () => controller.abort();
  }, [id]);

  return result?.id === id ? result : null;
}
