import { useMemo, useRef, useState } from 'react';
import { useSpec } from '../lib/spec-context.jsx';
import { getBase, setBase, saveFile } from '../lib/api.js';
import { DEFAULT_BASE } from '../config.js';
import { runScenario } from '../suite/scenario.js';
import { summarise } from '../suite/runner.js';
import { Page, Card, Stat, Badge, Field } from '../components/ui.jsx';
import { MethodTag } from '../components/OperationCard.jsx';

const LAST = 'ict10.site.selftest';
const readLast = () => { try { return JSON.parse(localStorage.getItem(LAST)) || null; } catch { return null; } };

export default function SelfTest() {
  const { ops } = useSpec() || { ops: [] };
  const [base, setBaseInput] = useState(getBase());
  const [running, setRunning] = useState(false);
  const [steps, setSteps] = useState(() => readLast()?.steps || []);
  const [meta, setMeta] = useState(() => readLast()?.meta || null);
  const [notes, setNotes] = useState([]);
  const [sectionName, setSectionName] = useState('');
  const [filter, setFilter] = useState('all');
  const buf = useRef([]);

  const summary = useMemo(() => summarise(steps, ops), [steps, ops]);
  const covered = summary.rows.filter((r) => r.state !== 'untested').length;

  const run = async () => {
    setBase(base);
    setRunning(true); setSteps([]); setNotes([]); buf.current = [];
    const started = Date.now();
    const r = await runScenario({
      base: base.replace(/\/+$/, ''),
      onEvent: (e) => {
        if (e.kind === 'step') { buf.current.push(e.step); setSteps([...buf.current]); }
        if (e.kind === 'section') setSectionName(e.name);
        if (e.kind === 'note') setNotes((n) => [...n.slice(-4), e.text]);
      },
    });
    const m = { base, at: new Date().toISOString(), seconds: Math.round((Date.now() - started) / 1000), run: r.ctx.run, paid: r.ctx.paid };
    setMeta(m); setRunning(false); setSectionName('');
    try { localStorage.setItem(LAST, JSON.stringify({ steps: r.steps, meta: m })); } catch { /* storage full */ }
  };

  const rows = summary.rows.filter((r) => filter === 'all' || r.state === filter);
  const byTag = rows.reduce((acc, r) => { (acc[r.tag] = acc[r.tag] || []).push(r); return acc; }, {});
  return (
    <Page title="API self-test" intro="Runs the whole league from the browser against the server: staff sign-in, a season, teams, registrations, payments, a ball-by-ball match, brands and campaigns, media, cases, support, finance and admin. Every API is checked against the answer it should give, including refusals that protect data.">
      <Card className="mb-6">
        <div className="flex flex-wrap items-end gap-3">
          <div className="min-w-72 flex-1"><Field label="Server" hint={`Default: ${DEFAULT_BASE}`}><input className="input font-mono" value={base} onChange={(e) => setBaseInput(e.target.value)} disabled={running} /></Field></div>
          <button type="button" className="btn-primary px-6 py-3" disabled={running || !ops.length} onClick={run}>{running ? 'Running…' : 'Run the self-test'}</button>
          {steps.length > 0 && !running && <button type="button" className="btn-ghost" onClick={() => saveFile(JSON.stringify({ meta, totals: summary.totals, apis: summary.rows, steps }, null, 2), 'ict10-selftest.json', 'application/json')}>Download report</button>}
        </div>
        <p className="mt-3 text-xs text-royal-200">The run adds clearly labelled test records (names end in "Self-test" and a run code) to the server. It sends about 500 requests; the server allows 600 per 15 minutes from one address, so a second run soon after the first pauses until the server lets it continue.</p>
        {running && (
          <div className="mt-4">
            <div className="mb-1 flex justify-between text-sm"><span>{sectionName}</span><span>{covered} of {summary.totals.apis} APIs reached</span></div>
            <div className="h-3 rounded-full bg-royal-950"><div className="h-3 rounded-full bg-amber-400 transition-all" style={{ width: `${(covered / Math.max(1, summary.totals.apis)) * 100}%` }} /></div>
            {notes.length > 0 && <p className="mt-2 text-sm text-amber-200">{notes[notes.length - 1]}</p>}
          </div>
        )}
      </Card>

      {steps.length > 0 && (
        <>
          <div className="mb-6 grid grid-cols-2 gap-3 md:grid-cols-5">
            <Stat label="APIs" value={summary.totals.apis} />
            <Stat label="Passed" value={summary.totals.pass} sub="every check as expected" />
            <Stat label="Failed" value={summary.totals.fail} />
            <Stat label="Not reached" value={summary.totals.untested} />
            <Stat label="Checks" value={`${summary.totals.checksPassed}/${summary.totals.checks}`} sub={meta ? `${meta.seconds}s · run ${meta.run}` : ''} />
          </div>
          {meta && !meta.paid && !running && <p className="mb-4 rounded-lg bg-royal-950/40 p-3 text-sm text-royal-100">This server keeps its payment gateway secret private, so the browser cannot complete a payment. The run checks that a forged payment is refused and that the steps which need a paid order refuse cleanly; the full paid-order flow is covered by the automated test suite.</p>}
          <div className="mb-4 flex gap-2">{['all', 'fail', 'pass', 'untested'].map((f) => <button key={f} type="button" className={f === filter ? 'btn-primary' : 'btn-ghost'} onClick={() => setFilter(f)}>{f === 'all' ? 'All' : f === 'fail' ? 'Failed' : f === 'pass' ? 'Passed' : 'Not reached'}</button>)}</div>
          <div className="space-y-4">
            {Object.entries(byTag).map(([tag, list]) => (
              <Card key={tag} title={tag} actions={<span className="text-sm text-royal-200">{list.filter((r) => r.state === 'pass').length}/{list.length} passed</span>}>
                <ul className="divide-y divide-white/5">
                  {list.map((r) => (
                    <li key={r.key} className="py-2">
                      <details>
                        <summary className="flex cursor-pointer items-center gap-3">
                          <MethodTag method={r.key.split(' ')[0].toLowerCase()} />
                          <span className="min-w-0 flex-1 truncate font-mono text-xs">{r.key.split(' ')[1]}</span>
                          <span className="hidden text-xs text-royal-200 md:inline">{r.checks.length} check{r.checks.length === 1 ? '' : 's'}</span>
                          <Badge tone={r.state === 'pass' ? 'green' : r.state === 'fail' ? 'red' : 'gray'}>{r.state === 'pass' ? 'passed' : r.state === 'fail' ? 'failed' : 'not reached'}</Badge>
                        </summary>
                        <p className="mt-2 text-sm text-royal-100">{r.summary}</p>
                        <ul className="mt-2 space-y-1 text-xs">
                          {r.checks.map((c) => (
                            <li key={c.n} className={`rounded p-2 ${c.ok ? 'bg-emerald-500/10' : 'bg-red-500/15'}`}>
                              {c.label || 'Works as expected'} · as {c.who} · expected {c.expect}, got {c.status || 'no answer'} · {c.ms} ms
                              {!c.ok && c.error && <div className="text-red-100">{c.error} {c.details}</div>}
                            </li>
                          ))}
                        </ul>
                      </details>
                    </li>
                  ))}
                </ul>
              </Card>
            ))}
          </div>
          {summary.extra.length > 0 && <Card title="Other checks" className="mt-4"><ul className="text-sm">{summary.extra.map((s) => <li key={s.n}>{s.ok ? '✓' : '✗'} {s.key} {s.label} {s.error}</li>)}</ul></Card>}
        </>
      )}
    </Page>
  );
}
