import { Fragment, useState } from 'react';

function statusTone(status) {
  if (!status) return 'bg-rose-100 text-rose-800';
  if (status < 300) return 'bg-emerald-100 text-emerald-800';
  if (status < 400) return 'bg-sky-100 text-sky-800';
  if (status < 500) return 'bg-amber-100 text-amber-800';
  return 'bg-rose-100 text-rose-800';
}

const HINTS = {
  401: 'Not signed in, or the token was revoked. Sign in on the left (Demo role is quickest) and send again.',
  403: 'Your current role is not allowed here. Switch to a role this API lists, or to super_admin.',
  404: 'Nothing with that id. Ids reset when the free server restarts, so make the record again first.',
  409: 'Clashes with the current state, for example a duplicate code or a step done twice.',
  422: 'A business rule was not met. The message says which.',
  429: 'Rate limited. Wait a little and try again.',
};

export function bytes(n) {
  if (!n) return '0 B';
  if (n < 1024) return `${n} B`;
  return `${(n / 1024).toFixed(1)} KB`;
}

export default function ResponsePanel({ res }) {
  const [showHeaders, setShowHeaders] = useState(false);
  const [copied, setCopied] = useState(false);
  if (!res) return null;

  const body = res.data !== null && res.data !== undefined ? JSON.stringify(res.data, null, 2) : res.text;
  const copy = async () => {
    try { await navigator.clipboard.writeText(body || ''); setCopied(true); setTimeout(() => setCopied(false), 1500); } catch { /* clipboard blocked */ }
  };

  return (
    <section aria-label="Response" className="rounded-lg border border-slate-200 bg-white">
      <div className="flex flex-wrap items-center gap-3 border-b border-slate-200 px-4 py-2 text-sm">
        <span className={`rounded px-2 py-0.5 font-mono font-semibold ${statusTone(res.status)}`} data-testid="status">
          {res.status || 'No response'} {res.statusText || ''}
        </span>
        <span className="text-slate-600">{res.ms} ms</span>
        {res.size > 0 && <span className="text-slate-600">{bytes(res.size)}</span>}
        {res.requestId && <span className="truncate font-mono text-xs text-slate-500" title="X-Request-Id, useful when reading server logs">id {res.requestId}</span>}
        <span className="ml-auto flex gap-2">
          {res.headers && <button type="button" className="text-xs text-indigo-700 hover:underline" onClick={() => setShowHeaders(!showHeaders)}>{showHeaders ? 'Hide headers' : 'Headers'}</button>}
          {body && <button type="button" className="text-xs text-indigo-700 hover:underline" onClick={copy}>{copied ? 'Copied' : 'Copy'}</button>}
        </span>
      </div>
      {res.networkError && <p className="px-4 py-3 text-sm text-rose-800">{res.error}</p>}
      {!res.ok && HINTS[res.status] && <p className="border-b border-slate-100 bg-amber-50 px-4 py-2 text-xs text-amber-900">{HINTS[res.status]}</p>}
      {showHeaders && res.headers && (
        <dl className="grid grid-cols-[max-content_1fr] gap-x-4 gap-y-0.5 border-b border-slate-100 px-4 py-2 font-mono text-xs">
          {Object.entries(res.headers).map(([k, v]) => <Fragment key={k}><dt className="text-slate-500">{k}</dt><dd className="break-all">{v}</dd></Fragment>)}
        </dl>
      )}
      {res.blobUrl && (
        <p className="px-4 py-3 text-sm">
          {res.contentType || 'File'} received. <a className="font-medium text-indigo-700 underline" href={res.blobUrl} download={res.filename || 'download'}>Download {res.filename || 'file'}</a>
          {res.contentType?.includes('pdf') && <> or <a className="font-medium text-indigo-700 underline" href={res.blobUrl} target="_blank" rel="noreferrer">open it</a></>}
        </p>
      )}
      {body ? (
        <pre className="scroll-thin max-h-[60vh] overflow-auto px-4 py-3 font-mono text-xs leading-relaxed text-slate-800" data-testid="response-body">{body}</pre>
      ) : (!res.networkError && !res.blobUrl && <p className="px-4 py-3 text-sm text-slate-500">Empty body.</p>)}
    </section>
  );
}
