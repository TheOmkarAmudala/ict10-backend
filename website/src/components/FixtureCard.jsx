import { Link } from 'react-router-dom';
import { Badge } from './ui.jsx';
import { dateTime } from '../lib/format.js';

export default function FixtureCard({ f, lk }) {
  const a = lk.teamName(f.teamAId); const b = lk.teamName(f.teamBId);
  const result = f.result?.summary ? `${f.result.winnerId ? lk.teamName(f.result.winnerId) : ''} ${f.result.summary}`.trim() : '';
  return (
    <Link to={`/fixtures/${f._id}`} className="card block p-4 no-underline transition hover:-translate-y-0.5 hover:bg-royal-700/80">
      <div className="flex items-center justify-between text-xs text-royal-200">
        <span>Match {f.matchNo} · {f.stage ? f.stage.replace(/_/g, ' ') : 'league'}</span>
        <Badge>{f.status}</Badge>
      </div>
      <div className="mt-3 space-y-1 text-lg font-bold">
        <div>{a}</div>
        <div className="text-sm font-medium text-royal-300">vs</div>
        <div>{b}</div>
      </div>
      <div className="mt-3 text-sm text-royal-100">{result || dateTime(f.startTime)}</div>
      {lk.venueName(f.venueId) && <div className="text-xs text-royal-300">{lk.venueName(f.venueId)}</div>}
    </Link>
  );
}
