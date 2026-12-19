import { useMemo, useState } from 'react';
import { DataTable } from './ui.jsx';

const isScalar = (v) => v === null || ['string', 'number', 'boolean'].includes(typeof v);
const show = (v) => {
  if (v === null || v === undefined) return '';
  if (typeof v === 'boolean') return v ? 'yes' : 'no';
  if (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}T/.test(v)) return new Date(v).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' });
  return String(v);
};

/** Shows an API answer: list answers as a table, objects as key/value pairs, with the raw JSON one click away. */
export default function ResultView({ data }) {
  const [raw, setRaw] = useState(false);
  const list = Array.isArray(data) ? data : Array.isArray(data?.items) ? data.items : null;
  const columns = useMemo(() => {
    if (!list?.length) return [];
    const keys = [];
    for (const row of list.slice(0, 10)) for (const [k, v] of Object.entries(row || {})) if (isScalar(v) && !keys.includes(k) && !/^(passwordHash|__v)$/.test(k)) keys.push(k);
    const preferred = ['name', 'title', 'ref', 'caseNo', 'code', 'status', 'matchNo'];
    keys.sort((a, b) => (preferred.indexOf(a) === -1 ? 99 : preferred.indexOf(a)) - (preferred.indexOf(b) === -1 ? 99 : preferred.indexOf(b)));
    return keys.slice(0, 7).map((k) => ({ key: k, label: k, render: (r) => <span className="break-all">{show(r[k])}</span> }));
  }, [list]);
  if (data === null || data === undefined) return <p className="text-sm text-royal-200">No content.</p>;
  return (
    <div>
      <div className="mb-2 flex justify-end"><button type="button" className="text-xs font-semibold text-amber-300" onClick={() => setRaw((v) => !v)}>{raw ? 'Show as table' : 'Show raw JSON'}</button></div>
      {raw || typeof data !== 'object' ? (
        <pre className="max-h-96 overflow-auto rounded-lg bg-royal-950/70 p-3 text-xs">{typeof data === 'string' ? data : JSON.stringify(data, null, 2)}</pre>
      ) : list ? (
        <>
          {typeof data.total === 'number' && <p className="mb-2 text-xs text-royal-200">{data.total} in total</p>}
          <DataTable rows={list} columns={columns} empty="The list is empty." />
        </>
      ) : (
        <dl className="grid gap-x-4 gap-y-1 text-sm sm:grid-cols-[auto,1fr]">
          {Object.entries(data).map(([k, v]) => (
            <div key={k} className="contents"><dt className="text-royal-200">{k}</dt><dd className="break-all">{isScalar(v) ? show(v) : <code className="text-xs text-royal-100">{JSON.stringify(v).slice(0, 300)}</code>}</dd></div>
          ))}
        </dl>
      )}
    </div>
  );
}
