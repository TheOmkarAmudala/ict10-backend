// News, media gallery, sponsors, learning, about, policies and decisions.
import { useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { useApi, useAction } from '../lib/hooks.js';
import { useAuth } from '../lib/auth.jsx';
import { api, apiUrl } from '../lib/api.js';
import { Page, Card, Loader, Badge, Field, ErrorBox, Success, Empty, DataTable } from '../components/ui.jsx';
import { date, rupees, label } from '../lib/format.js';
import SeasonPicker from '../components/SeasonPicker.jsx';

export function News() {
  const [category, setCategory] = useState('');
  const q = useApi('/news', { category, limit: 30 });
  return (
    <Page title="News" intro="League announcements, team news and match reports.">
      <select className="input mb-6 w-auto" value={category} onChange={(e) => setCategory(e.target.value)} aria-label="Category">
        <option value="">All categories</option>{['league', 'match_report', 'team', 'sponsor', 'announcement'].map((c) => <option key={c} value={c}>{label(c)}</option>)}
      </select>
      <Loader q={q} empty="No news yet.">{(d) => (
        <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-3">{d.items.map((n) => (
          <Link key={n._id} to={`/news/${n.slug}`} className="card block p-5 no-underline hover:bg-royal-700/80">
            <div className="flex items-center justify-between text-xs text-royal-200"><span>{date(n.publishedAt)}</span><Badge tone="blue">{n.category}</Badge></div>
            <h2 className="mt-2 text-lg font-bold">{n.title}</h2>
            <p className="mt-1 text-sm text-royal-100">{n.summary}</p>
            {n.sponsored && <span className="chip mt-2 bg-amber-300/25 text-amber-100">Sponsored</span>}
          </Link>
        ))}</div>
      )}</Loader>
    </Page>
  );
}

export function NewsDetail() {
  const { slug } = useParams();
  const q = useApi(`/news/${slug}`);
  return (
    <Page>
      <Loader q={q}>{(n) => (
        <article className="card mx-auto max-w-3xl p-8">
          <Link to="/news" className="text-sm text-amber-300">← All news</Link>
          <p className="mt-4 text-sm text-royal-200">{date(n.publishedAt)} · {label(n.category)}{n.sponsored ? ' · Sponsored' : ''}</p>
          <h1 className="mt-2 text-3xl font-black">{n.title}</h1>
          <p className="mt-3 text-lg text-royal-100">{n.summary}</p>
          <div className="mt-6 whitespace-pre-line leading-relaxed text-royal-50">{n.body}</div>
        </article>
      )}</Loader>
    </Page>
  );
}

function AssetTile({ a }) {
  const r = useApi(`/media/assets/${a._id}/renditions`);
  const thumb = (r.data?.items || []).find((x) => ['thumbnail', 'web', 'social_square'].includes(x.kind));
  return (
    <div className="card overflow-hidden">
      <div className="grid h-40 place-items-center bg-gradient-to-br from-royal-500 to-royal-800 text-5xl">
        {thumb ? <img src={thumb.url.startsWith('http') ? thumb.url : `${apiUrl('').replace(/\/api\/v1$/, '')}${thumb.url}`} alt={a.title || ''} className="h-full w-full object-cover" onError={(e) => { e.currentTarget.style.display = 'none'; }} /> : (a.type === 'video' ? '🎬' : '📷')}
      </div>
      <div className="p-4"><div className="font-bold">{a.title || 'Untitled'}</div><div className="text-xs text-royal-200">{date(a.publishedAt)} · {(a.tags || []).join(', ')}</div></div>
    </div>
  );
}

export function Media() {
  const [seasonId, setSeasonId] = useState('');
  const gallery = useApi('/media/public', { seasonId, limit: 24 });
  const cols = useApi('/media/collections', { seasonId });
  return (
    <Page title="Media" intro="Photos and videos from the league, published with the right licences and releases.">
      <div className="mb-6"><SeasonPicker value={seasonId} onChange={setSeasonId} includeAll /></div>
      <Card title="Collections" className="mb-6"><Loader q={cols} empty="No collections yet.">{(d) => (
        <div className="flex flex-wrap gap-3">{d.items.map((c) => <Link key={c._id} to={`/media/collections/${c.slug}`} className="rounded-xl bg-royal-950/40 px-4 py-3 no-underline hover:bg-royal-950/60"><div className="font-bold">{c.title}</div><div className="text-xs text-royal-200">{c.assetCount} items</div></Link>)}</div>
      )}</Loader></Card>
      <Loader q={gallery} empty="Nothing published yet.">{(d) => <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">{d.items.map((a) => <AssetTile key={a._id} a={a} />)}</div>}</Loader>
    </Page>
  );
}

export function Collection() {
  const { slug } = useParams();
  const q = useApi(`/media/collections/${slug}`);
  return (
    <Page>
      <Loader q={q}>{(c) => (
        <>
          <Link to="/media" className="text-sm text-amber-300">← Media</Link>
          <h1 className="mb-6 mt-2 text-3xl font-black">{c.title}</h1>
          {c.items?.length ? <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">{c.items.map((a) => <AssetTile key={a._id} a={a} />)}</div> : <Empty>This collection is empty.</Empty>}
        </>
      )}</Loader>
    </Page>
  );
}

export function Sponsors() {
  const [seasonId, setSeasonId] = useState('');
  const pk = useApi('/sponsorship-packages', { seasonId });
  const ben = useApi('/sponsorship-benefits', { seasonId });
  const partners = useApi('/partners', { seasonId });
  const [form, setForm] = useState({ name: '', company: '', email: '', phone: '', interest: 'package', packageId: '', message: '', consentToContact: false });
  const send = useAction(() => api('POST', '/enquiries', { body: Object.fromEntries(Object.entries(form).filter(([, v]) => v !== '')) }));
  const set = (k) => (e) => setForm((f) => ({ ...f, [k]: e.target.type === 'checkbox' ? e.target.checked : e.target.value }));
  return (
    <Page title="Partner with ICL T10" intro="Sponsorship packages, ground and jersey inventory, and a creator marketplace for brands.">
      <div className="mb-6 flex flex-wrap items-center gap-3"><SeasonPicker value={seasonId} onChange={setSeasonId} includeAll /><Link to="/portal/Brands%20%26%20Marketplace" className="btn-ghost">Brand workspace</Link></div>
      <div className="grid gap-6 lg:grid-cols-3">
        <div className="space-y-6 lg:col-span-2">
          <Card title="Packages"><Loader q={pk} empty="Packages are announced soon.">{(d) => (
            <>
              <div className="grid gap-4 sm:grid-cols-2">{d.items.map((p) => (
                <div key={p._id} className="rounded-xl bg-royal-950/40 p-5">
                  <div className="text-xs font-semibold uppercase text-amber-300">{p.code}</div>
                  <div className="text-xl font-black">{p.name}</div>
                  <div className="mt-1 text-2xl font-black">{rupees(p.pricePaise)} <span className="text-sm font-medium text-royal-200">+ {p.gstRatePct}% GST</span></div>
                  <p className="mt-2 text-sm text-royal-100">{p.summary}</p>
                  <ul className="mt-2 list-disc pl-5 text-sm text-royal-100">{(p.inventory || []).map((i) => <li key={i.item}>{i.quantity} × {i.item}{i.platform ? ` (${i.platform})` : ''}</li>)}</ul>
                </div>
              ))}</div>
              {d.note && <p className="mt-3 text-xs text-royal-200">{d.note}</p>}
            </>
          )}</Loader></Card>
          <Card title="Inventory available"><Loader q={ben} empty="No inventory listed.">{(d) => (
            <DataTable rows={d.items} columns={[{ key: 'name', label: 'Item' }, { key: 'category', label: 'Category', render: (b) => label(b.category) }, { key: 'available', label: 'Available', render: (b) => `${b.available} of ${b.quantity} ${b.unit}(s)` }, { key: 'price', label: 'Indicative price', render: (b) => rupees(b.indicativePricePaise) }]} />
          )}</Loader></Card>
          <Card title="Partners"><Loader q={partners} empty="Partners are announced soon.">{(d) => <div className="flex flex-wrap gap-3">{d.items.map((p) => <span key={p._id} className="chip bg-white/10 text-white">{p.name} · {p.tier}</span>)}</div>}</Loader></Card>
        </div>
        <Card title="Send an enquiry">
          {send.result ? <Success>Thanks. Your reference is {send.result.ref}. The partnerships team will be in touch.</Success> : (
            <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); send.run(); }}>
              <Field label="Your name"><input className="input" required value={form.name} onChange={set('name')} /></Field>
              <Field label="Company"><input className="input" required value={form.company} onChange={set('company')} /></Field>
              <Field label="Email"><input className="input" type="email" required value={form.email} onChange={set('email')} /></Field>
              <Field label="Phone (optional)"><input className="input" value={form.phone} onChange={set('phone')} placeholder="+91…" /></Field>
              <Field label="Interested in"><select className="input" value={form.interest} onChange={set('interest')}><option value="package">A package</option><option value="custom">A custom partnership</option><option value="league_partner">League partnership</option><option value="media">Media</option><option value="other">Something else</option></select></Field>
              {form.interest === 'package' && <Field label="Package"><select className="input" value={form.packageId} onChange={set('packageId')}><option value="">Not sure yet</option>{(pk.data?.items || []).map((p) => <option key={p._id} value={p._id}>{p.name}</option>)}</select></Field>}
              <Field label="Message"><textarea className="input" rows="4" value={form.message} onChange={set('message')} required /></Field>
              <label className="flex items-start gap-2 text-sm"><input type="checkbox" checked={form.consentToContact} onChange={set('consentToContact')} className="mt-1" /> I agree to be contacted about this enquiry.</label>
              <ErrorBox error={send.error} />
              <button type="submit" className="btn-primary w-full" disabled={send.busy}>{send.busy ? 'Sending…' : 'Send enquiry'}</button>
            </form>
          )}
        </Card>
      </div>
    </Page>
  );
}

export function Learn() {
  const { user } = useAuth();
  const [audience, setAudience] = useState('');
  const mods = useApi('/learning/modules', { audience, limit: 50 });
  const opps = useApi('/opportunities', { limit: 50 });
  const mine = useApi(user ? '/learning/progress/me' : null);
  const interest = useAction((id) => api('POST', `/opportunities/${id}/interest`, { body: {} }));
  return (
    <Page title="Learn and grow" intro="Courses on the laws of T10, umpiring and safeguarding, plus trials and camps near you.">
      <div className="grid gap-6 lg:grid-cols-3">
        <div className="lg:col-span-2">
          <Card title="Courses" actions={<select className="input w-auto" value={audience} onChange={(e) => setAudience(e.target.value)} aria-label="Audience"><option value="">Everyone</option>{['player', 'parent', 'coach', 'official', 'franchise', 'all'].map((a) => <option key={a} value={a}>{label(a)}</option>)}</select>}>
            <Loader q={mods} empty="No courses published yet.">{(d) => (
              <div className="grid gap-3 sm:grid-cols-2">{d.items.map((m) => {
                const p = (mine.data?.items || []).find((x) => x.moduleId === m._id);
                return (
                  <Link key={m._id} to={`/learn/${m._id}`} className="rounded-xl bg-royal-950/40 p-4 no-underline hover:bg-royal-950/60">
                    <div className="font-bold">{m.title}</div>
                    <div className="text-xs text-royal-200">{m.lessonCount} lessons · for {label(m.audience)} · {m.topic}</div>
                    {p && <div className="mt-2 h-2 rounded bg-royal-950"><div className="h-2 rounded bg-amber-400" style={{ width: `${p.percent}%` }} /></div>}
                  </Link>
                );
              })}</div>
            )}</Loader>
          </Card>
        </div>
        <Card title="Trials, camps and courses">
          <ErrorBox error={interest.error} /><Success>{interest.result && 'Your interest is registered.'}</Success>
          <Loader q={opps} empty="Nothing open right now.">{(d) => (
            <ul className="space-y-3">{d.items.map((o) => (
              <li key={o._id} className="rounded-xl bg-royal-950/40 p-4">
                <div className="font-bold">{o.title}</div>
                <div className="text-xs text-royal-200">{label(o.type)}{o.applyBy ? ` · apply by ${date(o.applyBy)}` : ''}</div>
                {user ? <button type="button" className="btn-blue mt-2" disabled={interest.busy} onClick={() => interest.run(o._id)}>I'm interested</button> : <Link to="/signin" className="mt-2 inline-block text-sm text-amber-300">Sign in to register interest</Link>}
              </li>
            ))}</ul>
          )}</Loader>
        </Card>
      </div>
    </Page>
  );
}

export function LearnModule() {
  const { id } = useParams();
  const { user } = useAuth();
  const q = useApi(`/learning/modules/${id}`);
  const [score, setScore] = useState(80);
  const prog = useAction((lessonId, quiz) => api('POST', `/learning/modules/${id}/progress`, { body: { lessonId, ...(quiz ? { quizScorePercent: Number(score) } : {}) } }).then((r) => { q.reload(); return r; }));
  return (
    <Page>
      <Loader q={q}>{(m) => (
        <div className="mx-auto max-w-3xl space-y-4">
          <Link to="/learn" className="text-sm text-amber-300">← All courses</Link>
          <h1 className="text-3xl font-black">{m.title}</h1>
          {m.myProgress && <p className="text-royal-100">Your progress: {m.myProgress.percent}% · {label(m.myProgress.status)}</p>}
          <ErrorBox error={prog.error} />
          {(m.lessons || []).map((l) => (
            <Card key={l._id} title={l.title} actions={<Badge tone="blue">{l.type}</Badge>}>
              {l.body && <p className="whitespace-pre-line text-royal-50">{l.body}</p>}
              {user ? (
                <div className="mt-3 flex flex-wrap items-end gap-2">
                  {l.type === 'quiz' && <Field label="Quiz score %"><input className="input w-28" type="number" min="0" max="100" value={score} onChange={(e) => setScore(e.target.value)} /></Field>}
                  <button type="button" className="btn-blue" disabled={prog.busy} onClick={() => prog.run(l._id, l.type === 'quiz')}>{l.type === 'quiz' ? 'Submit quiz' : 'Mark as done'}</button>
                </div>
              ) : <Link to="/signin" className="mt-3 inline-block text-sm text-amber-300">Sign in to track progress</Link>}
            </Card>
          ))}
        </div>
      )}</Loader>
    </Page>
  );
}

export function About() {
  const about = useApi('/public/about');
  const venues = useApi('/venues');
  return (
    <Page title="About ICL T10">
      <div className="grid gap-6 lg:grid-cols-3">
        <Card title="Who we are" className="lg:col-span-2"><Loader q={about}>{(a) => (Object.keys(a).length ? (
          <div className="space-y-4 text-royal-50">
            {a.about && <p className="text-lg">{a.about}</p>}
            {a.mission && <p><span className="font-bold text-amber-300">Mission:</span> {a.mission}</p>}
            {a.vision && <p><span className="font-bold text-amber-300">Vision:</span> {a.vision}</p>}
          </div>) : <Empty>The league's story is coming soon.</Empty>)}</Loader></Card>
        <Card title="Contact"><Loader q={about}>{(a) => (
          <div className="space-y-2 text-sm">
            {a.contact?.email && <p>Email: <a href={`mailto:${a.contact.email}`}>{a.contact.email}</a></p>}
            {a.contact?.phone && <p>Phone: {a.contact.phone}</p>}
            {a.grievanceOfficer?.name && <p>Grievance officer: {a.grievanceOfficer.name}{a.grievanceOfficer.email ? ` (${a.grievanceOfficer.email})` : ''}</p>}
            <Link to="/support" className="btn-primary mt-2">Contact support</Link>
          </div>
        )}</Loader></Card>
      </div>
      <Card title="Venues" className="mt-6"><Loader q={venues} empty="Venues are announced soon.">{(d) => <DataTable rows={d.items} columns={[{ key: 'name', label: 'Ground' }, { key: 'city', label: 'City' }, { key: 'capacity', label: 'Capacity', render: (v) => v.capacity?.toLocaleString('en-IN') || '' }, { key: 'floodlights', label: 'Floodlights', render: (v) => (v.floodlights ? 'Yes' : '') }]} />}</Loader></Card>
      <div className="mt-6 flex flex-wrap gap-3"><Link to="/policies" className="btn-ghost">Policies</Link><Link to="/decisions" className="btn-ghost">Decisions and sanctions</Link></div>
    </Page>
  );
}

export function Policies() {
  const q = useApi('/policies');
  return (
    <Page title="Policies" intro="Every version of every policy is kept; the latest one applies.">
      <Loader q={q} empty="No policies published yet.">{(d) => (
        <div className="grid gap-3 sm:grid-cols-2">{d.items.map((p) => <Link key={p.key} to={`/policies/${p.key}`} className="card block p-5 no-underline hover:bg-royal-700/80"><div className="font-bold">{p.title}</div><div className="text-xs text-royal-200">Version {p.version} · effective {date(p.effectiveFrom)}</div></Link>)}</div>
      )}</Loader>
    </Page>
  );
}

export function Policy() {
  const { key } = useParams();
  const q = useApi(`/policies/${key}`);
  return (
    <Page><Loader q={q}>{(p) => (
      <article className="card mx-auto max-w-3xl p-8">
        <Link to="/policies" className="text-sm text-amber-300">← Policies</Link>
        <h1 className="mt-3 text-3xl font-black">{p.title}</h1>
        <p className="text-sm text-royal-200">Version {p.version} · effective {date(p.effectiveFrom)}</p>
        <div className="mt-6 whitespace-pre-line leading-relaxed">{p.body}</div>
      </article>
    )}</Loader></Page>
  );
}

export function Decisions() {
  const dec = useApi('/decisions', { limit: 50 });
  const sanc = useApi('/decisions/sanctions', { limit: 50 });
  return (
    <Page title="Decisions and sanctions" intro="Published outcomes of appeals, petitions and complaints, and disciplinary sanctions that are not confidential.">
      <div className="grid gap-6 lg:grid-cols-2">
        <Card title="Decisions"><Loader q={dec} empty="No published decisions.">{(d) => <ul className="space-y-3">{d.items.map((x) => <li key={x.caseNo} className="rounded-xl bg-royal-950/40 p-4"><div className="flex justify-between gap-2"><span className="font-bold">{x.caseNo}</span><Badge>{x.outcome}</Badge></div><p className="mt-1 text-sm text-royal-100">{x.summary}</p><p className="text-xs text-royal-300">{label(x.type)} · {date(x.decidedAt)}</p></li>)}</ul>}</Loader></Card>
        <Card title="Sanctions"><Loader q={sanc} empty="No sanctions.">{(d) => <ul className="space-y-3">{d.items.map((x) => <li key={x.ref} className="rounded-xl bg-royal-950/40 p-4"><div className="flex justify-between gap-2"><span className="font-bold">{x.subject}</span><Badge>{x.status}</Badge></div><p className="mt-1 text-sm text-royal-100">{label(x.action)}{x.matches ? ` · ${x.matches} matches` : ''}{x.points ? ` · ${x.points} points` : ''} · {x.summary}</p></li>)}</ul>}</Loader></Card>
      </div>
    </Page>
  );
}
