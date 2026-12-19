// One API operation from the OpenAPI document as a form: path ids (with ids remembered from
// earlier answers), query filters, a JSON body started from the schema, and the answer below.
import { useMemo, useState } from 'react';
import { useAuth } from '../lib/auth.jsx';
import { getBase } from '../lib/api.js';
import { API_PREFIX } from '../config.js';
import { buildHeaders, buildUrl, sendRequest } from '../lib/request.js';
import { sampleFor, describeSchema } from '../lib/example.js';
import { idsFor, loadIds, rememberFromResponse, resourceForField, resourceForPath } from '../lib/ids.js';
import { Badge } from './ui.jsx';
import ResultView from './ResultView.jsx';

const METHOD_TONE = { get: 'bg-emerald-400/25 text-emerald-100', post: 'bg-amber-300/30 text-amber-50', put: 'bg-sky-300/25 text-sky-50', patch: 'bg-violet-300/25 text-violet-50', delete: 'bg-red-400/30 text-red-50' };

export function MethodTag({ method }) {
  return <span className={`chip w-16 justify-center font-mono uppercase ${METHOD_TONE[method] || ''}`}>{method}</span>;
}

function allowed(op, roles) {
  if (op.access.kind === 'public' || op.access.kind === 'optional') return true;
  if (op.access.kind === 'apiKey') return true;
  if (!roles.length) return false;
  if (op.access.kind === 'auth') return true;
  return roles.includes('super_admin') || op.access.roles.some((r) => roles.includes(r));
}

export default function OperationCard({ op, defaultOpen = false }) {
  const { token, roles } = useAuth();
  const [open, setOpen] = useState(defaultOpen);
  const [store, setStore] = useState(loadIds);
  const [pathValues, setPathValues] = useState(() => Object.fromEntries(op.pathParams.map((p) => {
    const res = p.name === 'id' ? resourceForPath(op.path, 'id') : resourceForField(p.name) || p.name;
    return [p.name, idsFor(loadIds(), res)[0]?.id || ''];
  })));
  const [query, setQuery] = useState({});
  const [headerValues, setHeaderValues] = useState({});
  const [apiKey, setApiKey] = useState('');
  const [file, setFile] = useState(null);
  const [body, setBody] = useState(() => (op.bodySchema && op.bodyType === 'application/json' ? JSON.stringify(sampleFor(op.bodySchema, { ids: loadIds() }), null, 2) : ''));
  const [busy, setBusy] = useState(false);
  const [res, setRes] = useState(null);
  const ok = allowed(op, roles);

  const options = useMemo(() => Object.fromEntries(op.pathParams.map((p) => {
    const r = p.name === 'id' ? resourceForPath(op.path, 'id') : resourceForField(p.name) || p.name;
    return [p.name, idsFor(store, r)];
  })), [op, store]);

  const send = async () => {
    setBusy(true); setRes(null);
    let payload;
    if (op.bodyType === 'application/octet-stream') payload = file || undefined;
    else if (op.bodyType && body.trim()) {
      try { payload = JSON.stringify(JSON.parse(body)); } catch (e) { setRes({ status: 0, networkError: true, error: `The body is not valid JSON: ${e.message}` }); setBusy(false); return; }
    }
    const extra = { ...headerValues };
    for (const h of op.headerParams) if (h.name === 'Idempotency-Key' && !extra[h.name]) extra[h.name] = `site-${op.id}-${Date.now()}`;
    const headers = buildHeaders(op, { token, apiKey }, extra);
    if (op.bodyType === 'application/octet-stream' && file?.type) headers['Content-Type'] = file.type;
    const url = buildUrl(getBase(), API_PREFIX, op.path, pathValues, query);
    const r = await sendRequest({ method: op.method, url, headers, body: payload });
    setRes(r);
    if (r.ok && r.data) setStore(rememberFromResponse(op.path, r.data));
    setBusy(false);
  };

  return (
    <div className="card overflow-hidden">
      <button type="button" className="flex w-full items-center gap-3 px-4 py-3 text-left hover:bg-white/5" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
        <MethodTag method={op.method} />
        <span className="min-w-0 flex-1">
          <span className="block truncate font-semibold">{op.summary}</span>
          <span className="block truncate font-mono text-xs text-royal-200">{op.path}</span>
        </span>
        <span className={`chip hidden sm:inline-flex ${ok ? 'bg-white/10 text-royal-100' : 'bg-red-400/20 text-red-100'}`} title={ok ? 'You can use this' : 'Your role cannot use this'}>{op.access.label}</span>
      </button>
      {open && (
        <div className="space-y-4 border-t border-white/10 p-4">
          {op.description && <p className="whitespace-pre-line text-sm text-royal-100">{op.description}</p>}
          {!ok && <p className="rounded-lg bg-red-500/15 p-3 text-sm text-red-100">{roles.length ? 'Your current role is not allowed here; the server will refuse it.' : 'Sign in first; this needs a signed-in user.'}</p>}
          {op.pathParams.length > 0 && (
            <div className="grid gap-3 sm:grid-cols-2">
              {op.pathParams.map((p) => (
                <label key={p.name} className="block">
                  <span className="label">{p.name}</span>
                  <input className="input font-mono" list={`${op.id}-${p.name}`} value={pathValues[p.name] || ''} onChange={(e) => setPathValues((v) => ({ ...v, [p.name]: e.target.value }))} placeholder={p.schema?.enum ? p.schema.enum.join(' | ') : 'id'} />
                  <datalist id={`${op.id}-${p.name}`}>
                    {(p.schema?.enum || []).map((x) => <option key={x} value={x} />)}
                    {options[p.name].map((x) => <option key={x.id} value={x.id}>{x.label}</option>)}
                  </datalist>
                </label>
              ))}
            </div>
          )}
          {op.queryParams.length > 0 && (
            <details className="rounded-lg bg-royal-950/30 p-3" open={op.queryParams.some((q) => q.required)}>
              <summary className="cursor-pointer text-sm font-semibold">Filters and options ({op.queryParams.length})</summary>
              <div className="mt-3 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                {op.queryParams.map((q) => (
                  <label key={q.name} className="block">
                    <span className="label">{q.name}{q.required ? ' *' : ''}</span>
                    {q.schema?.enum ? (
                      <select className="input" value={query[q.name] || ''} onChange={(e) => setQuery((v) => ({ ...v, [q.name]: e.target.value }))}><option value="">Any</option>{q.schema.enum.map((x) => <option key={x} value={x}>{x}</option>)}</select>
                    ) : (
                      <input className="input" list={/Id$/.test(q.name) ? `${op.id}-q-${q.name}` : undefined} value={query[q.name] || ''} onChange={(e) => setQuery((v) => ({ ...v, [q.name]: e.target.value }))} placeholder={describeSchema(q.schema)} />
                    )}
                    {/Id$/.test(q.name) && <datalist id={`${op.id}-q-${q.name}`}>{idsFor(store, resourceForField(q.name)).map((x) => <option key={x.id} value={x.id}>{x.label}</option>)}</datalist>}
                  </label>
                ))}
              </div>
            </details>
          )}
          {op.headerParams.filter((h) => h.name !== 'Idempotency-Key').map((h) => (
            <label key={h.name} className="block"><span className="label">{h.name}</span><input className="input" value={headerValues[h.name] || ''} onChange={(e) => setHeaderValues((v) => ({ ...v, [h.name]: e.target.value }))} /></label>
          ))}
          {op.access.kind === 'apiKey' && <label className="block"><span className="label">Partner API key (X-API-Key)</span><input className="input font-mono" value={apiKey} onChange={(e) => setApiKey(e.target.value)} placeholder="icl_..." /></label>}
          {op.bodyType === 'application/json' && (
            <label className="block">
              <span className="label">Request body (JSON)</span>
              <textarea className="input min-h-40 font-mono text-xs" value={body} onChange={(e) => setBody(e.target.value)} spellCheck="false" />
              <button type="button" className="mt-1 text-xs text-amber-300" onClick={() => setBody(JSON.stringify(sampleFor(op.bodySchema, { ids: store, mode: 'all' }), null, 2))}>Fill every field</button>
            </label>
          )}
          {op.bodyType === 'application/octet-stream' && <label className="block"><span className="label">File</span><input type="file" className="text-sm" onChange={(e) => setFile(e.target.files[0] || null)} /></label>}
          <button type="button" className="btn-primary" disabled={busy} onClick={send}>{busy ? 'Sending…' : 'Send request'}</button>
          {res && (
            <div className="rounded-xl border border-white/10 bg-royal-950/40 p-3">
              <div className="mb-2 flex flex-wrap items-center gap-2 text-sm">
                <Badge tone={res.ok ? 'green' : 'red'}>{res.status ? `${res.status} ${res.statusText || ''}` : 'No answer'}</Badge>
                {res.ms !== undefined && <span className="text-royal-200">{res.ms} ms</span>}
                {res.blobUrl && <a href={res.blobUrl} download={res.filename || 'download'} className="btn-ghost px-2 py-1 text-xs">Download file</a>}
              </div>
              {res.error && <p className="text-sm text-red-100">{res.error}</p>}
              {res.data !== null && res.data !== undefined && <ResultView data={res.data} />}
              {!res.data && res.text && <pre className="max-h-80 overflow-auto rounded-lg bg-royal-950/70 p-3 text-xs">{res.text}</pre>}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
