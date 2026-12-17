import { useEffect, useState } from 'react';
import { DEFAULT_BASE, LOCAL_BASE } from '../config.js';

function Elapsed({ since }) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);
  return <>{Math.max(0, Math.round((now - since) / 1000))}s</>;
}

const STATE = {
  checking: { dot: 'bg-amber-400 animate-pulse', text: 'Checking server…' },
  waking: { dot: 'bg-amber-400 animate-pulse', text: 'Waking server…' },
  up: { dot: 'bg-emerald-500', text: 'Server is up' },
  down: { dot: 'bg-rose-500', text: 'Server not answering' },
};

export default function ServerBar({ base, setBase, server, onWake, specSource, opCount, tried, passed, onHome, onToggleMenu }) {
  const [draft, setDraft] = useState(base);
  useEffect(() => setDraft(base), [base]);
  const st = STATE[server.state] || STATE.checking;
  const apply = (e) => { e.preventDefault(); if (draft.trim()) setBase(draft.trim()); };

  return (
    <header className="border-b border-slate-200 bg-white">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-2">
        <button type="button" onClick={onToggleMenu} className="rounded-md border border-slate-300 px-2.5 py-1 text-sm md:hidden" aria-label="Open API list">Menu</button>
        <button type="button" onClick={onHome} className="flex items-center gap-2 font-semibold text-slate-900">
          <span className="grid h-7 w-7 place-items-center rounded-md bg-indigo-600 text-[11px] font-bold text-white">T10</span>
          ICT10 API Tester
        </button>
        <form onSubmit={apply} className="flex min-w-0 flex-1 items-center gap-2">
          <label htmlFor="base" className="text-sm text-slate-500">Server</label>
          <input id="base" value={draft} onChange={(e) => setDraft(e.target.value)} spellCheck={false}
            className="min-w-0 flex-1 rounded-md border border-slate-300 px-2 py-1 font-mono text-sm focus:border-indigo-500 focus:outline-none" />
          <button type="submit" className="rounded-md bg-slate-800 px-3 py-1 text-sm font-medium text-white hover:bg-slate-700">Use</button>
          <select aria-label="Preset servers" className="rounded-md border border-slate-300 px-1 py-1 text-sm" value=""
            onChange={(e) => e.target.value && setBase(e.target.value)}>
            <option value="">Presets</option>
            <option value={DEFAULT_BASE}>Render (live)</option>
            <option value={LOCAL_BASE}>Local (localhost:4000)</option>
          </select>
        </form>
        <div className="flex items-center gap-3 text-sm">
          <span className="flex items-center gap-1.5" role="status">
            <span className={`h-2.5 w-2.5 rounded-full ${st.dot}`} />
            {st.text}
            {server.state === 'waking' && server.startedAt && <span className="text-slate-500">(<Elapsed since={server.startedAt} />)</span>}
          </span>
          {server.state !== 'checking' && server.state !== 'waking' && (
            <button type="button" onClick={onWake} className="text-indigo-700 hover:underline">Check again</button>
          )}
          <span className="hidden text-slate-500 lg:inline" title={specSource === 'live' ? 'API list read from the server' : 'API list bundled with this app'}>
            {opCount} APIs ({specSource || '…'})
          </span>
          <span className="rounded-full bg-slate-100 px-2 py-0.5 text-slate-700" title="APIs you have sent at least once, and how many answered with a 2xx status">
            {tried}/{opCount} tried · {passed} OK
          </span>
        </div>
      </div>
      {server.state === 'waking' && (
        <p className="border-t border-amber-200 bg-amber-50 px-4 py-2 text-sm text-amber-900">
          The free Render server sleeps after about 15 minutes without traffic, and takes up to a minute to start again. I'm checking every 5 seconds; you can keep working meanwhile.
        </p>
      )}
      {server.state === 'down' && (
        <p className="border-t border-rose-200 bg-rose-50 px-4 py-2 text-sm text-rose-900">
          No answer from {base} for over two minutes. Check the server address, or open the Render dashboard to see whether the service is running, then press Check again.
        </p>
      )}
    </header>
  );
}
