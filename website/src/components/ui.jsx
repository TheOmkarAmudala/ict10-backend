// Small building blocks shared by every page.
import { Link } from 'react-router-dom';
import { label } from '../lib/format.js';

export function Page({ title, intro, actions, children }) {
  return (
    <div className="mx-auto w-full max-w-7xl px-4 py-8 sm:px-6">
      {(title || actions) && (
        <div className="mb-6 flex flex-wrap items-end justify-between gap-4">
          <div>
            {title && <h1 className="text-3xl font-extrabold tracking-tight">{title}</h1>}
            {intro && <p className="mt-2 max-w-3xl text-royal-100">{intro}</p>}
          </div>
          {actions && <div className="flex flex-wrap gap-2">{actions}</div>}
        </div>
      )}
      {children}
    </div>
  );
}

export function Card({ title, actions, children, className = '' }) {
  return (
    <section className={`card p-5 ${className}`}>
      {(title || actions) && (
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          {title && <h2 className="text-lg font-bold">{title}</h2>}
          {actions}
        </div>
      )}
      {children}
    </section>
  );
}

export function Spinner({ text = 'Loading…' }) {
  return (
    <div className="flex items-center gap-3 py-6 text-royal-100" role="status">
      <span className="h-5 w-5 animate-spin rounded-full border-2 border-white/30 border-t-amber-300" />
      {text}
    </div>
  );
}

export function ErrorBox({ error, onRetry }) {
  if (!error) return null;
  return (
    <div className="my-3 rounded-lg border border-red-300/40 bg-red-500/15 px-4 py-3 text-sm text-red-100" role="alert">
      {error.message || String(error)}
      {onRetry && <button type="button" className="ml-3 font-semibold underline" onClick={onRetry}>Try again</button>}
    </div>
  );
}

export function Success({ children }) {
  if (!children) return null;
  return <div className="my-3 rounded-lg border border-emerald-300/40 bg-emerald-500/15 px-4 py-3 text-sm text-emerald-50" role="status">{children}</div>;
}

export function Empty({ children = 'Nothing here yet.' }) {
  return <p className="py-6 text-center text-royal-200">{children}</p>;
}

/** Loading, error and empty states around data from useApi. */
export function Loader({ q, empty, children }) {
  if (q.loading && !q.data) return <Spinner />;
  if (q.error) return <ErrorBox error={q.error} onRetry={q.reload} />;
  if (!q.data) return null;
  const items = Array.isArray(q.data) ? q.data : q.data.items;
  if (empty && Array.isArray(items) && !items.length) return <Empty>{empty}</Empty>;
  return children(q.data);
}

const TONES = {
  green: 'bg-emerald-400/20 text-emerald-100',
  amber: 'bg-amber-300/25 text-amber-100',
  red: 'bg-red-400/25 text-red-100',
  blue: 'bg-royal-400/30 text-royal-50',
  gray: 'bg-white/10 text-royal-100',
};
const STATUS_TONE = {
  live: 'red', scheduled: 'blue', confirmed: 'blue', finalised: 'green', completed: 'green', approved: 'green', paid: 'green', published: 'green', active: 'green', verified: 'green',
  pending: 'amber', submitted: 'amber', draft: 'gray', cancelled: 'red', rejected: 'red', abandoned: 'red', postponed: 'amber', innings_break: 'red', result_pending_approval: 'amber',
};
export function Badge({ children, tone }) {
  const t = tone || STATUS_TONE[String(children)] || 'gray';
  return <span className={`chip ${TONES[t]}`}>{label(children)}</span>;
}

export function Field({ label: text, children, hint }) {
  return (
    <label className="block">
      <span className="label">{text}</span>
      {children}
      {hint && <span className="mt-1 block text-xs text-royal-200">{hint}</span>}
    </label>
  );
}

export function Stat({ label: text, value, sub }) {
  return (
    <div className="rounded-xl bg-royal-950/40 p-4">
      <div className="text-xs font-semibold uppercase tracking-wide text-royal-200">{text}</div>
      <div className="mt-1 text-2xl font-extrabold">{value ?? '—'}</div>
      {sub && <div className="text-xs text-royal-200">{sub}</div>}
    </div>
  );
}

export function SignInPrompt({ what = 'this', roles }) {
  return (
    <Card>
      <p className="text-royal-100">Sign in to see {what}.{roles ? ` It needs one of these roles: ${roles.join(', ')}.` : ''}</p>
      <Link to="/signin" className="btn-primary mt-4">Sign in</Link>
    </Card>
  );
}

export function Tabs({ tabs, value, onChange }) {
  return (
    <div className="mb-5 flex flex-wrap gap-1 rounded-xl bg-royal-950/40 p-1" role="tablist">
      {tabs.map((t) => (
        <button key={t.value} type="button" role="tab" aria-selected={value === t.value}
          className={`rounded-lg px-3 py-1.5 text-sm font-semibold ${value === t.value ? 'bg-amber-400 text-royal-950' : 'text-royal-100 hover:bg-white/10'}`}
          onClick={() => onChange(t.value)}>{t.label}</button>
      ))}
    </div>
  );
}

/** Simple data table: columns = [{ key, label, render }]. */
export function DataTable({ rows, columns, empty }) {
  if (!rows?.length) return <Empty>{empty}</Empty>;
  return (
    <div className="overflow-x-auto">
      <table className="dtable">
        <thead><tr>{columns.map((c) => <th key={c.key}>{c.label}</th>)}</tr></thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={r._id || r.id || i} className="hover:bg-white/5">
              {columns.map((c) => <td key={c.key}>{c.render ? c.render(r) : String(r[c.key] ?? '')}</td>)}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
