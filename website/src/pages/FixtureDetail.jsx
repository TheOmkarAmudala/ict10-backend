import { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { useApi, useAction } from '../lib/hooks.js';
import { useAuth } from '../lib/auth.jsx';
import { api, apiUrl, saveFile } from '../lib/api.js';
import { Page, Card, Loader, Badge, Tabs, DataTable, ErrorBox, Success, Field, Empty } from '../components/ui.jsx';
import { dateTime, label } from '../lib/format.js';

function useLive(id, enabled) {
  const [board, setBoard] = useState(null);
  useEffect(() => {
    if (!enabled || typeof EventSource === 'undefined') return undefined;
    const es = new EventSource(apiUrl(`/fixtures/${id}/live`));
    es.addEventListener('scoreboard', (e) => { try { setBoard(JSON.parse(e.data)); } catch { /* ignore */ } });
    es.onerror = () => es.close();
    return () => es.close();
  }, [id, enabled]);
  return board;
}

function Innings({ inn }) {
  return (
    <div className="mb-6">
      <div className="mb-2 flex flex-wrap items-baseline justify-between gap-2">
        <h3 className="text-lg font-bold">{inn.battingTeam}</h3>
        <div className="text-2xl font-black text-amber-300">{inn.runs}/{inn.wickets} <span className="text-base font-semibold text-royal-100">({inn.overs} ov)</span></div>
      </div>
      <DataTable rows={inn.batting} empty="Yet to bat." columns={[
        { key: 'name', label: 'Batter', render: (b) => <Link to={`/players/${b.playerId}`}>{b.name}</Link> },
        { key: 'how', label: '', render: (b) => <span className="text-xs text-royal-200">{b.out ? label(b.howOut?.kind) : 'not out'}</span> },
        { key: 'runs', label: 'R' }, { key: 'balls', label: 'B' }, { key: 'fours', label: '4s' }, { key: 'sixes', label: '6s' }, { key: 'strikeRate', label: 'SR' },
      ]} />
      <div className="mt-2 text-sm text-royal-200">Extras {inn.extras?.total ?? 0} (wd {inn.extras?.wides ?? 0}, nb {inn.extras?.noBalls ?? 0}, b {inn.extras?.byes ?? 0}, lb {inn.extras?.legByes ?? 0}) · Run rate {inn.runRate ?? '-'}</div>
      <div className="mt-3"><DataTable rows={inn.bowling} empty="No bowling yet." columns={[
        { key: 'name', label: 'Bowler' }, { key: 'overs', label: 'O' }, { key: 'maidens', label: 'M' }, { key: 'runs', label: 'R' }, { key: 'wickets', label: 'W' }, { key: 'economy', label: 'Econ' },
      ]} /></div>
      {inn.fallOfWickets?.length > 0 && <p className="mt-2 text-xs text-royal-200">Fall of wickets: {inn.fallOfWickets.map((w) => `${w.wicket}-${w.runs} (${w.name}, ${w.overs})`).join(', ')}</p>}
    </div>
  );
}

function ScoringPanel({ f, sheets, onChange }) {
  const playersOf = (teamId) => (sheets.find((s) => s.franchiseId === teamId)?.playingXI || []);
  const inningsNo = f.currentInnings || 1;
  const inn = (f.innings || [])[inningsNo - 1];
  const batting = inn ? playersOf(inn.battingTeamId) : [];
  const bowling = inn ? playersOf(inn.bowlingTeamId) : [];
  const [toss, setToss] = useState({ winnerId: f.teamAId, decision: 'bat' });
  const [b, setB] = useState({ batterId: '', nonStrikerId: '', bowlerId: '', runsOffBat: 0, extras: '', extraRuns: 0, wicket: '', playerOutId: '', fielderId: '', commentary: '' });
  const [msg, setMsg] = useState('');
  const act = useAction(async (fn) => { const r = await fn(); setMsg('Saved.'); onChange(); return r; });
  const set = (k) => (e) => setB((x) => ({ ...x, [k]: e.target.value }));
  const recordBall = () => act.run(() => {
    const body = { innings: inningsNo, batterId: b.batterId, nonStrikerId: b.nonStrikerId, bowlerId: b.bowlerId, runsOffBat: Number(b.runsOffBat) };
    if (b.extras) body.extras = { type: b.extras, runs: Number(b.extraRuns) || 0 };
    if (b.wicket) body.wicket = { kind: b.wicket, playerOutId: b.playerOutId || b.batterId, ...(b.fielderId ? { fielderId: b.fielderId } : {}) };
    if (b.commentary) body.commentary = b.commentary;
    return api('POST', `/fixtures/${f._id}/balls`, { body });
  });
  const opt = (list) => [<option key="" value="">Choose</option>, ...list.map((p) => <option key={p.playerId} value={p.playerId}>{p.name}</option>)];
  return (
    <Card title="Match officials' console">
      <p className="mb-3 text-sm text-royal-200">For the assigned umpire and scorer. The server checks your assignment on every action.</p>
      <ErrorBox error={act.error} /><Success>{act.result && msg}</Success>
      {['scheduled', 'confirmed'].includes(f.status) && (
        <div className="mb-4 flex flex-wrap items-end gap-3">
          <Field label="Toss won by"><select className="input" value={toss.winnerId} onChange={(e) => setToss({ ...toss, winnerId: e.target.value })}><option value={f.teamAId}>{f.teamA?.name || 'Team A'}</option><option value={f.teamBId}>{f.teamB?.name || 'Team B'}</option></select></Field>
          <Field label="Chose to"><select className="input" value={toss.decision} onChange={(e) => setToss({ ...toss, decision: e.target.value })}><option value="bat">Bat</option><option value="bowl">Bowl</option></select></Field>
          <button type="button" className="btn-primary" disabled={act.busy} onClick={() => act.run(() => api('POST', `/fixtures/${f._id}/toss`, { body: toss }))}>Record toss and start</button>
        </div>
      )}
      {['live'].includes(f.status) && (
        <div className="grid gap-3 sm:grid-cols-3">
          <Field label="Striker"><select className="input" value={b.batterId} onChange={set('batterId')}>{opt(batting)}</select></Field>
          <Field label="Non-striker"><select className="input" value={b.nonStrikerId} onChange={set('nonStrikerId')}>{opt(batting)}</select></Field>
          <Field label="Bowler"><select className="input" value={b.bowlerId} onChange={set('bowlerId')}>{opt(bowling)}</select></Field>
          <Field label="Runs off the bat"><input className="input" type="number" min="0" max="7" value={b.runsOffBat} onChange={set('runsOffBat')} /></Field>
          <Field label="Extra"><select className="input" value={b.extras} onChange={set('extras')}><option value="">None</option><option value="wide">Wide</option><option value="no_ball">No ball</option><option value="bye">Bye</option><option value="leg_bye">Leg bye</option></select></Field>
          <Field label="Extra runs"><input className="input" type="number" min="0" value={b.extraRuns} onChange={set('extraRuns')} /></Field>
          <Field label="Wicket"><select className="input" value={b.wicket} onChange={set('wicket')}><option value="">None</option>{['bowled', 'caught', 'lbw', 'run_out', 'stumped', 'hit_wicket'].map((k) => <option key={k} value={k}>{label(k)}</option>)}</select></Field>
          <Field label="Player out"><select className="input" value={b.playerOutId} onChange={set('playerOutId')}>{opt(batting)}</select></Field>
          <Field label="Fielder"><select className="input" value={b.fielderId} onChange={set('fielderId')}>{opt(bowling)}</select></Field>
          <div className="sm:col-span-3"><Field label="Commentary"><input className="input" value={b.commentary} onChange={set('commentary')} placeholder="Optional" /></Field></div>
          <div className="flex flex-wrap gap-2 sm:col-span-3">
            <button type="button" className="btn-primary" disabled={act.busy} onClick={recordBall}>Record ball</button>
            <button type="button" className="btn-ghost" disabled={act.busy} onClick={() => act.run(() => api('POST', `/fixtures/${f._id}/balls/undo`, { body: { reason: 'Scorer correction' } }))}>Undo last ball</button>
          </div>
        </div>
      )}
      {['completed', 'live', 'innings_break'].includes(f.status) && (
        <div className="mt-4 flex flex-wrap gap-2">
          <button type="button" className="btn-blue" disabled={act.busy} onClick={() => act.run(() => api('POST', `/fixtures/${f._id}/result`, { body: {} }))}>Submit result for approval</button>
        </div>
      )}
      {f.status === 'result_pending_approval' && (
        <div className="mt-4 flex flex-wrap gap-2">
          <button type="button" className="btn-primary" disabled={act.busy} onClick={() => act.run(() => api('POST', `/admin/fixtures/${f._id}/finalise`, { body: { decision: 'approve' } }))}>Approve and finalise (admin)</button>
          <button type="button" className="btn-ghost" disabled={act.busy} onClick={() => act.run(() => api('POST', `/admin/fixtures/${f._id}/finalise`, { body: { decision: 'send_back', reason: 'Please check' } }))}>Send back</button>
        </div>
      )}
    </Card>
  );
}

export default function FixtureDetail() {
  const { id } = useParams();
  const { has } = useAuth();
  const [tab, setTab] = useState('scorecard');
  const fx = useApi(`/fixtures/${id}`);
  const sc = useApi(`/fixtures/${id}/scorecard`);
  const balls = useApi(tab === 'balls' ? `/fixtures/${id}/balls` : null);
  const sheets = useApi(`/fixtures/${id}/team-sheets`);
  const report = useApi(`/fixtures/${id}/report`);
  const f = fx.data;
  const live = useLive(id, !!f && ['live', 'innings_break'].includes(f.status));
  const [dlErr, setDlErr] = useState(null);
  const reload = () => { fx.reload(); sc.reload(); sheets.reload(); };
  useEffect(() => { if (live) sc.reload(); }, [live]); // eslint-disable-line react-hooks/exhaustive-deps
  const dl = async (path, name) => { setDlErr(null); try { saveFile(await api('GET', path), name, path.endsWith('pdf') ? 'application/pdf' : 'text/csv'); } catch (e) { setDlErr(e); } };
  const teams = sc.data?.teams || {};
  return (
    <Page>
      <Loader q={fx}>
        {() => (
          <>
            <div className="card mb-6 overflow-hidden">
              <div className="bg-gradient-to-r from-royal-500 to-royal-700 p-6">
                <div className="flex flex-wrap items-center justify-between gap-2 text-sm text-royal-50">
                  <span>Match {f.matchNo} · {label(f.stage || 'league')} · {dateTime(f.startTime)}</span>
                  <Badge>{live?.status || f.status}</Badge>
                </div>
                <h1 className="mt-3 text-2xl font-black sm:text-4xl">{teams[f.teamAId] || 'Team A'} <span className="text-royal-200">vs</span> {teams[f.teamBId] || 'Team B'}</h1>
                {f.venue?.name && <p className="mt-1 text-royal-100">{f.venue.name}{f.venue.city ? `, ${f.venue.city}` : ''}</p>}
                {(f.result || f.provisionalResult) && <p className="mt-3 text-lg font-bold text-amber-300">{teams[(f.result || f.provisionalResult).winnerId] || ''} {(f.result || f.provisionalResult).summary}</p>}
                {f.toss && <p className="text-sm text-royal-100">Toss: {teams[f.toss.winnerId]} chose to {f.toss.decision}</p>}
                {f.broadcast?.streamUrl && <a href={f.broadcast.streamUrl} target="_blank" rel="noreferrer" className="btn-primary mt-4">Watch the stream</a>}
              </div>
              <div className="flex flex-wrap gap-2 p-4">
                <button type="button" className="btn-ghost" onClick={() => dl(`/fixtures/${id}/scorecard/export`, `scorecard-${f.matchNo}.csv`)}>Scorecard CSV</button>
                <button type="button" className="btn-ghost" onClick={() => dl(`/fixtures/${id}/scorecard/pdf`, `scorecard-${f.matchNo}.pdf`)}>Scorecard PDF</button>
                {f.officials?.length > 0 && <span className="ml-auto self-center text-sm text-royal-200">Officials: {f.officials.map((o) => `${o.name} (${label(o.role)})`).join(', ')}</span>}
              </div>
              <div className="px-4"><ErrorBox error={dlErr} /></div>
            </div>

            {has('umpire', 'scorer', 'admin') && <div className="mb-6"><ScoringPanel f={{ ...f, teamA: { name: teams[f.teamAId] }, teamB: { name: teams[f.teamBId] } }} sheets={sheets.data?.items || []} onChange={reload} /></div>}

            <Tabs value={tab} onChange={setTab} tabs={[{ value: 'scorecard', label: 'Scorecard' }, { value: 'balls', label: 'Ball by ball' }, { value: 'sheets', label: 'Team sheets' }, { value: 'report', label: 'Match report' }]} />
            {tab === 'scorecard' && <Card><Loader q={sc}>{(d) => (d.innings?.length ? d.innings.map((inn) => <Innings key={inn.number} inn={inn} />) : <Empty>The match has not started.</Empty>)}</Loader></Card>}
            {tab === 'balls' && (
              <Card><Loader q={balls} empty="No deliveries yet.">{(d) => (
                <ol className="space-y-2">{[...d.items].reverse().map((b) => (
                  <li key={b._id} className="flex gap-3 rounded-lg bg-royal-950/40 p-3 text-sm">
                    <span className="w-12 shrink-0 font-bold text-amber-300">{b.over}</span>
                    <span className="w-10 shrink-0 font-black">{b.wicket ? 'W' : b.extras ? `${b.runsOffBat + (b.extras.runs || 0) + 1}${b.extras.type === 'wide' ? 'wd' : 'nb'}` : b.runsOffBat}</span>
                    <span className="text-royal-100">{b.commentary || `Innings ${b.innings}`}</span>
                  </li>))}</ol>
              )}</Loader></Card>
            )}
            {tab === 'sheets' && (
              <Loader q={sheets} empty="Team sheets are submitted before the toss.">{(d) => (
                <div className="grid gap-4 md:grid-cols-2">{d.items.map((s) => (
                  <Card key={s._id} title={teams[s.franchiseId] || 'Team'} actions={<Badge>{s.status}</Badge>}>
                    <ol className="list-decimal space-y-1 pl-5 text-sm">{s.playingXI.map((p) => <li key={p.playerId}>{p.name}{p.playerId === s.captainId ? ' (c)' : ''}{p.playerId === s.wicketKeeperId ? ' (wk)' : ''}</li>)}</ol>
                  </Card>))}</div>
              )}</Loader>
            )}
            {tab === 'report' && (
              <Card>{report.data ? (<article><h2 className="text-2xl font-bold">{report.data.headline}</h2><p className="mt-3 whitespace-pre-line text-royal-50">{report.data.body}</p>{report.data.highlights?.length > 0 && <ul className="mt-3 list-disc pl-5 text-royal-100">{report.data.highlights.map((h) => <li key={h}>{h}</li>)}</ul>}</article>) : <Empty>The match report is published after the match.</Empty>}</Card>
            )}
          </>
        )}
      </Loader>
    </Page>
  );
}
