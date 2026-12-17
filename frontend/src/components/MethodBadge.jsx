const COLORS = {
  get: 'bg-sky-100 text-sky-800',
  post: 'bg-emerald-100 text-emerald-800',
  put: 'bg-amber-100 text-amber-800',
  patch: 'bg-violet-100 text-violet-800',
  delete: 'bg-rose-100 text-rose-800',
};

export default function MethodBadge({ method, className = '' }) {
  return (
    <span className={`inline-block w-14 shrink-0 rounded px-1 py-0.5 text-center font-mono text-[10px] font-bold uppercase ${COLORS[method] || 'bg-slate-100'} ${className}`}>
      {method}
    </span>
  );
}

export function StatusDot({ result }) {
  if (!result) return <span className="h-2 w-2 shrink-0 rounded-full border border-slate-300" title="Not tried yet" />;
  return (
    <span className={`h-2 w-2 shrink-0 rounded-full ${result.ok ? 'bg-emerald-500' : 'bg-rose-500'}`}
      title={`Last answer: ${result.status || 'no response'}`} />
  );
}
