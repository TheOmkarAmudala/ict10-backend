import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from './api.js';

/** Loads GET path (with query) and reloads when the key changes. Returns { data, error, loading, reload }. */
export function useApi(path, query, { enabled = true, token } = {}) {
  const key = path && enabled ? `${path}?${JSON.stringify(query || {})}|${token || ''}` : null;
  const [state, setState] = useState({ data: null, error: null, loading: !!key });
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (!key) { setState({ data: null, error: null, loading: false }); return undefined; }
    const ctrl = new AbortController();
    setState((s) => ({ ...s, loading: true, error: null }));
    api('GET', path, { query, signal: ctrl.signal, ...(token !== undefined ? { token } : {}) })
      .then((data) => setState({ data, error: null, loading: false }))
      .catch((error) => { if (!ctrl.signal.aborted) setState({ data: null, error, loading: false }); });
    return () => ctrl.abort();
  }, [key, tick]); // eslint-disable-line react-hooks/exhaustive-deps
  const reload = useCallback(() => setTick((t) => t + 1), []);
  return { ...state, reload };
}

/** Wraps an async action with busy and error state. */
export function useAction(fn) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [result, setResult] = useState(null);
  const live = useRef(true);
  useEffect(() => () => { live.current = false; }, []);
  const run = useCallback(async (...args) => {
    setBusy(true); setError(null);
    try {
      const r = await fn(...args);
      if (live.current) setResult(r);
      return r;
    } catch (e) {
      if (live.current) setError(e);
      return undefined;
    } finally {
      if (live.current) setBusy(false);
    }
  }, [fn]);
  return { run, busy, error, result, setError, setResult };
}
