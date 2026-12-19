import { useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { useApi } from '../lib/hooks.js';
import { useLookups } from '../lib/lookups.js';
import { Page, Card, Loader, DataTable, Empty } from '../components/ui.jsx';
import SeasonPicker from '../components/SeasonPicker.jsx';
import FixtureCard from '../components/FixtureCard.jsx';

export function Teams() {
  const [seasonId, setSeasonId] = useState('');
  const q = useApi('/franchises', { seasonId });
  return (
    <Page title="Teams" intro="Every franchise in the league, with its squad, creators and fixtures.">
      <div className="mb-6"><SeasonPicker value={seasonId} onChange={setSeasonId} includeAll /></div>
      <Loader q={q} empty="No teams yet.">{(d) => (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">{d.items.map((t) => (
          <Link key={t._id} to={`/teams/${t._id}`} className="card block p-5 no-underline hover:bg-royal-700/80">
            <div className="flex items-center gap-4">
              <span className="grid h-14 w-14 place-items-center rounded-full text-sm font-black" style={{ background: t.primaryColour || '#4169e1' }}>{t.code?.slice(0, 3)}</span>
              <div><div className="text-lg font-bold">{t.name}</div><div className="text-sm text-royal-200">{t.region}</div></div>
            </div>
            {t.about && <p className="mt-3 text-sm text-royal-100">{t.about}</p>}
          </Link>
        ))}</div>
      )}</Loader>
    </Page>
  );
}

export function TeamDetail() {
  const { id } = useParams();
  const q = useApi(`/franchises/${id}`);
  const fx = useApi('/fixtures', { franchiseId: id, limit: 12 });
  const lk = useLookups();
  return (
    <Page>
      <Loader q={q}>{(t) => (
        <div className="space-y-6">
          <div className="card overflow-hidden"><div className="p-6" style={{ background: `linear-gradient(120deg, ${t.primaryColour || '#4169e1'}, #1e3378)` }}>
            <div className="text-sm text-royal-50">{t.region}</div>
            <h1 className="text-4xl font-black">{t.name}</h1>
            {t.about && <p className="mt-2 max-w-2xl text-royal-50">{t.about}</p>}
          </div></div>
          <Card title="Squad"><DataTable rows={t.squad} empty="The squad is announced after trials." columns={[
            { key: 'jerseyNumber', label: '#' },
            { key: 'name', label: 'Player', render: (p) => <Link to={`/players/${p.registrationId}`}>{p.name}</Link> },
            { key: 'playingRole', label: 'Role', render: (p) => String(p.playingRole || '').replace(/_/g, ' ') },
            { key: 'iconType', label: '', render: (p) => (p.iconType ? String(p.iconType).replace(/_/g, ' ') : '') },
          ]} /></Card>
          {t.creators?.length > 0 && <Card title="Creators"><div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">{t.creators.map((c) => (
            <div key={c._id} className="rounded-xl bg-royal-950/40 p-4"><div className="font-bold">{c.name}</div><div className="text-xs text-royal-200">{(c.handles || []).map((h) => `${h.platform} ${h.followers.toLocaleString('en-IN')}`).join(' · ')}</div></div>
          ))}</div></Card>}
          <Card title="Fixtures"><Loader q={fx} empty="No fixtures yet.">{(d) => <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">{d.items.map((f) => <FixtureCard key={f._id} f={f} lk={lk} />)}</div>}</Loader></Card>
        </div>
      )}</Loader>
    </Page>
  );
}

export function Players() {
  const [seasonId, setSeasonId] = useState('');
  const [text, setText] = useState('');
  const [role, setRole] = useState('');
  const q = useApi('/players', { seasonId, q: text, role, limit: 60 });
  return (
    <Page title="Players" intro="Public profiles of players who chose to share them.">
      <div className="mb-6 flex flex-wrap gap-3">
        <SeasonPicker value={seasonId} onChange={setSeasonId} includeAll />
        <input className="input w-60" placeholder="Search by name" value={text} onChange={(e) => setText(e.target.value)} aria-label="Search players" />
        <select className="input w-auto" value={role} onChange={(e) => setRole(e.target.value)} aria-label="Playing role">
          <option value="">Any role</option>{['batter', 'bowler', 'all_rounder', 'wicket_keeper'].map((r) => <option key={r} value={r}>{r.replace(/_/g, ' ')}</option>)}
        </select>
      </div>
      <Loader q={q} empty="No players found.">{(d) => (
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">{d.items.map((p) => (
          <Link key={p._id} to={`/players/${p._id}`} className="card block p-4 no-underline hover:bg-royal-700/80">
            <div className="font-bold">{p.name}</div>
            <div className="text-sm text-royal-200">{String(p.playingRole || '').replace(/_/g, ' ')} · {String(p.battingStyle || '').replace(/_/g, ' ')}</div>
          </Link>
        ))}</div>
      )}</Loader>
    </Page>
  );
}

export function PlayerDetail() {
  const { id } = useParams();
  const q = useApi(`/players/${id}`);
  const lk = useLookups();
  return (
    <Page>
      <Loader q={q}>{(p) => (
        <div className="space-y-6">
          <div className="card p-6">
            <h1 className="text-4xl font-black">{p.name}</h1>
            <p className="mt-1 text-royal-100">{String(p.playingRole || '').replace(/_/g, ' ')} · bats {String(p.battingStyle || '').replace(/_/g, ' ')} · bowls {String(p.bowlingStyle || '').replace(/_/g, ' ')}</p>
            {p.franchiseId && <Link to={`/teams/${p.franchiseId}`} className="mt-2 inline-block font-semibold text-amber-300">{lk.teamName(p.franchiseId)}</Link>}
          </div>
          <Card title="Season statistics">
            {p.stats ? (
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-4 lg:grid-cols-6">
                {[['Matches', 'matches'], ['Runs', 'runs'], ['Highest', 'highest'], ['Strike rate', 'strikeRate'], ['Fours', 'fours'], ['Sixes', 'sixes'], ['Wickets', 'wickets'], ['Economy', 'economy'], ['Best', 'bestFigures'], ['Catches', 'catches']].map(([l, k]) => (
                  <div key={k} className="rounded-xl bg-royal-950/40 p-3"><div className="text-xs text-royal-200">{l}</div><div className="text-xl font-black">{p.stats[k] ?? '—'}</div></div>
                ))}
              </div>
            ) : <Empty>No statistics yet.</Empty>}
          </Card>
        </div>
      )}</Loader>
    </Page>
  );
}
