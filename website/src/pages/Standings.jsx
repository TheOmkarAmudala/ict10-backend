import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useApi } from '../lib/hooks.js';
import { Page, Card, Loader, Tabs, DataTable } from '../components/ui.jsx';
import SeasonPicker from '../components/SeasonPicker.jsx';

const LEADERS = [['mostRuns', 'Most runs', 'runs'], ['mostWickets', 'Most wickets', 'wickets'], ['mostSixes', 'Most sixes', 'sixes']];

export default function Standings() {
  const [seasonId, setSeasonId] = useState('');
  const [tab, setTab] = useState('table');
  const [sort, setSort] = useState('runs');
  const table = useApi(seasonId && tab === 'table' ? `/seasons/${seasonId}/points-table` : null);
  const hist = useApi(seasonId && tab === 'table' ? `/seasons/${seasonId}/points-table/history` : null);
  const lb = useApi(seasonId && tab === 'leaders' ? `/seasons/${seasonId}/leaderboards` : null, { limit: 5 });
  const teams = useApi(seasonId && tab === 'teams' ? `/seasons/${seasonId}/team-stats` : null);
  const players = useApi(seasonId && tab === 'players' ? `/seasons/${seasonId}/player-stats` : null, { sort, limit: 50 });
  const rules = useApi(seasonId && tab === 'rules' ? `/seasons/${seasonId}/rules` : null);
  const format = useApi(seasonId && tab === 'rules' ? `/seasons/${seasonId}/format` : null);
  return (
    <Page title="Standings and stats" intro="The points table updates after every finalised result. Net run rate breaks ties.">
      <div className="mb-4"><SeasonPicker value={seasonId} onChange={setSeasonId} /></div>
      <Tabs value={tab} onChange={setTab} tabs={[{ value: 'table', label: 'Points table' }, { value: 'leaders', label: 'Leaderboards' }, { value: 'teams', label: 'Team stats' }, { value: 'players', label: 'Player stats' }, { value: 'rules', label: 'Rules and format' }]} />
      {tab === 'table' && (
        <div className="space-y-6">
          <Card><Loader q={table} empty="The table fills in after the first result.">{(d) => (
            <>
              <DataTable rows={d.rows} columns={[
                { key: 'position', label: '#' },
                { key: 'name', label: 'Team', render: (r) => <Link to={`/teams/${r.franchiseId}`} className="font-semibold">{r.name}</Link> },
                { key: 'played', label: 'P' }, { key: 'won', label: 'W' }, { key: 'lost', label: 'L' }, { key: 'tied', label: 'T' }, { key: 'noResult', label: 'NR' },
                { key: 'nrr', label: 'NRR', render: (r) => (r.nrr > 0 ? `+${r.nrr}` : r.nrr) },
                { key: 'points', label: 'Pts', render: (r) => <span className="font-black text-amber-300">{r.points}</span> },
              ]} />
              {d.tieBreak && <p className="mt-3 text-xs text-royal-200">{d.tieBreak} {d.nrrFormula}</p>}
            </>
          )}</Loader></Card>
          <Card title="How the table moved"><Loader q={hist} empty="No finalised results yet.">{(d) => (
            <ol className="space-y-2 text-sm">{d.items.map((s, i) => <li key={s._id} className="rounded-lg bg-royal-950/40 p-3">After result {i + 1}: {s.rows.map((r) => `${r.position}. ${r.name} (${r.points})`).join(' · ')}</li>)}</ol>
          )}</Loader></Card>
        </div>
      )}
      {tab === 'leaders' && <Loader q={lb}>{(d) => (
        <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-3">{LEADERS.filter(([k]) => d[k]).map(([k, t, f]) => (
          <Card key={k} title={t}>{d[k].length ? <ol className="space-y-2">{d[k].map((p, i) => <li key={p.playerId} className="flex justify-between gap-2"><Link to={`/players/${p.playerId}`}>{i + 1}. {p.name}</Link><span className="font-bold text-amber-300">{p[f]}</span></li>)}</ol> : <p className="text-royal-200">No data yet.</p>}</Card>
        ))}</div>
      )}</Loader>}
      {tab === 'teams' && <Card><Loader q={teams} empty="No finalised matches yet.">{(d) => (
        <DataTable rows={d.items} columns={[
          { key: 'name', label: 'Team', render: (r) => <Link to={`/teams/${r.franchiseId}`}>{r.name}</Link> },
          { key: 'played', label: 'P' }, { key: 'won', label: 'W' }, { key: 'lost', label: 'L' }, { key: 'runsFor', label: 'Runs for' }, { key: 'runsAgainst', label: 'Runs against' }, { key: 'highestTotal', label: 'Highest' },
          { key: 'form', label: 'Form', render: (r) => (r.form || []).join(' ') },
        ]} />
      )}</Loader></Card>}
      {tab === 'players' && (
        <Card actions={<select className="input w-auto" value={sort} onChange={(e) => setSort(e.target.value)} aria-label="Sort by">{['runs', 'wickets', 'sixes', 'strikeRate', 'economy', 'matches'].map((s) => <option key={s} value={s}>Sort by {s}</option>)}</select>}>
          <Loader q={players} empty="No player stats yet.">{(d) => (
            <DataTable rows={d.items} columns={[
              { key: 'name', label: 'Player', render: (r) => <Link to={`/players/${r.playerId}`}>{r.name}</Link> },
              { key: 'matches', label: 'M' }, { key: 'runs', label: 'Runs' }, { key: 'highest', label: 'HS' }, { key: 'strikeRate', label: 'SR' }, { key: 'wickets', label: 'Wkts' }, { key: 'economy', label: 'Econ' }, { key: 'bestFigures', label: 'Best' },
            ]} />
          )}</Loader>
        </Card>
      )}
      {tab === 'rules' && (
        <div className="grid gap-4 md:grid-cols-2">
          <Card title="Playing conditions"><Loader q={rules}>{(d) => (
            <dl className="grid grid-cols-2 gap-2 text-sm">{Object.entries(d.rules || {}).filter(([, v]) => typeof v !== 'object').map(([k, v]) => <div key={k} className="contents"><dt className="text-royal-200">{k.replace(/([A-Z])/g, ' $1').toLowerCase()}</dt><dd className="font-semibold">{String(v)}</dd></div>)}
              {d.rules?.points && <><dt className="text-royal-200">points</dt><dd className="font-semibold">Win {d.rules.points.win}, tie {d.rules.points.tie}, no result {d.rules.points.noResult}</dd></>}
            </dl>
          )}</Loader></Card>
          <Card title="Season format"><Loader q={format}>{(d) => <p className="text-royal-100">{d.format?.type?.replace(/_/g, ' ')} · {d.format?.legs} leg(s){d.format?.playoffTeams ? ` · top ${d.format.playoffTeams} to the playoffs` : ''}</p>}</Loader></Card>
        </div>
      )}
    </Page>
  );
}
