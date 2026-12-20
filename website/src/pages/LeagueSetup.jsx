// League setup for admins: season, places and venues, teams, district mapping, rules, fixtures and staff.
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useAuth } from '../lib/auth.jsx';
import { useApi, useAction } from '../lib/hooks.js';
import { api } from '../lib/api.js';
import { Page, Card, Field, ErrorBox, Success, Loader, Badge, Tabs, DataTable, SignInPrompt, Empty } from '../components/ui.jsx';
import { dateTime, date, label } from '../lib/format.js';
import { ALL_POSITIONS } from '../data/organisation.js';

const TABS = [
  { value: 'overview', label: 'Overview' },
  { value: 'season', label: 'Season' },
  { value: 'places', label: 'Places and venues' },
  { value: 'teams', label: 'Teams' },
  { value: 'districts', label: 'Districts to teams' },
  { value: 'rules', label: 'Playing rules' },
  { value: 'fixtures', label: 'Fixtures' },
  { value: 'staff', label: 'Staff and roles' },
];
const STATUSES = ['draft', 'registration_open', 'registration_closed', 'in_progress', 'completed', 'archived'];
const STAFF_ROLES = ['franchise_owner', 'team_manager', 'umpire', 'scorer', 'media', 'medical', 'finance', 'admin', 'super_admin', 'brand'];
const today = () => new Date().toISOString().slice(0, 10);
const istIso = (local) => (local ? new Date(`${local}:00+05:30`).toISOString() : undefined);
const dayIso = (d) => (d ? new Date(`${d}T00:00:00+05:30`).toISOString() : undefined);
const clean = (o) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== '' && v !== undefined && v !== null));
const codeOf = (s, n = 12) => String(s || '').toUpperCase().replace(/[^A-Z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, n);

/** All seasons, drafts included (the public list hides drafts). */
function useSeasons() {
  const open = useApi('/seasons');
  const drafts = useApi('/seasons', { status: 'draft' });
  const items = useMemo(() => {
    const seen = new Map();
    [...(drafts.data?.items || []), ...(open.data?.items || [])].forEach((s) => seen.set(s._id, s));
    return [...seen.values()].sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
  }, [open.data, drafts.data]);
  const reload = useCallback(() => { open.reload(); drafts.reload(); }, [open, drafts]);
  return { items, loading: open.loading || drafts.loading, error: open.error || drafts.error, reload };
}

function Form({ action, children, submit, done, className = '' }) {
  return (
    <form className={`space-y-3 ${className}`} onSubmit={(e) => { e.preventDefault(); action.run(); }}>
      {children}
      <ErrorBox error={action.error} />
      {action.result && done && <Success>{typeof done === 'function' ? done(action.result) : done}</Success>}
      <button type="submit" className="btn-primary" disabled={action.busy}>{action.busy ? 'Saving…' : submit}</button>
    </form>
  );
}

const useForm = (init) => {
  const [f, setF] = useState(init);
  const set = (k) => (e) => setF((x) => ({ ...x, [k]: e.target.type === 'checkbox' ? e.target.checked : e.target.value }));
  return [f, set, setF];
};

/* ------------------------------ Overview ------------------------------ */
function Overview({ season, go }) {
  const sid = season?._id;
  const venues = useApi('/venues');
  const teams = useApi(sid ? '/franchises' : null, { seasonId: sid });
  const maps = useApi(sid ? '/admin/geo/mappings' : null, { seasonId: sid, status: 'approved' });
  const rules = useApi(sid ? `/seasons/${sid}/rules` : null);
  const fixtures = useApi(sid ? '/fixtures' : null, { seasonId: sid, limit: 100 });
  const steps = [
    { tab: 'season', text: 'Create the season', done: !!season },
    { tab: 'places', text: 'Add states, districts, hubs and at least one venue', done: (venues.data?.items || []).length > 0 },
    { tab: 'teams', text: 'Create at least two teams and enter them in the season', done: (teams.data?.items || []).length >= 2 },
    { tab: 'districts', text: 'Link districts to teams (a second admin approves)', done: (maps.data?.items || []).length > 0 },
    { tab: 'rules', text: 'Approve playing rules (super admin)', done: !!rules.data?.approved },
    { tab: 'season', text: 'Open registration so players can sign up', done: season && season.status !== 'draft' },
    { tab: 'fixtures', text: 'Publish the fixtures and assign umpires and scorers', done: (fixtures.data?.items || []).length > 0 },
  ];
  return (
    <div className="grid gap-6 lg:grid-cols-3">
      <Card title={season ? `Setting up ${season.name}` : 'Start a season'} className="lg:col-span-2">
        <ol className="space-y-2">
          {steps.map((s, i) => (
            <li key={s.text} className="flex items-center justify-between gap-3 rounded-lg bg-royal-950/40 px-4 py-3">
              <span className="flex items-center gap-3"><span className={`grid h-7 w-7 place-items-center rounded-full text-sm font-bold ${s.done ? 'bg-emerald-500 text-white' : 'bg-white/10'}`}>{s.done ? '✓' : i + 1}</span>{s.text}</span>
              <button type="button" className="btn-ghost text-sm" onClick={() => go(s.tab)}>{s.done ? 'Review' : 'Open'}</button>
            </li>
          ))}
        </ol>
      </Card>
      <Card title="Who does what">
        <p className="text-sm text-royal-100">Each department in the ICL-T10 organisation has a head, duties and a login role. Give staff their accounts from Staff and roles.</p>
        <div className="mt-4 flex flex-wrap gap-2"><Link to="/organisation" className="btn-blue">Organisation structure</Link><button type="button" className="btn-ghost" onClick={() => go('staff')}>Staff and roles</button></div>
      </Card>
    </div>
  );
}

/* ------------------------------ Season ------------------------------ */
function SeasonTab({ seasons, season, setSeasonId }) {
  const [f, set] = useForm({ name: '', code: '', startDate: '', endDate: '', teamCount: 8, squadMin: 11, squadMax: 18, minAge: 14, maxAge: 45 });
  const create = useAction(() => api('POST', '/admin/seasons', { body: clean({
    name: f.name, code: f.code || codeOf(f.name, 20), startDate: dayIso(f.startDate), endDate: dayIso(f.endDate),
    teamCount: Number(f.teamCount), squadMin: Number(f.squadMin), squadMax: Number(f.squadMax), eligibility: { minAge: Number(f.minAge), maxAge: Number(f.maxAge) },
  }) }).then((s) => { seasons.reload(); setSeasonId(s._id); return s; }));
  const status = useAction((next) => api('PATCH', `/admin/seasons/${season._id}`, { body: { status: next } }).then((s) => { seasons.reload(); return s; }));
  const [fm, setFm] = useForm({ type: 'league', legs: 1, playoffTeams: 4, pointsForWin: 2, pointsForTie: 1, pointsForNoResult: 1 });
  const format = useAction(() => api('PUT', `/admin/seasons/${season._id}/format`, { body: clean({
    type: fm.type, legs: Number(fm.legs), ...(fm.type === 'league_then_playoffs' ? { playoffTeams: Number(fm.playoffTeams) } : {}),
    pointsForWin: Number(fm.pointsForWin), pointsForTie: Number(fm.pointsForTie), pointsForNoResult: Number(fm.pointsForNoResult),
  }) }));
  return (
    <div className="grid gap-6 lg:grid-cols-2">
      <Card title="Seasons">
        <DataTable rows={seasons.items} empty="No seasons yet." columns={[
          { key: 'name', label: 'Season', render: (s) => <button type="button" className={`text-left font-semibold ${season?._id === s._id ? 'text-amber-300' : ''}`} onClick={() => setSeasonId(s._id)}>{s.name}</button> },
          { key: 'dates', label: 'Dates', render: (s) => `${date(s.startDate)} to ${date(s.endDate)}` },
          { key: 'status', label: 'Status', render: (s) => <Badge>{s.status}</Badge> },
        ]} />
      </Card>
      <Card title="Create a season">
        <Form action={create} submit="Create season" done={(s) => `${s.name} is created as a draft. Open registration below when it is ready.`}>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Name"><input className="input" value={f.name} onChange={set('name')} required placeholder="ICL T10 Season 1" /></Field>
            <Field label="Code" hint="Capitals and numbers, for example S1-2027"><input className="input" value={f.code} onChange={set('code')} placeholder={codeOf(f.name, 20) || 'S1-2027'} pattern="[A-Z0-9-]{2,20}" /></Field>
            <Field label="Starts"><input className="input" type="date" value={f.startDate} onChange={set('startDate')} required /></Field>
            <Field label="Ends"><input className="input" type="date" value={f.endDate} onChange={set('endDate')} required /></Field>
            <Field label="Number of teams"><input className="input" type="number" min="2" max="64" value={f.teamCount} onChange={set('teamCount')} /></Field>
            <Field label="Squad size (min to max)"><div className="flex gap-2"><input className="input" type="number" min="11" max="40" value={f.squadMin} onChange={set('squadMin')} /><input className="input" type="number" min="11" max="40" value={f.squadMax} onChange={set('squadMax')} /></div></Field>
            <Field label="Player age (min to max)"><div className="flex gap-2"><input className="input" type="number" min="5" max="60" value={f.minAge} onChange={set('minAge')} /><input className="input" type="number" min="5" max="80" value={f.maxAge} onChange={set('maxAge')} /></div></Field>
          </div>
        </Form>
      </Card>
      {season && (
        <>
          <Card title={`Status of ${season.name}`}>
            <p className="mb-3 text-sm text-royal-100">Now <Badge>{season.status}</Badge>. Players can register only while the status is registration open. Draft seasons are hidden from the public site.</p>
            <div className="flex flex-wrap gap-2">
              {STATUSES.filter((s) => s !== season.status).map((s) => <button key={s} type="button" className="btn-ghost text-sm" disabled={status.busy} onClick={() => status.run(s)}>Set to {label(s)}</button>)}
            </div>
            <ErrorBox error={status.error} />
          </Card>
          <Card title="Competition format">
            <Form action={format} submit="Save format" done="Format saved.">
              <div className="grid gap-3 sm:grid-cols-2">
                <Field label="Format"><select className="input" value={fm.type} onChange={setFm('type')}><option value="league">League</option><option value="league_then_playoffs">League, then playoffs</option><option value="knockout">Knockout</option></select></Field>
                <Field label="Each pair plays"><select className="input" value={fm.legs} onChange={setFm('legs')}><option value="1">Once</option><option value="2">Twice (home and away)</option></select></Field>
                {fm.type === 'league_then_playoffs' && <Field label="Playoff teams"><select className="input" value={fm.playoffTeams} onChange={setFm('playoffTeams')}><option value="2">2</option><option value="4">4</option></select></Field>}
                <Field label="Points for a win, tie, no result"><div className="flex gap-2"><input className="input" type="number" min="0" value={fm.pointsForWin} onChange={setFm('pointsForWin')} /><input className="input" type="number" min="0" value={fm.pointsForTie} onChange={setFm('pointsForTie')} /><input className="input" type="number" min="0" value={fm.pointsForNoResult} onChange={setFm('pointsForNoResult')} /></div></Field>
              </div>
            </Form>
          </Card>
        </>
      )}
    </div>
  );
}

/* ------------------------------ Places ------------------------------ */
function PlacesTab() {
  const states = useApi('/geo/states');
  const [stateId, setStateId] = useState('');
  useEffect(() => { if (!stateId && states.data?.items?.length) setStateId(states.data.items[0]._id); }, [states.data, stateId]);
  const districts = useApi(stateId ? '/geo/districts' : null, { stateId });
  const hubs = useApi(stateId ? '/geo/hubs' : null, { stateId });
  const venues = useApi('/venues');
  const [st, setSt, resetSt] = useForm({ name: '', code: '' });
  const addState = useAction(() => api('POST', '/admin/geo/states', { body: { name: st.name, code: st.code || codeOf(st.name, 20) } }).then((s) => { states.reload(); setStateId(s._id); resetSt({ name: '', code: '' }); return s; }));
  const [dt, setDt, resetDt] = useForm({ name: '', code: '' });
  const addDistrict = useAction(() => api('POST', '/admin/geo/districts', { body: { stateId, name: dt.name, code: dt.code || codeOf(dt.name, 20) } }).then((d) => { districts.reload(); resetDt({ name: '', code: '' }); return d; }));
  const [hb, setHb, resetHb] = useForm({ name: '', code: '' });
  const [hubDistricts, setHubDistricts] = useState([]);
  const addHub = useAction(() => api('POST', '/admin/geo/hubs', { body: { stateId, name: hb.name, code: hb.code || codeOf(hb.name, 20), districtIds: hubDistricts } }).then((h) => { hubs.reload(); resetHb({ name: '', code: '' }); setHubDistricts([]); return h; }));
  const [vn, setVn, resetVn] = useForm({ name: '', city: '', districtId: '', address: '', capacity: '', floodlights: false });
  const addVenue = useAction(() => api('POST', '/admin/venues', { body: clean({ name: vn.name, city: vn.city, districtId: vn.districtId, address: vn.address, capacity: vn.capacity ? Number(vn.capacity) : undefined, floodlights: vn.floodlights }) }).then((v) => { venues.reload(); resetVn({ name: '', city: '', districtId: '', address: '', capacity: '', floodlights: false }); return v; }));
  const dItems = districts.data?.items || [];
  return (
    <div className="grid gap-6 lg:grid-cols-2">
      <Card title="States">
        <Field label="Working in"><select className="input" value={stateId} onChange={(e) => setStateId(e.target.value)}>{!(states.data?.items || []).length && <option value="">No states yet</option>}{(states.data?.items || []).map((s) => <option key={s._id} value={s._id}>{s.name} ({s.code})</option>)}</select></Field>
        <Form action={addState} submit="Add state" className="mt-4" done={(s) => `${s.name} added.`}>
          <div className="grid gap-3 sm:grid-cols-2"><Field label="State name"><input className="input" value={st.name} onChange={setSt('name')} required /></Field><Field label="Code"><input className="input" value={st.code} onChange={setSt('code')} placeholder={codeOf(st.name, 20) || 'TS'} pattern="[A-Z0-9-]{2,20}" /></Field></div>
        </Form>
      </Card>
      <Card title="Districts in this state">
        <Loader q={districts} empty="No districts yet.">{(d) => <div className="flex flex-wrap gap-2">{d.items.map((x) => <span key={x._id} className="chip bg-white/10 text-royal-50">{x.name}</span>)}</div>}</Loader>
        {stateId && (
          <Form action={addDistrict} submit="Add district" className="mt-4" done={(d) => `${d.name} added.`}>
            <div className="grid gap-3 sm:grid-cols-2"><Field label="District name"><input className="input" value={dt.name} onChange={setDt('name')} required /></Field><Field label="Code"><input className="input" value={dt.code} onChange={setDt('code')} placeholder={codeOf(dt.name, 20) || 'HYD'} pattern="[A-Z0-9-]{2,20}" /></Field></div>
          </Form>
        )}
      </Card>
      <Card title="Hubs in this state" >
        <p className="mb-3 text-sm text-royal-100">A hub groups nearby districts for trials and kit collection.</p>
        <Loader q={hubs} empty="No hubs yet.">{(d) => <DataTable rows={d.items} columns={[{ key: 'name', label: 'Hub' }, { key: 'd', label: 'Districts', render: (h) => (h.districtIds || []).map((id) => dItems.find((x) => x._id === id)?.name || id).join(', ') }]} />}</Loader>
        {stateId && (
          <Form action={addHub} submit="Add hub" className="mt-4" done={(h) => `${h.name} added.`}>
            <div className="grid gap-3 sm:grid-cols-2"><Field label="Hub name"><input className="input" value={hb.name} onChange={setHb('name')} required /></Field><Field label="Code"><input className="input" value={hb.code} onChange={setHb('code')} placeholder={codeOf(hb.name, 20) || 'CENTRAL'} pattern="[A-Z0-9-]{2,20}" /></Field></div>
            <div className="flex flex-wrap gap-3 text-sm">{dItems.map((d) => <label key={d._id} className="flex items-center gap-1"><input type="checkbox" checked={hubDistricts.includes(d._id)} onChange={(e) => setHubDistricts((x) => (e.target.checked ? [...x, d._id] : x.filter((y) => y !== d._id)))} /> {d.name}</label>)}</div>
          </Form>
        )}
      </Card>
      <Card title="Venues">
        <Loader q={venues} empty="No venues yet.">{(d) => <DataTable rows={d.items} columns={[{ key: 'name', label: 'Venue' }, { key: 'city', label: 'City' }, { key: 'capacity', label: 'Capacity' }, { key: 'fl', label: 'Floodlights', render: (v) => (v.floodlights ? 'Yes' : 'No') }]} />}</Loader>
        <Form action={addVenue} submit="Add venue" className="mt-4" done={(v) => `${v.name} added.`}>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Venue name"><input className="input" value={vn.name} onChange={setVn('name')} required /></Field>
            <Field label="City"><input className="input" value={vn.city} onChange={setVn('city')} required /></Field>
            <Field label="District (optional)"><select className="input" value={vn.districtId} onChange={setVn('districtId')}><option value="">None</option>{dItems.map((d) => <option key={d._id} value={d._id}>{d.name}</option>)}</select></Field>
            <Field label="Capacity"><input className="input" type="number" min="0" value={vn.capacity} onChange={setVn('capacity')} /></Field>
            <Field label="Address"><input className="input" value={vn.address} onChange={setVn('address')} /></Field>
            <label className="flex items-center gap-2 pt-6 text-sm"><input type="checkbox" checked={vn.floodlights} onChange={setVn('floodlights')} /> Floodlights</label>
          </div>
        </Form>
      </Card>
    </div>
  );
}

/* ------------------------------ Teams ------------------------------ */
function TeamsTab({ season }) {
  const sid = season?._id;
  const all = useApi('/franchises');
  const users = useApi('/admin/users', { limit: 100 });
  const [f, set, reset] = useForm({ name: '', code: '', region: '', primaryColour: '#4169e1', status: 'active', enter: true });
  const create = useAction(() => api('POST', '/admin/franchises', { body: clean({ name: f.name, code: f.code || codeOf(f.name), region: f.region, primaryColour: f.primaryColour, status: f.status, seasonIds: f.enter && sid ? [sid] : [] }) }).then((t) => { all.reload(); reset({ name: '', code: '', region: '', primaryColour: '#4169e1', status: 'active', enter: true }); return t; }));
  const toggle = useAction((t) => {
    const ids = t.seasonIds || [];
    const next = ids.includes(sid) ? ids.filter((x) => x !== sid) : [...ids, sid];
    return api('PATCH', `/admin/franchises/${t._id}`, { body: { seasonIds: next } }).then((r) => { all.reload(); return r; });
  });
  const [sf, setSf] = useForm({ franchiseId: '', userId: '', staffRole: 'team_manager' });
  const staff = useAction(() => api('POST', `/admin/franchises/${sf.franchiseId}/staff`, { body: { userId: sf.userId, staffRole: sf.staffRole } }));
  const teams = all.data?.items || [];
  const people = (users.data?.items || []).filter((u) => !(u.roles || []).every((r) => r === 'fan'));
  return (
    <div className="grid gap-6 lg:grid-cols-2">
      <Card title="Teams (franchises)" className="lg:col-span-2">
        <Loader q={all} empty="No teams yet.">{() => <DataTable rows={teams} columns={[
          { key: 'name', label: 'Team', render: (t) => <Link to={`/teams/${t._id}`}>{t.name}</Link> },
          { key: 'code', label: 'Code' }, { key: 'region', label: 'Region' },
          { key: 'status', label: 'Status', render: (t) => <Badge>{t.status}</Badge> },
          { key: 'in', label: season ? `In ${season.name}` : 'In season', render: (t) => (sid ? <button type="button" className="btn-ghost text-xs" disabled={toggle.busy} onClick={() => toggle.run(t)}>{(t.seasonIds || []).includes(sid) ? 'Entered · remove' : 'Enter in season'}</button> : '') },
        ]} />}</Loader>
        <ErrorBox error={toggle.error} />
      </Card>
      <Card title="Create a team">
        <p className="mb-3 text-sm text-royal-100">In ICL-T10 a team is a franchise. Players join a team through their district, not by signing up a team themselves.</p>
        <Form action={create} submit="Create team" done={(t) => `${t.name} created.`}>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Team name"><input className="input" value={f.name} onChange={set('name')} required placeholder="Hyderabad Hawks" /></Field>
            <Field label="Short code"><input className="input" value={f.code} onChange={set('code')} placeholder={codeOf(f.name) || 'HYD-H'} pattern="[A-Z0-9-]{2,12}" /></Field>
            <Field label="Region"><input className="input" value={f.region} onChange={set('region')} /></Field>
            <Field label="Team colour"><input className="input h-10" type="color" value={f.primaryColour} onChange={set('primaryColour')} /></Field>
            <Field label="Status"><select className="input" value={f.status} onChange={set('status')}><option value="active">Active</option><option value="onboarding">Onboarding</option></select></Field>
            {season && <label className="flex items-center gap-2 pt-6 text-sm"><input type="checkbox" checked={f.enter} onChange={set('enter')} /> Enter in {season.name}</label>}
          </div>
        </Form>
      </Card>
      <Card title="Add team staff">
        <p className="mb-3 text-sm text-royal-100">Give an existing account access to a team's portal. Create the account first under Staff and roles.</p>
        <Form action={staff} submit="Add to team" done="Added. They see the team portal the next time they sign in.">
          <Field label="Team"><select className="input" value={sf.franchiseId} onChange={setSf('franchiseId')} required><option value="">Choose a team</option>{teams.map((t) => <option key={t._id} value={t._id}>{t.name}</option>)}</select></Field>
          <Field label="Person"><select className="input" value={sf.userId} onChange={setSf('userId')} required><option value="">Choose a person</option>{people.map((u) => <option key={u._id} value={u._id}>{u.name} · {(u.roles || []).map(label).join(', ')}</option>)}</select></Field>
          <Field label="Role in the team"><select className="input" value={sf.staffRole} onChange={setSf('staffRole')}>{['franchise_owner', 'team_manager', 'coach', 'analyst', 'physio', 'media_manager', 'representative'].map((r) => <option key={r} value={r}>{label(r)}</option>)}</select></Field>
        </Form>
      </Card>
    </div>
  );
}

/* ------------------------------ Districts to teams ------------------------------ */
function DistrictsTab({ season }) {
  const sid = season?._id;
  const { user } = useAuth();
  const maps = useApi(sid ? '/admin/geo/mappings' : null, { seasonId: sid, limit: 100 });
  const states = useApi('/geo/states');
  const [stateId, setStateId] = useState('');
  useEffect(() => { if (!stateId && states.data?.items?.length) setStateId(states.data.items[0]._id); }, [states.data, stateId]);
  const districts = useApi(stateId ? '/geo/districts' : null, { stateId });
  const hubs = useApi(stateId ? '/geo/hubs' : null, { stateId });
  const teams = useApi(sid ? '/franchises' : null, { seasonId: sid });
  const [f, set] = useForm({ districtId: '', hubId: '', franchiseId: '', effectiveFrom: today(), reason: '' });
  const propose = useAction(() => api('POST', '/admin/geo/mappings', { body: { seasonId: sid, districtId: f.districtId, hubId: f.hubId, franchiseId: f.franchiseId, effectiveFrom: dayIso(f.effectiveFrom), reason: f.reason || 'Territory plan' } }).then((m) => { maps.reload(); return m; }));
  const decide = useAction((id, decision) => api('POST', `/admin/geo/mappings/${id}/decision`, { body: { decision } }).then((m) => { maps.reload(); return m; }));
  const name = (list, id) => (list.data?.items || []).find((x) => x._id === id)?.name || '…';
  if (!season) return <Empty>Create a season first.</Empty>;
  return (
    <div className="grid gap-6 lg:grid-cols-2">
      <Card title={`District links for ${season.name}`} className="lg:col-span-2">
        <p className="mb-3 text-sm text-royal-100">Each link decides which team a registering player joins. Another admin must approve a link before it applies; the admin who proposed it cannot approve it, unless they are a super admin.</p>
        <Loader q={maps} empty="No district links yet.">{(d) => <DataTable rows={d.items} columns={[
          { key: 'd', label: 'District', render: (m) => m.districtName || name(districts, m.districtId) },
          { key: 't', label: 'Team', render: (m) => m.franchiseName || name(teams, m.franchiseId) },
          { key: 'from', label: 'From', render: (m) => date(m.effectiveFrom) },
          { key: 'status', label: 'Status', render: (m) => <Badge>{m.status}</Badge> },
          { key: 'act', label: '', render: (m) => (m.status === 'pending_approval' ? <span className="flex gap-2"><button type="button" className="btn-ghost text-xs" disabled={decide.busy} onClick={() => decide.run(m._id, 'approve')}>Approve</button><button type="button" className="btn-ghost text-xs" disabled={decide.busy} onClick={() => decide.run(m._id, 'reject')}>Reject</button></span> : '') },
        ]} />}</Loader>
        <ErrorBox error={decide.error} />
        {decide.error && user && <p className="text-xs text-royal-200">Signed in as {user.name}. Switch to another admin or a super admin to approve your own proposal.</p>}
      </Card>
      <Card title="Link a district to a team">
        <Form action={propose} submit="Propose link" done="Proposed. Another admin approves it from the list above.">
          <Field label="State"><select className="input" value={stateId} onChange={(e) => setStateId(e.target.value)}>{(states.data?.items || []).map((s) => <option key={s._id} value={s._id}>{s.name}</option>)}</select></Field>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="District"><select className="input" value={f.districtId} onChange={set('districtId')} required><option value="">Choose</option>{(districts.data?.items || []).map((d) => <option key={d._id} value={d._id}>{d.name}</option>)}</select></Field>
            <Field label="Hub"><select className="input" value={f.hubId} onChange={set('hubId')} required><option value="">Choose</option>{(hubs.data?.items || []).map((h) => <option key={h._id} value={h._id}>{h.name}</option>)}</select></Field>
            <Field label="Team"><select className="input" value={f.franchiseId} onChange={set('franchiseId')} required><option value="">Choose</option>{(teams.data?.items || []).map((t) => <option key={t._id} value={t._id}>{t.name}</option>)}</select></Field>
            <Field label="Applies from"><input className="input" type="date" value={f.effectiveFrom} onChange={set('effectiveFrom')} required /></Field>
          </div>
          <Field label="Reason"><input className="input" value={f.reason} onChange={set('reason')} placeholder="Territory plan for the season" /></Field>
        </Form>
      </Card>
    </div>
  );
}

/* ------------------------------ Rules ------------------------------ */
function RulesTab({ season }) {
  const sid = season?._id;
  const { has } = useAuth();
  const active = useApi(sid ? `/seasons/${sid}/rules` : null);
  const versions = useApi(sid ? `/admin/seasons/${sid}/rule-versions` : null);
  const [f, set] = useForm({ oversPerInnings: 10, playersPerSide: 11, maxOversPerBowler: 2, powerplayOvers: 2, win: 2, tie: 1, noResult: 1, notes: '' });
  const draft = useAction(() => api('POST', `/admin/seasons/${sid}/rule-versions`, { body: clean({ rules: { oversPerInnings: Number(f.oversPerInnings), playersPerSide: Number(f.playersPerSide), maxOversPerBowler: Number(f.maxOversPerBowler), powerplayOvers: Number(f.powerplayOvers), points: { win: Number(f.win), tie: Number(f.tie), noResult: Number(f.noResult), loss: 0 } }, notes: f.notes }) }).then((r) => { versions.reload(); return r; }));
  const approve = useAction((id) => api('POST', `/admin/seasons/${sid}/rule-versions/${id}/approve`).then((r) => { versions.reload(); active.reload(); return r; }));
  if (!season) return <Empty>Create a season first.</Empty>;
  const r = active.data?.rules;
  return (
    <div className="grid gap-6 lg:grid-cols-2">
      <Card title="Rules in force">
        {active.data && !active.data.approved && <p className="mb-3 text-sm text-amber-200">No version is approved yet, so the default rules below apply. Draft a version, then a super admin approves it.</p>}
        <ErrorBox error={active.error} />
        {r ? (
          <dl className="grid grid-cols-2 gap-2 text-sm">
            {['oversPerInnings', 'playersPerSide', 'maxOversPerBowler', 'powerplayOvers'].map((k) => <div key={k}><dt className="text-royal-200">{label(k.replace(/([A-Z])/g, ' $1').toLowerCase())}</dt><dd className="font-semibold">{r[k] ?? '—'}</dd></div>)}
          </dl>
        ) : null}
        <h3 className="mt-5 mb-2 font-bold">Versions</h3>
        <Loader q={versions} empty="No versions yet.">{(d) => <DataTable rows={d.items} columns={[
          { key: 'version', label: 'Version' }, { key: 'status', label: 'Status', render: (v) => <Badge>{v.status}</Badge> },
          { key: 'notes', label: 'Notes' },
          { key: 'act', label: '', render: (v) => (v.status === 'draft' && has('super_admin') ? <button type="button" className="btn-ghost text-xs" disabled={approve.busy} onClick={() => approve.run(v._id)}>Approve</button> : '') },
        ]} />}</Loader>
        <ErrorBox error={approve.error} />
        {!has('super_admin') && <p className="mt-2 text-xs text-royal-200">Only a super admin (the Founder, Chairman and CEO role) can approve rules.</p>}
      </Card>
      <Card title="Draft new rules">
        <Form action={draft} submit="Save draft rules" done="Draft saved. A super admin approves it to put it in force.">
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Overs per innings"><input className="input" type="number" min="1" max="50" value={f.oversPerInnings} onChange={set('oversPerInnings')} /></Field>
            <Field label="Players per side"><input className="input" type="number" min="2" max="11" value={f.playersPerSide} onChange={set('playersPerSide')} /></Field>
            <Field label="Most overs per bowler"><input className="input" type="number" min="1" max="10" value={f.maxOversPerBowler} onChange={set('maxOversPerBowler')} /></Field>
            <Field label="Powerplay overs"><input className="input" type="number" min="0" max="10" value={f.powerplayOvers} onChange={set('powerplayOvers')} /></Field>
            <Field label="Points: win, tie, no result"><div className="flex gap-2"><input className="input" type="number" min="0" value={f.win} onChange={set('win')} /><input className="input" type="number" min="0" value={f.tie} onChange={set('tie')} /><input className="input" type="number" min="0" value={f.noResult} onChange={set('noResult')} /></div></Field>
          </div>
          <Field label="Notes"><input className="input" value={f.notes} onChange={set('notes')} placeholder="Standard T10 playing conditions" /></Field>
        </Form>
      </Card>
    </div>
  );
}

/* ------------------------------ Fixtures ------------------------------ */
function FixturesTab({ season }) {
  const sid = season?._id;
  const fixtures = useApi(sid ? '/fixtures' : null, { seasonId: sid, limit: 100 });
  const teams = useApi(sid ? '/franchises' : null, { seasonId: sid });
  const venues = useApi('/venues');
  const officials = useApi('/admin/officials');
  const tName = (id) => (teams.data?.items || []).find((t) => t._id === id)?.name || '…';
  const vName = (id) => (venues.data?.items || []).find((v) => v._id === id)?.name || '…';

  const [g, setG, setGF] = useForm({ startDate: today(), slots: '16:00, 19:30', legs: 1, restDays: 0 });
  const [gv, setGv] = useState([]);
  const genBody = (dryRun) => ({ startDate: g.startDate, venueIds: gv, slotTimes: g.slots.split(',').map((s) => s.trim()).filter(Boolean), legs: Number(g.legs), restDays: Number(g.restDays), dryRun, ...(dryRun ? {} : { replaceDrafts: true }) });
  const preview = useAction(() => api('POST', `/admin/seasons/${sid}/fixtures/generate`, { body: genBody(true) }));
  const publish = useAction(async () => {
    const saved = await api('POST', `/admin/seasons/${sid}/fixtures/generate`, { body: genBody(false) });
    let n = 0;
    for (const fx of saved.fixtures || []) {
      await api('PATCH', `/admin/fixtures/${fx._id}`, { body: { status: 'scheduled', reason: 'Published from league setup' } });
      n += 1;
    }
    fixtures.reload(); preview.setResult(null);
    return { n };
  });

  const [one, setOne] = useForm({ teamAId: '', teamBId: '', venueId: '', startTime: '', stage: 'league', override: false, overrideReason: '' });
  const addOne = useAction(() => api('POST', '/admin/fixtures', { body: clean({ seasonId: sid, teamAId: one.teamAId, teamBId: one.teamBId, venueId: one.venueId, startTime: istIso(one.startTime), stage: one.stage, ...(one.override ? { overrideConflicts: true, overrideReason: one.overrideReason } : {}) }) }).then((x) => { fixtures.reload(); return x; }));

  const [pick, setPick] = useState('');
  const [of, setOf] = useForm({ userId: '', role: 'on_field_umpire' });
  const assign = useAction(() => api('POST', `/admin/fixtures/${pick}/officials`, { body: { userId: of.userId, role: of.role } }).then((x) => { fixtures.reload(); return x; }));
  const [st, setSt] = useForm({ status: 'postponed', startTime: '', reason: '', streamUrl: '' });
  const change = useAction(() => api('PATCH', `/admin/fixtures/${pick}`, { body: clean({ status: st.status === 'keep' ? undefined : st.status, startTime: istIso(st.startTime), reason: st.reason, ...(st.streamUrl ? { broadcast: { status: 'planned', streamUrl: st.streamUrl } } : {}) }) }).then((x) => { fixtures.reload(); return x; }));
  const finalise = useAction((id, decision) => api('POST', `/admin/fixtures/${id}/finalise`, { body: { decision, ...(decision === 'send_back' ? { reason: 'Please check the scorecard' } : {}) } }).then((x) => { fixtures.reload(); return x; }));
  const chosen = (fixtures.data?.items || []).find((x) => x._id === pick);
  const detail = useApi(pick ? `/fixtures/${pick}` : null);
  const reloadDetail = detail.reload;
  useEffect(() => { if (assign.result) reloadDetail(); }, [assign.result, reloadDetail]);
  useEffect(() => { setGF((x) => ({ ...x, legs: season?.format?.legs || 1 })); }, [season, setGF]);

  if (!season) return <Empty>Create a season first.</Empty>;
  return (
    <div className="grid gap-6 lg:grid-cols-2">
      <Card title={`Fixtures in ${season.name}`} className="lg:col-span-2">
        <Loader q={fixtures} empty="No published fixtures yet.">{(d) => <DataTable rows={d.items} columns={[
          { key: 'no', label: '#', render: (x) => x.matchNo },
          { key: 'm', label: 'Match', render: (x) => <Link to={`/fixtures/${x._id}`}>{x.teamA?.name || tName(x.teamAId)} vs {x.teamB?.name || tName(x.teamBId)}</Link> },
          { key: 'when', label: 'When', render: (x) => dateTime(x.startTime) },
          { key: 'v', label: 'Venue', render: (x) => x.venue?.name || vName(x.venueId) },
          { key: 's', label: 'Status', render: (x) => <Badge>{x.status}</Badge> },
          { key: 'act', label: '', render: (x) => (
            <span className="flex flex-wrap gap-1">
              <button type="button" className="btn-ghost text-xs" onClick={() => setPick(x._id)}>{pick === x._id ? 'Selected' : 'Manage'}</button>
              {['result_pending_approval', 'abandoned'].includes(x.status) && <button type="button" className="btn-ghost text-xs" disabled={finalise.busy} onClick={() => finalise.run(x._id, 'approve')}>Finalise result</button>}
            </span>
          ) },
        ]} />}</Loader>
        <ErrorBox error={finalise.error} />
      </Card>

      <Card title="Generate the league schedule">
        <p className="mb-3 text-sm text-royal-100">Every team entered in the season plays every other team. Each team plays at most once a day; venues rotate. Times are India time.</p>
        <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); preview.run(); }}>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="First match day"><input className="input" type="date" value={g.startDate} onChange={setG('startDate')} required /></Field>
            <Field label="Match times" hint="24-hour, separated by commas"><input className="input" value={g.slots} onChange={setG('slots')} /></Field>
            <Field label="Each pair plays"><select className="input" value={g.legs} onChange={setG('legs')}><option value="1">Once</option><option value="2">Twice</option></select></Field>
            <Field label="Rest days between rounds"><input className="input" type="number" min="0" max="7" value={g.restDays} onChange={setG('restDays')} /></Field>
          </div>
          <div><span className="label">Venues</span><div className="flex flex-wrap gap-3 text-sm">{(venues.data?.items || []).map((v) => <label key={v._id} className="flex items-center gap-1"><input type="checkbox" checked={gv.includes(v._id)} onChange={(e) => setGv((x) => (e.target.checked ? [...x, v._id] : x.filter((y) => y !== v._id)))} /> {v.name}</label>)}{!(venues.data?.items || []).length && <span className="text-royal-200">Add a venue first.</span>}</div></div>
          <ErrorBox error={preview.error} />
          <button type="submit" className="btn-blue" disabled={preview.busy || !gv.length}>{preview.busy ? 'Working…' : 'Preview schedule'}</button>
        </form>
        {preview.result && (
          <div className="mt-4">
            <p className="mb-2 text-sm">{preview.result.matches} matches over {preview.result.rounds} rounds, {date(preview.result.firstDate)} to {date(preview.result.lastDate)}.</p>
            <div className="max-h-72 overflow-y-auto"><DataTable rows={preview.result.fixtures.map((x, i) => ({ ...x, _id: i }))} columns={[
              { key: 'round', label: 'Round' }, { key: 'm', label: 'Match', render: (x) => `${tName(x.teamAId)} vs ${tName(x.teamBId)}` },
              { key: 'w', label: 'When', render: (x) => `${date(x.localDate)} ${x.localTime}` }, { key: 'v', label: 'Venue', render: (x) => vName(x.venueId) },
            ]} /></div>
            <ErrorBox error={publish.error} />
            <button type="button" className="btn-primary mt-3" disabled={publish.busy} onClick={() => publish.run()}>{publish.busy ? 'Publishing…' : `Publish all ${preview.result.matches} matches`}</button>
          </div>
        )}
        {publish.result && <Success>{publish.result.n} matches published. They now show on the Fixtures page.</Success>}
      </Card>

      <Card title="Add a single match">
        <Form action={addOne} submit="Add match" done={(x) => `Match ${x.matchNo || ''} added.`}>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Team A"><select className="input" value={one.teamAId} onChange={setOne('teamAId')} required><option value="">Choose</option>{(teams.data?.items || []).map((t) => <option key={t._id} value={t._id}>{t.name}</option>)}</select></Field>
            <Field label="Team B"><select className="input" value={one.teamBId} onChange={setOne('teamBId')} required><option value="">Choose</option>{(teams.data?.items || []).filter((t) => t._id !== one.teamAId).map((t) => <option key={t._id} value={t._id}>{t.name}</option>)}</select></Field>
            <Field label="Venue"><select className="input" value={one.venueId} onChange={setOne('venueId')} required><option value="">Choose</option>{(venues.data?.items || []).map((v) => <option key={v._id} value={v._id}>{v.name}</option>)}</select></Field>
            <Field label="Starts (India time)"><input className="input" type="datetime-local" value={one.startTime} onChange={setOne('startTime')} required /></Field>
            <Field label="Stage"><select className="input" value={one.stage} onChange={setOne('stage')}>{['league', 'qualifier', 'eliminator', 'semi_final', 'final', 'consolation'].map((s) => <option key={s} value={s}>{label(s)}</option>)}</select></Field>
          </div>
          <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={one.override} onChange={setOne('override')} /> Allow a venue or team-rest clash</label>
          {one.override && <Field label="Reason for the clash"><input className="input" value={one.overrideReason} onChange={setOne('overrideReason')} required /></Field>}
        </Form>
      </Card>

      <Card title={chosen ? `Manage match ${chosen.matchNo}: ${tName(chosen.teamAId)} vs ${tName(chosen.teamBId)}` : 'Manage a match'} className="lg:col-span-2">
        {!chosen ? <p className="text-royal-200">Choose Manage on a match above to assign officials, move it or add a stream link.</p> : (
          <div className="grid gap-6 lg:grid-cols-2">
            <div>
              <h3 className="mb-2 font-bold">Umpires and scorers</h3>
              {(detail.data?.officials || []).length ? <ul className="mb-3 space-y-1 text-sm">{detail.data.officials.map((o) => <li key={`${o.name}-${o.role}`}>{o.name || 'Official'} · {label(o.role)}</li>)}</ul> : <p className="mb-3 text-sm text-royal-200">{detail.loading ? 'Loading…' : 'None assigned yet.'}</p>}
              <Form action={assign} submit="Assign" done="Assigned. They see it under their assignments.">
                <div className="grid gap-3 sm:grid-cols-2">
                  <Field label="Official"><select className="input" value={of.userId} onChange={setOf('userId')} required><option value="">Choose</option>{(officials.data?.items || []).map((o) => <option key={o._id} value={o._id}>{o.name} · {o.roles.map(label).join(', ')}</option>)}</select></Field>
                  <Field label="Duty"><select className="input" value={of.role} onChange={setOf('role')}>{['on_field_umpire', 'third_umpire', 'referee', 'scorer'].map((r) => <option key={r} value={r}>{label(r)}</option>)}</select></Field>
                </div>
                {!(officials.data?.items || []).length && <p className="text-xs text-royal-200">No umpires or scorers yet. Create them under Staff and roles.</p>}
              </Form>
            </div>
            <div>
              <h3 className="mb-2 font-bold">Move, postpone or stream</h3>
              <Form action={change} submit="Save change" done="Match updated.">
                <div className="grid gap-3 sm:grid-cols-2">
                  <Field label="Status"><select className="input" value={st.status} onChange={setSt('status')}><option value="keep">Keep as it is</option>{['scheduled', 'confirmed', 'postponed', 'cancelled', 'abandoned'].map((s) => <option key={s} value={s}>{label(s)}</option>)}</select></Field>
                  <Field label="New start (India time)"><input className="input" type="datetime-local" value={st.startTime} onChange={setSt('startTime')} /></Field>
                </div>
                <Field label="Stream link (optional)"><input className="input" type="url" value={st.streamUrl} onChange={setSt('streamUrl')} placeholder="https://" /></Field>
                <Field label="Reason"><input className="input" value={st.reason} onChange={setSt('reason')} required placeholder="Rain forecast" /></Field>
              </Form>
            </div>
          </div>
        )}
      </Card>
    </div>
  );
}

/* ------------------------------ Staff ------------------------------ */
function StaffTab() {
  const [params] = useSearchParams();
  const { has } = useAuth();
  const users = useApi('/admin/users', { limit: 100 });
  const [positionId, setPositionId] = useState(params.get('position') || '');
  const position = ALL_POSITIONS.find((p) => p.id === positionId);
  const [f, set, setF] = useForm({ name: '', email: '', mobile: '', password: '' });
  const [roles, setRoles] = useState(position?.roles || ['admin']);
  useEffect(() => { if (position) setRoles(position.roles); }, [position]);
  const needsMobile = roles.some((r) => ['admin', 'super_admin', 'finance'].includes(r));
  const create = useAction(() => api('POST', '/admin/users', { body: clean({ name: f.name, email: f.email, mobile: f.mobile || undefined, password: f.password, roles }) }).then((u) => { users.reload(); setF({ name: '', email: '', mobile: '', password: '' }); return u; }));
  const staff = (users.data?.items || []).filter((u) => (u.roles || []).some((r) => STAFF_ROLES.includes(r)));
  return (
    <div className="grid gap-6 lg:grid-cols-2">
      <Card title="Give someone a role">
        <p className="mb-3 text-sm text-royal-100">Pick their position in the ICL-T10 organisation. The login role it needs is filled in for you. Staff sign in on the Staff tab of the sign-in page with their email, password and a code sent to their phone.</p>
        <Form action={create} submit="Create staff account" done={(u) => `${u.name} can now sign in as ${(u.roles || []).map(label).join(', ')}${position ? ` for ${position.title}` : ''}.`}>
          <Field label="Position"><select className="input" value={positionId} onChange={(e) => setPositionId(e.target.value)}><option value="">Choose a position</option>{ALL_POSITIONS.map((p) => <option key={p.id} value={p.id}>{p.title === p.name ? p.name : `${p.title} (${p.name})`}</option>)}</select></Field>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Full name"><input className="input" value={f.name} onChange={set('name')} required /></Field>
            <Field label="Work email"><input className="input" type="email" value={f.email} onChange={set('email')} required /></Field>
            <Field label="Mobile" hint={needsMobile ? 'Needed for the sign-in code' : 'Optional'}><input className="input" value={f.mobile} onChange={set('mobile')} required={needsMobile} pattern="\+91[6-9][0-9]{9}" placeholder="+919876543210" /></Field>
            <Field label="First password" hint="At least 10 characters. Share it with them privately."><input className="input" type="password" value={f.password} onChange={set('password')} minLength={10} autoComplete="new-password" /></Field>
          </div>
          <div><span className="label">Login roles</span><div className="flex flex-wrap gap-3 text-sm">{STAFF_ROLES.filter((r) => r !== 'super_admin' || has('super_admin')).map((r) => <label key={r} className="flex items-center gap-1"><input type="checkbox" checked={roles.includes(r)} onChange={(e) => setRoles((x) => (e.target.checked ? [...x, r] : x.filter((y) => y !== r)))} /> {label(r)}</label>)}</div></div>
        </Form>
        <p className="mt-3 text-xs text-royal-200">The server stores login roles, not department titles, so several departments share a role. The <Link to="/organisation">organisation page</Link> shows which role each department uses.</p>
      </Card>
      <Card title="Staff accounts">
        <Loader q={users} empty="No staff yet.">{() => <DataTable rows={staff} empty="No staff accounts yet." columns={[
          { key: 'name', label: 'Name' }, { key: 'roles', label: 'Roles', render: (u) => (u.roles || []).map(label).join(', ') },
          { key: 'status', label: 'Status', render: (u) => <Badge>{u.status}</Badge> },
        ]} />}</Loader>
      </Card>
    </div>
  );
}

/* ------------------------------ Page ------------------------------ */
export default function LeagueSetup() {
  const { has, user } = useAuth();
  const [params, setParams] = useSearchParams();
  const tab = TABS.some((t) => t.value === params.get('tab')) ? params.get('tab') : 'overview';
  const go = useCallback((t) => setParams((p) => { const n = new URLSearchParams(p); n.set('tab', t); n.delete('position'); return n; }), [setParams]);
  const seasons = useSeasons();
  const [seasonId, setSeasonId] = useState(() => localStorage.getItem('ict10.setup.season') || '');
  const pickSeason = useCallback((id) => { setSeasonId(id); localStorage.setItem('ict10.setup.season', id); }, []);
  const season = seasons.items.find((s) => s._id === seasonId) || seasons.items[0];
  if (!user || !has('admin')) return <Page title="League setup"><SignInPrompt what="league setup" roles={['admin', 'super_admin']} /></Page>;
  return (
    <Page title="League setup" intro="Set up a season from start to finish: places and venues, teams, which district plays for which team, playing rules, the schedule, officials and staff."
      actions={(
        <label className="flex items-center gap-2 text-sm"><span className="font-semibold text-royal-100">Season</span>
          <select className="input w-auto min-w-48" value={season?._id || ''} onChange={(e) => pickSeason(e.target.value)} aria-label="Season">
            {!seasons.items.length && <option value="">{seasons.loading ? 'Loading…' : 'No seasons yet'}</option>}
            {seasons.items.map((s) => <option key={s._id} value={s._id}>{s.name}{s.status === 'draft' ? ' (draft)' : ''}</option>)}
          </select>
        </label>
      )}>
      <Tabs tabs={TABS} value={tab} onChange={go} />
      <ErrorBox error={seasons.error} onRetry={seasons.reload} />
      {tab === 'overview' && <Overview season={season} go={go} />}
      {tab === 'season' && <SeasonTab seasons={seasons} season={season} setSeasonId={pickSeason} />}
      {tab === 'places' && <PlacesTab />}
      {tab === 'teams' && <TeamsTab season={season} />}
      {tab === 'districts' && <DistrictsTab season={season} />}
      {tab === 'rules' && <RulesTab season={season} />}
      {tab === 'fixtures' && <FixturesTab season={season} />}
      {tab === 'staff' && <StaffTab />}
    </Page>
  );
}
