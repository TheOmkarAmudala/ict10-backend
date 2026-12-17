import { clearIds } from '../lib/ids.js';

export default function Overview({ groups, results, onSelect, onReset, server, signedIn }) {
  const total = groups.reduce((n, g) => n + g.ops.length, 0);
  const tried = groups.reduce((n, g) => n + g.ops.filter((o) => results[o.id]).length, 0);
  const ok = groups.reduce((n, g) => n + g.ops.filter((o) => results[o.id]?.ok).length, 0);
  const firstOpen = (g) => (g.ops.find((o) => !results[o.id]) || g.ops[0]).id;
  const health = groups.flatMap((g) => g.ops).find((o) => o.path === '/health');
  const hasDev = groups.some((g) => g.ops.some((o) => o.path === '/dev/login'));

  return (
    <div className="mx-auto max-w-5xl space-y-6 p-4 md:p-6">
      <section className="space-y-2">
        <h1 className="text-2xl font-semibold">Try every ICT10 API</h1>
        <p className="text-slate-600">
          {total} APIs in {groups.length} areas. Pick one on the left, fill in the form and press Send. Ids from each answer are kept,
          so the next form can fill seasonId, franchiseId and the like for you.
        </p>
        <div className="h-2 overflow-hidden rounded-full bg-slate-200" aria-label={`${tried} of ${total} tried`}>
          <div className="h-full bg-indigo-500" style={{ width: `${total ? (tried / total) * 100 : 0}%` }} />
        </div>
        <p className="text-sm text-slate-600">{tried} of {total} tried, {ok} answered OK.</p>
      </section>

      <section className="rounded-lg border border-indigo-100 bg-indigo-50/60 p-4">
        <h2 className="mb-2 font-semibold">Where to start</h2>
        <ol className="list-decimal space-y-1 pl-5 text-sm text-slate-700">
          <li>
            Wait for the green "Server is up" at the top{server.state === 'up' ? ' (it is up now)' : ''}.
            {health && <> You can also send the <button type="button" className="font-medium text-indigo-700 underline" onClick={() => onSelect(health.id)}>health check</button>.</>}
          </li>
          {hasDev ? (
            <>
              <li>Under Demo role on the left, sign in as <b>super_admin</b>{signedIn ? ' (you are signed in)' : ''}.</li>
              <li>Press <b>Add sample league data</b> for a season, districts, franchises, a venue and a kit product.</li>
              <li>Work through the areas below. Switch role on the left to test what each role may and may not do.</li>
            </>
          ) : (
            <li>Sign in with Phone OTP on the left (the OTP is shown while the server is not in production mode), or paste a token.</li>
          )}
        </ol>
        <p className="mt-2 text-xs text-slate-500">The free server keeps data in memory, so everything resets when it restarts or sleeps.</p>
      </section>

      <section>
        <div className="mb-2 flex items-center justify-between">
          <h2 className="font-semibold">Areas</h2>
          <button type="button" className="text-xs text-slate-500 hover:underline" onClick={() => { onReset(); clearIds(); }}>Reset progress and saved ids</button>
        </div>
        <ul className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
          {groups.map((g) => {
            const t = g.ops.filter((o) => results[o.id]).length;
            const good = g.ops.filter((o) => results[o.id]?.ok).length;
            return (
              <li key={g.tag}>
                <button type="button" onClick={() => onSelect(firstOpen(g))}
                  className="flex w-full flex-col rounded-lg border border-slate-200 bg-white p-3 text-left hover:border-indigo-300 hover:shadow-sm">
                  <span className="font-medium">{g.tag}</span>
                  <span className="text-xs text-slate-500">{g.ops.length} APIs · {t} tried · {good} OK</span>
                </button>
              </li>
            );
          })}
        </ul>
      </section>
    </div>
  );
}
