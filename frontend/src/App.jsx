import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { apiPrefix, groupByTag, listOperations } from './lib/spec.js';
import { pingHealth, sendRequest, trimBase } from './lib/request.js';
import { useStored } from './lib/storage.js';
import { DEFAULT_BASE } from './config.js';
import Sidebar from './components/Sidebar.jsx';
import EndpointView from './components/EndpointView.jsx';
import ServerBar from './components/ServerBar.jsx';
import AuthPanel from './components/AuthPanel.jsx';
import Overview from './components/Overview.jsx';

const WAKE_RETRY_MS = 5000;
const WAKE_MAX_TRIES = 30; // about 2.5 minutes

function useHashSelection() {
  const read = () => decodeURIComponent(window.location.hash.replace(/^#\/?/, ''));
  const [id, setId] = useState(read);
  useEffect(() => {
    const on = () => setId(read());
    window.addEventListener('hashchange', on);
    return () => window.removeEventListener('hashchange', on);
  }, []);
  const select = useCallback((next) => {
    window.location.hash = next ? `/${encodeURIComponent(next)}` : '';
    setId(next || '');
  }, []);
  return [id, select];
}

export default function App({ loadBundledSpec = () => import('./spec/openapi.json').then((m) => m.default) }) {
  const [base, setBase] = useStored('ict10.base', DEFAULT_BASE);
  const [auth, setAuth] = useStored('ict10.auth', { token: '', user: null, apiKey: '' });
  const [sessions, setSessions] = useStored('ict10.sessions', []);
  const [results, setResults] = useStored('ict10.results', {});
  const [hints, setHints] = useStored('ict10.hints', {});
  const [spec, setSpec] = useState(null);
  const [specSource, setSpecSource] = useState('');
  const [server, setServer] = useState({ state: 'checking', tries: 0 });
  const [selectedId, select] = useHashSelection();
  const [menuOpen, setMenuOpen] = useState(false);
  const wakeRun = useRef(0);

  const prefix = spec ? apiPrefix(spec) : '/api/v1';

  useEffect(() => {
    let live = true;
    loadBundledSpec().then((s) => { if (live) { setSpec((cur) => cur || s); setSpecSource((cur) => cur || 'bundled'); } });
    return () => { live = false; };
  }, [loadBundledSpec]);

  const loadLiveSpec = useCallback(async () => {
    const r = await sendRequest({ method: 'get', url: `${trimBase(base)}/api/openapi.json`, headers: { Accept: 'application/json' }, timeoutMs: 20000 });
    if (r.ok && r.data?.paths) {
      setSpec(r.data);
      setSpecSource('live');
      return true;
    }
    return false;
  }, [base]);

  const wake = useCallback(async () => {
    const run = ++wakeRun.current;
    const startedAt = Date.now();
    setServer({ state: 'checking', tries: 0, startedAt });
    for (let i = 1; i <= WAKE_MAX_TRIES; i += 1) {
      if (run !== wakeRun.current) return;
      if (await pingHealth(base, '/api/v1')) {
        if (run !== wakeRun.current) return;
        setServer({ state: 'up', tries: i });
        loadLiveSpec();
        return;
      }
      if (run !== wakeRun.current) return;
      setServer({ state: 'waking', tries: i, startedAt });
      await new Promise((res) => setTimeout(res, WAKE_RETRY_MS));
    }
    if (run === wakeRun.current) setServer({ state: 'down', tries: WAKE_MAX_TRIES });
  }, [base, loadLiveSpec]);

  useEffect(() => {
    wake();
    return () => { wakeRun.current += 1; };
  }, [wake]);

  const ops = useMemo(() => (spec ? listOperations(spec) : []), [spec]);
  const groups = useMemo(() => groupByTag(ops), [ops]);
  const selected = ops.find((o) => o.id === selectedId) || null;

  const signIn = useCallback((token, user, label) => {
    setAuth((a) => ({ ...a, token, user }));
    if (!token) return;
    const name = label || `${user?.name || user?.email || user?.mobile || 'User'} (${(user?.roles || []).join(', ')})`;
    setSessions((list) => [{ label: name, token, user, id: user?._id || name }, ...list.filter((s) => s.id !== (user?._id || name))].slice(0, 12));
  }, [setAuth, setSessions]);

  const onResult = useCallback((op, res) => {
    setResults((r) => ({ ...r, [op.id]: { status: res.status, ok: res.ok, at: Date.now() } }));
    const d = res.data;
    if (!d || typeof d !== 'object') return;
    if (typeof d.token === 'string' && d.user) signIn(d.token, d.user);
    const next = {};
    if (d.devOtp) next.devOtp = d.devOtp;
    if (d.mfaToken) next.mfaToken = d.mfaToken;
    if (Object.keys(next).length) setHints((h) => ({ ...h, ...next }));
  }, [setResults, signIn, setHints]);

  const tried = ops.filter((o) => results[o.id]).length;
  const passed = ops.filter((o) => results[o.id]?.ok).length;

  const choose = (id) => { select(id); setMenuOpen(false); };

  return (
    <div className="flex h-screen flex-col">
      <ServerBar
        base={base}
        setBase={(b) => setBase(trimBase(b))}
        server={server}
        onWake={wake}
        specSource={specSource}
        opCount={ops.length}
        tried={tried}
        passed={passed}
        onHome={() => choose('')}
        onToggleMenu={() => setMenuOpen((v) => !v)}
      />
      <div className="flex min-h-0 flex-1">
        <aside className={`${menuOpen ? 'fixed inset-0 z-40 flex' : 'hidden'} w-full flex-col border-r border-slate-200 bg-white md:static md:z-auto md:flex md:w-80 lg:w-96`}>
          <div className="flex items-center justify-between border-b border-slate-200 px-4 py-2 md:hidden">
            <span className="font-semibold">APIs and sign-in</span>
            <button type="button" className="rounded-md px-3 py-1 text-sm font-medium text-indigo-700 hover:bg-indigo-50" onClick={() => setMenuOpen(false)}>Close</button>
          </div>
          <AuthPanel
            base={base}
            prefix={prefix}
            auth={auth}
            setAuth={setAuth}
            sessions={sessions}
            setSessions={setSessions}
            signIn={signIn}
            hints={hints}
            setHints={setHints}
            hasDevTools={ops.some((o) => o.path === '/dev/login')}
          />
          <Sidebar groups={groups} results={results} selectedId={selectedId} onSelect={choose} />
        </aside>
        <main className="scroll-thin min-w-0 flex-1 overflow-y-auto">
          {!spec && <p className="p-8 text-slate-500">Loading the API list…</p>}
          {spec && !selected && (
            <Overview
              groups={groups}
              results={results}
              onSelect={choose}
              onReset={() => setResults({})}
              server={server}
              signedIn={!!auth.token}
            />
          )}
          {spec && selected && (
            <EndpointView
              key={selected.id}
              op={selected}
              base={base}
              prefix={prefix}
              auth={auth}
              hints={hints}
              result={results[selected.id]}
              onResult={onResult}
              serverState={server.state}
            />
          )}
        </main>
      </div>
    </div>
  );
}
