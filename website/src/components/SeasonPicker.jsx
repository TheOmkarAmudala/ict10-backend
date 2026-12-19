import { useEffect } from 'react';
import { useApi } from '../lib/hooks.js';

/** Season dropdown. Picks the newest season automatically when none is chosen. */
export default function SeasonPicker({ value, onChange, includeAll = false }) {
  const q = useApi('/seasons');
  const items = q.data?.items || [];
  useEffect(() => {
    if (!value && items.length && !includeAll) onChange(items[0]._id);
  }, [value, items, includeAll, onChange]);
  return (
    <label className="flex items-center gap-2 text-sm">
      <span className="font-semibold text-royal-100">Season</span>
      <select className="input w-auto min-w-48" value={value || ''} onChange={(e) => onChange(e.target.value)} aria-label="Season">
        {includeAll && <option value="">All seasons</option>}
        {!items.length && <option value="">{q.loading ? 'Loading…' : 'No seasons yet'}</option>}
        {items.map((s) => <option key={s._id} value={s._id}>{s.name}</option>)}
      </select>
    </label>
  );
}
