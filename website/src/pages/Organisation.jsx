import { Link } from 'react-router-dom';
import { useAuth } from '../lib/auth.jsx';
import { Page } from '../components/ui.jsx';
import { label } from '../lib/format.js';
import { LEADERSHIP, CORE_TEAMS, DEPARTMENTS, CONTROL_ROOM, OUTCOMES, OBJECTIVE } from '../data/organisation.js';

const TONE = {
  red: 'border-t-red-500', blue: 'border-t-royal-300', green: 'border-t-emerald-500', purple: 'border-t-violet-500', amber: 'border-t-amber-400',
};
const FILL = {
  green: 'bg-emerald-600/80', blue: 'bg-royal-500/80', amber: 'bg-amber-500/80 text-royal-950', purple: 'bg-violet-600/80',
};

function Tools({ unit, admin }) {
  return (
    <div className="mt-3 space-y-2 border-t border-white/10 pt-3 text-xs">
      <div><span className="font-semibold text-royal-200">Signs in as: </span>{unit.roles.map(label).join(', ')}</div>
      <div className="flex flex-wrap gap-1.5">
        {unit.tools.map((t) => <Link key={t.label} to={t.to} className="chip bg-white/10 text-royal-50 no-underline hover:bg-white/20">{t.label}</Link>)}
      </div>
      {unit.gap && <div className="text-amber-200">{unit.gap}</div>}
      {admin && <Link to={`/league-setup?tab=staff&position=${unit.id}`} className="inline-block font-semibold text-amber-300">Give someone this role</Link>}
    </div>
  );
}

function Unit({ unit, admin, tone }) {
  return (
    <article className={`card flex flex-col border-t-4 p-5 ${TONE[tone || unit.tone] || 'border-t-amber-400'}`} id={unit.id}>
      <h3 className="text-lg font-bold leading-tight">{unit.name}</h3>
      {unit.head && <span className="mt-2 inline-block w-fit rounded-md bg-amber-400 px-2 py-0.5 text-xs font-bold text-royal-950">{unit.head}</span>}
      <p className="mt-3 flex-1 text-sm text-royal-100">{unit.duties}</p>
      <Tools unit={unit} admin={admin} />
    </article>
  );
}

export default function Organisation() {
  const { has } = useAuth();
  const admin = has('admin');
  return (
    <Page title="ICL-T10 organisation structure" intro="Complete league operations and core team: who leads the league, each department's head and duties, the login role each one uses here and the screens it works in.">
      <section className="space-y-4">
        {LEADERSHIP.map((p, i) => (
          <div key={p.id} className={`card mx-auto max-w-3xl border-2 p-6 text-center ${i === 0 ? 'border-amber-400' : 'border-white/20'}`}>
            <h2 className={`font-black tracking-tight ${i === 0 ? 'text-3xl text-amber-300' : 'text-2xl'}`}>{p.name}</h2>
            <p className="mt-2 text-sm text-royal-100">{p.duties.join(' · ')}</p>
            <div className="mx-auto max-w-xl text-left"><Tools unit={p} admin={admin} /></div>
          </div>
        ))}
      </section>

      <h2 className="mt-10 mb-4 text-2xl font-extrabold text-amber-300">Core teams and department heads</h2>
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        {CORE_TEAMS.map((u) => <Unit key={u.id} unit={u} admin={admin} />)}
      </div>

      <h2 className="mt-10 mb-4 text-2xl font-extrabold text-amber-300">Functional departments and department heads</h2>
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        {DEPARTMENTS.map((u) => <Unit key={u.id} unit={u} admin={admin} tone="amber" />)}
      </div>

      <div className="mt-10 grid gap-6 lg:grid-cols-3">
        <section className="card p-6 lg:col-span-2">
          <h2 className="text-xl font-extrabold text-amber-300">Match-day command structure</h2>
          <div className="mx-auto mt-4 max-w-md rounded-xl bg-royal-950/60 p-4 text-center">
            <div className="font-bold">{CONTROL_ROOM.name}</div>
            <div className="text-xs text-royal-200">{CONTROL_ROOM.duties}</div>
          </div>
          <div className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            {CONTROL_ROOM.commands.map((c) => (
              <div key={c.name} className={`rounded-xl p-3 text-center ${FILL[c.tone]}`}>
                <div className="font-bold">{c.name}</div>
                <div className="mt-1 text-xs opacity-90">{c.covers}</div>
              </div>
            ))}
          </div>
        </section>
        <section className="card p-6">
          <h2 className="text-xl font-extrabold text-amber-300">Key outcomes</h2>
          <ul className="mt-3 space-y-2 text-sm">
            {OUTCOMES.map((o) => <li key={o} className="flex gap-2"><span className="text-amber-300" aria-hidden="true">✔</span>{o}</li>)}
          </ul>
        </section>
      </div>

      <section className="card mt-6 border-2 border-amber-400 p-6 text-center">
        <h2 className="text-xl font-extrabold text-amber-300">Our objective</h2>
        <p className="mx-auto mt-2 max-w-3xl text-royal-50">{OBJECTIVE}</p>
      </section>
    </Page>
  );
}
