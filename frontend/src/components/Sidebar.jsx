import { useMemo, useState } from 'react';
import { filterOperations } from '../lib/spec.js';
import MethodBadge, { StatusDot } from './MethodBadge.jsx';

export default function Sidebar({ groups, results, selectedId, onSelect }) {
  const [query, setQuery] = useState('');
  const [expanded, setExpanded] = useState({});
  const searching = query.trim().length > 0;

  const shown = useMemo(() => groups
    .map((g) => ({ ...g, ops: filterOperations(g.ops, query) }))
    .filter((g) => g.ops.length), [groups, query]);

  const selectedTag = groups.find((g) => g.ops.some((o) => o.id === selectedId))?.tag;
  const isOpen = (tag) => searching || (expanded[tag] ?? tag === selectedTag);
  const toggle = (tag) => setExpanded((e) => ({ ...e, [tag]: !isOpen(tag) }));

  return (
    <nav className="flex min-h-0 flex-1 flex-col" aria-label="API list">
      <div className="border-b border-slate-200 p-3">
        <input type="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search 'refund', 'post fixtures'…"
          aria-label="Search APIs" className="w-full rounded-md border border-slate-300 px-2 py-1.5 text-sm focus:border-indigo-500 focus:outline-none" />
      </div>
      <div className="scroll-thin min-h-0 flex-1 overflow-y-auto pb-6">
        {shown.length === 0 && <p className="p-4 text-sm text-slate-500">No API matches "{query}".</p>}
        {shown.map((g) => {
          const done = g.ops.filter((o) => results[o.id]).length;
          const open = isOpen(g.tag);
          return (
            <div key={g.tag} className="border-b border-slate-100">
              <button type="button" onClick={() => toggle(g.tag)} aria-expanded={open}
                className="flex w-full items-center justify-between gap-2 px-3 py-2 text-left text-sm font-medium hover:bg-slate-50">
                <span className="truncate">{g.tag}</span>
                <span className={`shrink-0 rounded-full px-1.5 text-xs ${done === g.ops.length ? 'bg-emerald-100 text-emerald-800' : 'bg-slate-100 text-slate-600'}`}>
                  {done}/{g.ops.length}
                </span>
              </button>
              {open && (
                <ul className="pb-1">
                  {g.ops.map((op) => (
                    <li key={op.id}>
                      <button type="button" onClick={() => onSelect(op.id)} title={op.summary} aria-label={`${op.method.toUpperCase()} ${op.path}`}
                        aria-current={op.id === selectedId ? 'page' : undefined}
                        className={`flex w-full items-center gap-2 px-3 py-1 text-left text-xs ${op.id === selectedId ? 'bg-indigo-50 text-indigo-900' : 'text-slate-700 hover:bg-slate-50'}`}>
                        <MethodBadge method={op.method} />
                        <span className="min-w-0 flex-1 truncate font-mono">{op.path}</span>
                        <StatusDot result={results[op.id]} />
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          );
        })}
      </div>
    </nav>
  );
}
