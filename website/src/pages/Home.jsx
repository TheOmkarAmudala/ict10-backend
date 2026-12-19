import { Link } from 'react-router-dom';
import { useApi } from '../lib/hooks.js';
import { useLookups } from '../lib/lookups.js';
import { Card, Empty, Spinner, ErrorBox } from '../components/ui.jsx';
import FixtureCard from '../components/FixtureCard.jsx';
import { date } from '../lib/format.js';

export default function Home() {
  const home = useApi('/public/home');
  const partners = useApi('/partners');
  const lk = useLookups();
  const h = home.data;
  return (
    <div>
      <section className="relative overflow-hidden bg-gradient-to-br from-royal-500 via-royal-600 to-royal-800">
        <div className="absolute -right-24 -top-24 h-96 w-96 rounded-full bg-royal-400/30 blur-3xl" />
        <div className="absolute -bottom-32 left-10 h-80 w-80 rounded-full bg-amber-300/10 blur-3xl" />
        <div className="relative mx-auto max-w-7xl px-4 py-16 sm:px-6 sm:py-24">
          <p className="chip bg-white/15 text-white">{h?.season ? h.season.name : 'Indian Cricket League T10'}</p>
          <h1 className="mt-4 max-w-3xl text-4xl font-black leading-tight sm:text-6xl">Ten overs. Every district. <span className="text-amber-300">Your stage.</span></h1>
          <p className="mt-4 max-w-2xl text-lg text-royal-50">Register for district trials, follow every ball live, and back your local team in the fastest format of the game.</p>
          <div className="mt-8 flex flex-wrap gap-3">
            <Link to="/register" className="btn-primary px-6 py-3 text-base">{h?.registrationOpen ? 'Register for trials' : 'Register'}</Link>
            <Link to="/fixtures" className="btn-ghost px-6 py-3 text-base">Fixtures and live scores</Link>
          </div>
          {h?.season && (
            <p className="mt-6 text-sm text-royal-100">Season runs {date(h.season.startDate)} to {date(h.season.endDate)} · Registration {h.registrationOpen ? 'is open' : 'is closed'}</p>
          )}
        </div>
      </section>

      <div className="mx-auto max-w-7xl space-y-8 px-4 py-10 sm:px-6">
        {home.loading && <Spinner text="Loading the latest from the league…" />}
        <ErrorBox error={home.error} onRetry={home.reload} />
        {h && (
          <>
            <div className="grid gap-6 lg:grid-cols-2">
              <Card title="Upcoming matches" actions={<Link to="/fixtures" className="text-sm font-semibold text-amber-300">All fixtures</Link>}>
                {h.upcomingFixtures?.length ? (
                  <div className="grid gap-3 sm:grid-cols-2">{h.upcomingFixtures.slice(0, 4).map((f) => <FixtureCard key={f._id} f={f} lk={lk} />)}</div>
                ) : <Empty>No matches scheduled yet.</Empty>}
              </Card>
              <Card title="Latest results" actions={<Link to="/standings" className="text-sm font-semibold text-amber-300">Points table</Link>}>
                {h.latestResults?.length ? (
                  <div className="grid gap-3 sm:grid-cols-2">{h.latestResults.slice(0, 4).map((f) => <FixtureCard key={f._id} f={{ ...f, status: 'finalised' }} lk={lk} />)}</div>
                ) : <Empty>No results yet.</Empty>}
              </Card>
            </div>

            <Card title="Teams" actions={<Link to="/teams" className="text-sm font-semibold text-amber-300">All teams</Link>}>
              {h.teams?.length ? (
                <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                  {h.teams.map((t) => (
                    <Link key={t._id} to={`/teams/${t._id}`} className="flex items-center gap-3 rounded-xl bg-royal-950/40 p-4 no-underline hover:bg-royal-950/60">
                      <span className="grid h-12 w-12 shrink-0 place-items-center rounded-full bg-royal-500 text-sm font-black">{t.code?.slice(0, 3)}</span>
                      <span><span className="block font-bold">{t.name}</span><span className="text-xs text-royal-200">{t.region}</span></span>
                    </Link>
                  ))}
                </div>
              ) : <Empty>Teams are announced soon.</Empty>}
            </Card>

            <Card title="News" actions={<Link to="/news" className="text-sm font-semibold text-amber-300">All news</Link>}>
              {h.news?.length ? (
                <div className="grid gap-4 md:grid-cols-3">
                  {h.news.slice(0, 3).map((n) => (
                    <Link key={n.slug} to={`/news/${n.slug}`} className="rounded-xl bg-royal-950/40 p-4 no-underline hover:bg-royal-950/60">
                      <div className="text-xs text-royal-200">{date(n.publishedAt)}</div>
                      <div className="mt-1 font-bold">{n.title}</div>
                      <p className="mt-1 text-sm text-royal-100">{n.summary}</p>
                    </Link>
                  ))}
                </div>
              ) : <Empty>No news yet.</Empty>}
            </Card>
          </>
        )}

        <section className="grid gap-6 md:grid-cols-3">
          {[
            ['Play', 'Register for district trials, pick your kit size and follow your application.', '/register'],
            ['Officiate', 'Umpires and scorers see assignments, record every ball and track their fees.', '/portal'],
            ['Partner', 'Brands find creators, book inventory and run campaigns with the league.', '/sponsors'],
          ].map(([t, d, to]) => (
            <Link key={t} to={to} className="card block p-6 no-underline hover:bg-royal-700/80">
              <div className="text-2xl font-black text-amber-300">{t}</div>
              <p className="mt-2 text-royal-100">{d}</p>
            </Link>
          ))}
        </section>

        {partners.data?.items?.length > 0 && (
          <Card title="Our partners">
            <div className="flex flex-wrap gap-6">
              {partners.data.items.map((p) => (
                <a key={p._id} href={p.website || '#'} target="_blank" rel="noreferrer" className="flex items-center gap-3 rounded-xl bg-white/10 px-4 py-3 no-underline">
                  {p.logoUrl && <img src={p.logoUrl} alt="" className="h-8 w-8 rounded object-contain" onError={(e) => { e.currentTarget.style.display = 'none'; }} />}
                  <span className="font-semibold">{p.name}</span>
                  <span className="text-xs text-royal-200">{p.tier}</span>
                </a>
              ))}
            </div>
          </Card>
        )}
      </div>
    </div>
  );
}
