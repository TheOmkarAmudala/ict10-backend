import { useEffect, useRef, useState } from 'react';
import MethodBadge from './MethodBadge.jsx';
import ResponsePanel from './ResponsePanel.jsx';
import { describeSchema, sampleFor } from '../lib/example.js';
import { idsFor, loadIds, rememberFromResponse, resourceForField, resourceForPath } from '../lib/ids.js';
import { buildHeaders, buildUrl, missingPathParams, sendRequest, toCurl } from '../lib/request.js';

const input = 'w-full rounded-md border border-slate-300 px-2 py-1.5 text-sm focus:border-indigo-500 focus:outline-none';
const newKey = () => (crypto.randomUUID ? crypto.randomUUID() : `key-${Date.now()}-${Math.random().toString(16).slice(2)}`);

/** Renders the backend's short markdown descriptions: paragraphs, `code` and **bold**. */
function Prose({ text }) {
  if (!text) return null;
  return text.split(/\n{2,}/).map((para, i) => (
    <p key={i} className="text-sm text-slate-700">
      {para.split(/(`[^`]+`|\*\*[^*]+\*\*)/g).map((part, j) => {
        if (part.startsWith('`')) return <code key={j} className="rounded bg-slate-100 px-1 font-mono text-xs">{part.slice(1, -1)}</code>;
        if (part.startsWith('**')) return <strong key={j}>{part.slice(2, -2)}</strong>;
        return part;
      })}
    </p>
  ));
}

function resourceForParam(op, name) {
  return name === 'id' ? resourceForPath(op.path, 'id') : resourceForField(name) || resourceForPath(op.path, name);
}

function initialBody(op, mode, hints) {
  if (!op.bodySchema || op.bodyType === 'application/octet-stream') return '';
  const sample = sampleFor(op.bodySchema, { mode, ids: loadIds() });
  if (sample && typeof sample === 'object' && !Array.isArray(sample)) {
    if ('otp' in sample && hints.devOtp) sample.otp = hints.devOtp;
    if ('mfaToken' in sample && hints.mfaToken) sample.mfaToken = hints.mfaToken;
  }
  return JSON.stringify(sample, null, 2);
}

function Field({ param, value, onChange, options }) {
  const schema = param.schema || {};
  const id = `p-${param.in}-${param.name}`;
  const listId = options?.length ? `${id}-ids` : undefined;
  let control;
  if (schema.enum || schema.type === 'boolean') {
    const values = schema.enum || ['true', 'false'];
    control = (
      <select id={id} className={input} value={value ?? ''} onChange={(e) => onChange(e.target.value)}>
        <option value="">{param.required ? 'Choose…' : '(not sent)'}</option>
        {values.map((v) => <option key={String(v)} value={String(v)}>{String(v)}</option>)}
      </select>
    );
  } else {
    control = (
      <>
        <input id={id} className={`${input} font-mono`} value={value ?? ''} list={listId} onChange={(e) => onChange(e.target.value)}
          placeholder={schema.default !== undefined ? `default ${schema.default}` : ''} spellCheck={false} />
        {listId && (
          <datalist id={listId}>
            {options.map((o) => <option key={o.id} value={o.id}>{o.label}</option>)}
          </datalist>
        )}
      </>
    );
  }
  return (
    <div>
      <label htmlFor={id} className="mb-0.5 flex items-baseline gap-2 text-xs">
        <span className="font-mono font-medium text-slate-800">{param.name}{param.required && <span className="text-rose-600">*</span>}</span>
        <span className="truncate text-slate-500">{param.description || describeSchema(schema)}</span>
      </label>
      {control}
    </div>
  );
}

export default function EndpointView({ op, base, prefix, auth, hints, result, onResult, serverState }) {
  const [ids, setIds] = useState(loadIds);
  const [pathValues, setPathValues] = useState(() => Object.fromEntries(op.pathParams.map((p) => [p.name, idsFor(ids, resourceForParam(op, p.name))[0]?.id || ''])));
  const [query, setQuery] = useState({});
  const [headers, setHeaders] = useState(() => Object.fromEntries(op.headerParams.map((h) => [h.name, h.name === 'Idempotency-Key' ? newKey() : ''])));
  const [mode, setMode] = useState('required');
  const [body, setBody] = useState(() => initialBody(op, 'required', hints));
  const [file, setFile] = useState(null);
  const [res, setRes] = useState(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  const [copied, setCopied] = useState(false);
  const [events, setEvents] = useState(null);
  const sourceRef = useRef(null);

  useEffect(() => () => sourceRef.current?.close(), []);

  const isStream = op.responseTypes.includes('text/event-stream');
  const isUpload = op.bodyType === 'application/octet-stream';
  const roles = auth.user?.roles || [];
  const roleMismatch = op.access.kind === 'roles' && auth.token && roles.length && !roles.includes('super_admin') && !op.access.roles.some((r) => roles.includes(r));
  const needsSignIn = ['roles', 'auth'].includes(op.access.kind) && !auth.token;

  const url = buildUrl(base, prefix, op.path, pathValues, query);
  const reqHeaders = buildHeaders(op, auth, headers);

  const regenerate = (m) => { setMode(m); setBody(initialBody(op, m, hints)); setProblem(''); };

  const startStream = () => {
    sourceRef.current?.close();
    setEvents([]);
    const es = new EventSource(url);
    sourceRef.current = es;
    es.onmessage = (e) => setEvents((list) => [...(list || []), e.data].slice(-200));
    es.onerror = () => setEvents((list) => [...(list || []), '(connection closed or failed)']);
    onResult(op, { ok: true, status: 200 });
  };

  const send = async () => {
    setProblem('');
    const missing = missingPathParams(op.path, pathValues);
    if (missing.length) { setProblem(`Fill in ${missing.join(', ')} first.`); return; }
    if (isStream) { startStream(); return; }
    let payload;
    if (isUpload) {
      payload = file || undefined;
    } else if (op.bodyType && body.trim()) {
      try { payload = JSON.stringify(JSON.parse(body)); } catch (e) { setProblem(`The body is not valid JSON: ${e.message}`); return; }
    }
    setBusy(true);
    const r = await sendRequest({ method: op.method, url, headers: reqHeaders, body: payload });
    setBusy(false);
    setRes(r);
    if (r.ok && r.data) setIds(rememberFromResponse(op.path, r.data));
    onResult(op, r);
    if (op.headerParams.some((h) => h.name === 'Idempotency-Key') && r.ok) setHeaders((h) => ({ ...h, 'Idempotency-Key': newKey() }));
  };

  const copyCurl = async () => {
    try {
      await navigator.clipboard.writeText(toCurl({ method: op.method, url, headers: reqHeaders, body: isUpload ? file : body.trim() ? body : '' }));
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch { /* clipboard blocked */ }
  };

  const onKey = (e) => { if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') { e.preventDefault(); send(); } };

  return (
    <div className="mx-auto max-w-5xl space-y-5 p-4 md:p-6" onKeyDown={onKey}>
      <header className="space-y-2">
        <p className="text-xs font-medium uppercase tracking-wide text-slate-500">{op.tag}</p>
        <h1 className="text-xl font-semibold text-slate-900">{op.summary}</h1>
        <div className="flex flex-wrap items-center gap-2">
          <MethodBadge method={op.method} className="text-xs" />
          <code className="break-all font-mono text-sm text-slate-800">{prefix}{op.path}</code>
        </div>
        <div className="flex flex-wrap gap-2 text-xs">
          <span className="rounded-full bg-slate-100 px-2 py-0.5 text-slate-700">Access: {op.access.label}</span>
          {result && <span className={`rounded-full px-2 py-0.5 ${result.ok ? 'bg-emerald-100 text-emerald-800' : 'bg-rose-100 text-rose-800'}`}>Last answer {result.status || 'none'}</span>}
        </div>
        <Prose text={op.description} />
        {needsSignIn && <p className="rounded-md bg-amber-50 px-3 py-2 text-sm text-amber-900">This API needs a signed-in user. Sign in on the left first.</p>}
        {roleMismatch && <p className="rounded-md bg-amber-50 px-3 py-2 text-sm text-amber-900">You're signed in as {roles.join(', ')}, and this API is for {op.access.roles.join(', ')} (or super_admin). Expect a 403 unless you switch role.</p>}
        {op.access.kind === 'apiKey' && !auth.apiKey && <p className="rounded-md bg-amber-50 px-3 py-2 text-sm text-amber-900">Partner APIs need an API key. Make one with POST /admin/partner-keys, then paste it under Token / key on the left.</p>}
        {op.path === '/payments/webhook' && <p className="rounded-md bg-slate-100 px-3 py-2 text-sm text-slate-700">The gateway signs this call with a secret the browser doesn't have, so expect it to be refused here. The automated tests cover it.</p>}
      </header>

      {(op.pathParams.length > 0 || op.queryParams.length > 0 || op.headerParams.length > 0) && (
        <section className="grid gap-3 rounded-lg border border-slate-200 bg-white p-4 sm:grid-cols-2">
          {op.pathParams.map((p) => (
            <Field key={`path-${p.name}`} param={{ ...p, required: true }} value={pathValues[p.name]}
              onChange={(v) => setPathValues({ ...pathValues, [p.name]: v })} options={idsFor(ids, resourceForParam(op, p.name))} />
          ))}
          {op.queryParams.map((p) => (
            <Field key={`query-${p.name}`} param={p} value={query[p.name]} onChange={(v) => setQuery({ ...query, [p.name]: v })}
              options={/Id$/.test(p.name) ? idsFor(ids, resourceForField(p.name)) : undefined} />
          ))}
          {op.headerParams.map((p) => (
            <Field key={`header-${p.name}`} param={p} value={headers[p.name]} onChange={(v) => setHeaders({ ...headers, [p.name]: v })} />
          ))}
        </section>
      )}

      {op.bodyType && !isUpload && (
        <section className="rounded-lg border border-slate-200 bg-white">
          <div className="flex flex-wrap items-center gap-2 border-b border-slate-200 px-4 py-2 text-sm">
            <span className="font-medium">Body</span>
            <span className="text-xs text-slate-500">{op.bodyType}</span>
            <span className="ml-auto flex gap-1 text-xs">
              <button type="button" onClick={() => regenerate('required')} className={`rounded px-2 py-1 ${mode === 'required' ? 'bg-slate-800 text-white' : 'hover:bg-slate-100'}`}>Required fields</button>
              <button type="button" onClick={() => regenerate('all')} className={`rounded px-2 py-1 ${mode === 'all' ? 'bg-slate-800 text-white' : 'hover:bg-slate-100'}`}>All fields</button>
            </span>
          </div>
          <textarea aria-label="Request body" value={body} onChange={(e) => setBody(e.target.value)} spellCheck={false}
            className="block h-64 w-full resize-y rounded-b-lg p-4 font-mono text-xs leading-relaxed focus:outline-none" />
        </section>
      )}

      {isUpload && (
        <section className="rounded-lg border border-slate-200 bg-white p-4 text-sm">
          <label className="block font-medium" htmlFor="upload">File to upload</label>
          <p className="mb-2 text-xs text-slate-500">Get the upload key and signed URL first with POST /media/uploads, then put the file here.</p>
          <input id="upload" type="file" onChange={(e) => setFile(e.target.files?.[0] || null)} />
        </section>
      )}

      <div className="flex flex-wrap items-center gap-3">
        <button type="button" onClick={send} disabled={busy}
          className="rounded-md bg-indigo-600 px-5 py-2 text-sm font-semibold text-white shadow-sm hover:bg-indigo-500 disabled:opacity-60">
          {busy ? 'Sending…' : isStream ? 'Listen' : 'Send'}
        </button>
        {isStream && events && <button type="button" className="rounded-md border border-slate-300 px-3 py-2 text-sm" onClick={() => { sourceRef.current?.close(); setEvents((e) => [...(e || []), '(stopped)']); }}>Stop</button>}
        <button type="button" onClick={copyCurl} className="rounded-md border border-slate-300 px-3 py-2 text-sm text-slate-700 hover:bg-slate-50">{copied ? 'Copied' : 'Copy as cURL'}</button>
        <span className="hidden text-xs text-slate-500 sm:inline">Ctrl+Enter sends</span>
        {busy && serverState !== 'up' && <span className="text-xs text-amber-700">The server is still waking up, so this can take up to a minute.</span>}
      </div>
      {problem && <p role="alert" className="text-sm text-rose-700">{problem}</p>}

      {events && (
        <section aria-label="Live events" className="rounded-lg border border-slate-200 bg-white">
          <p className="border-b border-slate-200 px-4 py-2 text-sm font-medium">Live events ({events.length})</p>
          <pre className="scroll-thin max-h-80 overflow-auto px-4 py-3 font-mono text-xs">{events.join('\n') || 'Waiting for events…'}</pre>
        </section>
      )}
      <ResponsePanel res={res} />
    </div>
  );
}
