import { useState } from 'react';
import { useApi } from '../lib/hooks.js';
import { useLookups } from '../lib/lookups.js';
import { api, saveFile } from '../lib/api.js';
import { Page, Loader, ErrorBox } from '../components/ui.jsx';
import SeasonPicker from '../components/SeasonPicker.jsx';
import FixtureCard from '../components/FixtureCard.jsx';

const STATUSES = ['', 'scheduled', 'live', 'innings_break', 'completed', 'finalised', 'postponed', 'cancelled', 'abandoned'];

export default function Fixtures() {
  const [seasonId, setSeasonId] = useState('');
  const [status, setStatus] = useState('');
  const [teamId, setTeamId] = useState('');
  const [err, setErr] = useState(null);
  const lk = useLookups();
  const q = useApi(seasonId ? '/fixtures' : null, { seasonId, status, franchiseId: teamId, limit: 100 });
  const download = async () => {
    setErr(null);
    try { saveFile(await api('GET', '/fixtures/export', { query: { seasonId } }), 'fixtures.csv'); } catch (e) { setErr(e); }
  };
  return (
    <Page title="Fixtures and results" intro="Every match of the season. Open a match for the live scorecard, ball-by-ball commentary and the match report."
      actions={<button type="button" className="btn-ghost" onClick={download} disabled={!seasonId}>Download schedule (CSV)</button>}>
      <div className="mb-6 flex flex-wrap gap-3">
        <SeasonPicker value={seasonId} onChange={setSeasonId} />
        <select className="input w-auto" value={status} onChange={(e) => setStatus(e.target.value)} aria-label="Status">
          {STATUSES.map((s) => <option key={s} value={s}>{s ? s.replace(/_/g, ' ') : 'Any status'}</option>)}
        </select>
        <select className="input w-auto" value={teamId} onChange={(e) => setTeamId(e.target.value)} aria-label="Team">
          <option value="">All teams</option>
          {lk.teams.filter((t) => !seasonId || (t.seasonIds || []).includes(seasonId)).map((t) => <option key={t._id} value={t._id}>{t.name}</option>)}
        </select>
      </div>
      <ErrorBox error={err} />
      <Loader q={q} empty="No matches match these filters.">
        {(d) => <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">{d.items.map((f) => <FixtureCard key={f._id} f={f} lk={lk} />)}</div>}
      </Loader>
    </Page>
  );
}
