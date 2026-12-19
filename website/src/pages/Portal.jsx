import { useMemo, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { useSpec } from '../lib/spec-context.jsx';
import { useAuth } from '../lib/auth.jsx';
import { filterOperations } from '../lib/spec.js';
import { Page, Card, Spinner } from '../components/ui.jsx';
import OperationCard, { MethodTag } from '../components/OperationCard.jsx';
import { label } from '../lib/format.js';

const usable = (op, roles) => {
  if (['public', 'optional', 'apiKey'].includes(op.access.kind)) return true;
  if (!roles.length) return false;
  return op.access.kind === 'auth' || roles.includes('super_admin') || op.access.roles.some((r) => roles.includes(r));
};

export function Portal() {
  const { groups, ops, source } = useSpec() || {};
  const { user, roles } = useAuth();
  const [q, setQ] = useState('');
  const [mine, setMine] = useState(false);
  const found = useMemo(() => (q ? filterOperations(ops || [], q).slice(0, 40) : []), [ops, q]);
  if (!groups?.length) return <Page title="Workspace"><Spinner text="Loading the list of APIs…" /></Page>;
  return (
    <Page title="Workspace" intro={`Every one of the ${ops.length} league APIs, grouped by area, each with a ready-made form. ${user ? `You are signed in as ${user.name} (${roles.map(label).join(', ')}).` : 'Sign in to use the staff and account areas.'}`}
      actions={<><Link to="/signin" className="btn-ghost">{user ? 'Switch role' : 'Sign in'}</Link><Link to="/self-test" className="btn-primary">Run the API self-test</Link></>}>
      <div className="mb-6 flex flex-wrap items-center gap-3">
        <input className="input max-w-md" placeholder="Search APIs, e.g. refund, team sheet, POST fixtures" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search APIs" />
        {user && <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={mine} onChange={(e) => setMine(e.target.checked)} /> Only areas my role can use</label>}
        <span className="text-xs text-royal-200">API list: {source === 'live' ? 'live from the server' : 'bundled copy'}</span>
      </div>
      {q ? (
        <div className="space-y-2">{found.length ? found.map((op) => <OperationCard key={op.id} op={op} />) : <p className="text-royal-200">No API matches that search.</p>}</div>
      ) : (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {groups.filter((g) => !mine || g.ops.some((o) => usable(o, roles))).map((g) => {
            const can = g.ops.filter((o) => usable(o, roles)).length;
            return (
              <Link key={g.tag} to={`/portal/${encodeURIComponent(g.tag)}`} className="card block p-5 no-underline hover:bg-royal-700/80">
                <div className="text-lg font-bold">{g.tag}</div>
                <div className="mt-1 text-sm text-royal-200">{g.ops.length} APIs{user ? ` · ${can} open to you` : ''}</div>
                <div className="mt-3 flex flex-wrap gap-1">{[...new Set(g.ops.map((o) => o.method))].map((m) => <MethodTag key={m} method={m} />)}</div>
              </Link>
            );
          })}
        </div>
      )}
    </Page>
  );
}

export function PortalArea() {
  const { tag } = useParams();
  const name = decodeURIComponent(tag);
  const { groups } = useSpec() || {};
  const group = (groups || []).find((g) => g.tag === name);
  if (!groups?.length) return <Page><Spinner /></Page>;
  if (!group) return <Page title="Area not found"><Card><Link to="/portal">Back to the workspace</Link></Card></Page>;
  return (
    <Page title={group.tag} intro={`${group.ops.length} APIs. Ids returned by one answer are remembered and offered in later forms.`} actions={<Link to="/portal" className="btn-ghost">All areas</Link>}>
      <div className="space-y-2">{group.ops.map((op) => <OperationCard key={op.id} op={op} />)}</div>
    </Page>
  );
}
