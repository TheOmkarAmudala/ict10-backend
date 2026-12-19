import { useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useAuth } from '../lib/auth.jsx';
import { useApi, useAction } from '../lib/hooks.js';
import { api, saveFile } from '../lib/api.js';
import { Page, Card, Loader, Field, ErrorBox, Success, Tabs, Badge, DataTable, SignInPrompt, Empty } from '../components/ui.jsx';
import { dateTime, date, rupees, label } from '../lib/format.js';

function Profile() {
  const { updateUser, signOutEverywhere } = useAuth();
  const me = useApi('/auth/me');
  const [form, setForm] = useState(null);
  const save = useAction(() => api('PATCH', '/auth/me', { body: form }).then((u) => { updateUser(u); me.reload(); setForm(null); return u; }));
  const [code, setCode] = useState('');
  const reqCode = useAction(() => api('POST', '/auth/email/verify/request').then((r) => { if (r?.devCode) setCode(r.devCode); return r; }));
  const verify = useAction(() => api('POST', '/auth/email/verify', { body: { code } }).then((r) => { me.reload(); return r; }));
  return (
    <Loader q={me}>{(u) => (
      <div className="grid gap-6 md:grid-cols-2">
        <Card title="Profile">
          {form ? (
            <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); save.run(); }}>
              <Field label="Name"><input className="input" value={form.name || ''} onChange={(e) => setForm({ ...form, name: e.target.value })} /></Field>
              <Field label="Email"><input className="input" type="email" value={form.email || ''} onChange={(e) => setForm({ ...form, email: e.target.value })} /></Field>
              <Field label="Language"><select className="input" value={form.preferredLanguage || 'en'} onChange={(e) => setForm({ ...form, preferredLanguage: e.target.value })}><option value="en">English</option><option value="te">Telugu</option></select></Field>
              <ErrorBox error={save.error} />
              <div className="flex gap-2"><button type="submit" className="btn-primary" disabled={save.busy}>Save</button><button type="button" className="btn-ghost" onClick={() => setForm(null)}>Cancel</button></div>
            </form>
          ) : (
            <dl className="space-y-2 text-sm">
              <div><dt className="text-royal-200">Name</dt><dd className="font-semibold">{u.name}</dd></div>
              <div><dt className="text-royal-200">Mobile</dt><dd>{u.mobile}</dd></div>
              <div><dt className="text-royal-200">Email</dt><dd>{u.email || '—'} {u.email && <Badge tone={u.emailVerified ? 'green' : 'amber'}>{u.emailVerified ? 'verified' : 'not verified'}</Badge>}</dd></div>
              <div><dt className="text-royal-200">Roles</dt><dd>{(u.roles || []).map(label).join(', ')}</dd></div>
              <button type="button" className="btn-ghost mt-2" onClick={() => setForm({ name: u.name, email: u.email, preferredLanguage: u.preferredLanguage })}>Edit profile</button>
            </dl>
          )}
        </Card>
        <Card title="Email and security">
          {u.email && !u.emailVerified && (
            <div className="space-y-3">
              <button type="button" className="btn-blue" disabled={reqCode.busy} onClick={() => reqCode.run()}>Send me a verification code</button>
              {reqCode.result && <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); verify.run(); }}><input className="input" value={code} onChange={(e) => setCode(e.target.value)} placeholder="6-digit code" /><button type="submit" className="btn-primary">Verify</button></form>}
              <ErrorBox error={reqCode.error || verify.error} /><Success>{verify.result && 'Email verified.'}</Success>
            </div>
          )}
          <p className="mt-4 text-sm text-royal-100">Lost a phone or shared a computer? Sign out of every device at once.</p>
          <button type="button" className="btn-ghost mt-2" onClick={signOutEverywhere}>Sign out everywhere</button>
        </Card>
      </div>
    )}</Loader>
  );
}

function RegistrationCard({ r, reload }) {
  const [otp, setOtp] = useState('');
  const act = useAction(async (fn) => { const x = await fn(); reload(); return x; });
  const [corr, setCorr] = useState('');
  const checkout = () => act.run(() => api('POST', `/registrations/${r._id}/checkout`, { headers: { 'Idempotency-Key': `site-${r._id}-${Date.now()}` } }));
  return (
    <Card title={`${r.profile?.fullName} · ${label(r.category)}`} actions={<Badge>{r.status?.application}</Badge>}>
      <div className="grid gap-2 text-sm sm:grid-cols-2">
        <div>Registration no: <b>{r.registrationNo || 'issued after payment or approval'}</b></div>
        <div>Payment: {label(r.status?.payment)} · Kit: {label(r.status?.kit)}</div>
        <div>Sporting: {label(r.status?.sporting)}</div>
        <div>Team: {r.allocation?.franchiseName || (r.allocation?.franchiseId ? 'allocated' : label(r.allocation?.status || 'pending'))}</div>
      </div>
      <ErrorBox error={act.error} />
      {act.result?.checkout && (
        <Success>Payment started: order {act.result.order?.orderNo || act.result.order?._id}, total {rupees(act.result.order?.tax?.totalPaise || act.result.order?.amountPaise)}. The payment gateway's checkout completes the payment and confirms it to the league (gateway order {act.result.checkout.gatewayOrderId}).</Success>
      )}
      <div className="mt-3 flex flex-wrap gap-2">
        {r.kit && r.status?.payment !== 'paid' && <button type="button" className="btn-primary" disabled={act.busy} onClick={checkout}>Pay for the kit</button>}
        {r.isMinor && !r.guardian?.verified && <button type="button" className="btn-blue" disabled={act.busy} onClick={() => act.run(() => api('POST', `/registrations/${r._id}/guardian-consent/request-otp`).then((x) => { if (x?.devOtp) setOtp(x.devOtp); return x; }))}>Send guardian code</button>}
      </div>
      {r.isMinor && !r.guardian?.verified && (
        <form className="mt-3 flex flex-wrap gap-2" onSubmit={(e) => { e.preventDefault(); act.run(() => api('POST', `/registrations/${r._id}/guardian-consent/verify`, { body: { otp, allowPublicProfile: true, allowMediaRelease: true } })); }}>
          <input className="input w-40" value={otp} onChange={(e) => setOtp(e.target.value)} placeholder="Guardian's code" /><button type="submit" className="btn-ghost">Verify guardian</button>
        </form>
      )}
      <details className="mt-3 text-sm">
        <summary className="cursor-pointer text-amber-300">Wrong team? Ask for a correction</summary>
        <form className="mt-2 flex flex-wrap gap-2" onSubmit={(e) => { e.preventDefault(); act.run(() => api('POST', `/registrations/${r._id}/mapping-corrections`, { body: { requestedHubId: r.allocation?.hubId, reason: corr } })); }}>
          <input className="input flex-1" value={corr} onChange={(e) => setCorr(e.target.value)} placeholder="Why the mapping is wrong" required /><button type="submit" className="btn-ghost">Send</button>
        </form>
      </details>
    </Card>
  );
}

function Registrations() {
  const q = useApi('/registrations/me');
  return <Loader q={q} empty={<>No registrations yet. <Link to="/register">Register now</Link>.</>}>{(d) => <div className="space-y-4">{d.items.map((r) => <RegistrationCard key={r._id} r={r} reload={q.reload} />)}</div>}</Loader>;
}

function Orders() {
  const q = useApi('/orders/me');
  const act = useAction((fn) => fn());
  return (
    <>
      <ErrorBox error={act.error} /><Success>{act.result?.fulfilment && 'Exchange requested.'}</Success>
      <Loader q={q} empty="No orders yet.">{(d) => (
        <Card><DataTable rows={d.items} columns={[
          { key: 'orderNo', label: 'Order', render: (o) => o.orderNo || o._id.slice(0, 8) },
          { key: 'total', label: 'Total', render: (o) => rupees(o.tax?.totalPaise ?? o.amountPaise) },
          { key: 'pay', label: 'Payment', render: (o) => <Badge>{o.paymentStatus}</Badge> },
          { key: 'ful', label: 'Kit', render: (o) => label(o.fulfilment?.status) },
          { key: 'act', label: '', render: (o) => (
            <div className="flex flex-wrap gap-2">
              {['paid', 'partially_refunded', 'refunded'].includes(o.paymentStatus) && <button type="button" className="btn-ghost px-2 py-1 text-xs" onClick={() => act.run(async () => { const r = await api('GET', `/orders/${o._id}/receipt`); saveFile(JSON.stringify(r, null, 2), `receipt-${o.orderNo || o._id}.json`, 'application/json'); return r; })}>Receipt</button>}
              {o.fulfilment?.status === 'delivered' && <button type="button" className="btn-ghost px-2 py-1 text-xs" onClick={() => act.run(() => api('POST', `/orders/${o._id}/exchange-request`, { body: { newSize: 'L', reason: 'Size change' } }))}>Exchange size</button>}
            </div>) },
        ]} /></Card>
      )}</Loader>
    </>
  );
}

function Notifications() {
  const q = useApi('/notifications/me');
  const prefs = useApi('/notifications/preferences');
  const act = useAction(async (fn) => { const r = await fn(); q.reload(); prefs.reload(); return r; });
  return (
    <div className="grid gap-6 lg:grid-cols-3">
      <Card title="Inbox" className="lg:col-span-2" actions={<button type="button" className="btn-ghost" onClick={() => act.run(() => api('POST', '/notifications/me/read', { body: { all: true } }))}>Mark all read</button>}>
        <Loader q={q} empty="No messages.">{(d) => <ul className="space-y-2">{d.items.map((m) => <li key={m._id} className={`rounded-lg p-3 ${m.read ? 'bg-royal-950/30' : 'bg-royal-500/30'}`}><div className="flex justify-between gap-2 text-sm"><b>{m.subject}</b><span className="text-xs text-royal-200">{dateTime(m.createdAt)}</span></div><p className="text-sm text-royal-100">{m.body}</p></li>)}</ul>}</Loader>
      </Card>
      <Card title="What we send you"><Loader q={prefs}>{(p) => (
        <form className="space-y-2 text-sm" onSubmit={(e) => { e.preventDefault(); const fd = new FormData(e.currentTarget); act.run(() => api('PUT', '/notifications/preferences', { body: { marketing: fd.get('marketing') === 'on', whatsapp: fd.get('whatsapp') === 'on', matchAlerts: fd.get('matchAlerts') === 'on' } })); }}>
          <label className="flex gap-2"><input type="checkbox" name="matchAlerts" defaultChecked={p.matchAlerts} /> Match alerts</label>
          <label className="flex gap-2"><input type="checkbox" name="marketing" defaultChecked={p.marketing} /> News and offers</label>
          <label className="flex gap-2"><input type="checkbox" name="whatsapp" defaultChecked={p.whatsapp} /> WhatsApp messages</label>
          <ErrorBox error={act.error} />
          <button type="submit" className="btn-blue mt-2">Save preferences</button>
        </form>
      )}</Loader></Card>
    </div>
  );
}

function Cases() {
  const q = useApi('/cases/me');
  const [open, setOpen] = useState(null);
  const [f, setF] = useState({ type: 'general_grievance', title: '', description: '', requestedRemedy: '' });
  const file = useAction(() => api('POST', '/cases', { body: f }).then((r) => { q.reload(); return r; }));
  return (
    <div className="grid gap-6 lg:grid-cols-3">
      <div className="space-y-4 lg:col-span-2">
        <Loader q={q} empty="You have not filed any cases.">{(d) => d.items.map((c) => (
          <Card key={c._id} title={`${c.caseNo} · ${c.title}`} actions={<Badge>{c.status}</Badge>}>
            <p className="text-sm text-royal-100">{label(c.type)} · filed {date(c.createdAt)}</p>
            <button type="button" className="mt-2 text-sm text-amber-300" onClick={() => setOpen(open === c._id ? null : c._id)}>{open === c._id ? 'Hide' : 'Open the case'}</button>
            {open === c._id && <CaseDetail id={c._id} />}
          </Card>
        ))}</Loader>
      </div>
      <Card title="File a petition, appeal or complaint">
        {file.result ? <Success>Filed as {file.result.caseNo}. We will acknowledge it shortly.</Success> : (
          <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); file.run(); }}>
            <Field label="Type"><select className="input" value={f.type} onChange={(e) => setF({ ...f, type: e.target.value })}>{['general_grievance', 'payment_kit_complaint', 'umpire_complaint', 'player_eligibility', 'roster_dispute', 'sponsor_complaint'].map((t) => <option key={t} value={t}>{label(t)}</option>)}</select></Field>
            <Field label="Title"><input className="input" value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} required /></Field>
            <Field label="What happened"><textarea className="input" rows="4" value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} required /></Field>
            <Field label="What you are asking for"><input className="input" value={f.requestedRemedy} onChange={(e) => setF({ ...f, requestedRemedy: e.target.value })} required /></Field>
            <ErrorBox error={file.error} />
            <button type="submit" className="btn-primary w-full" disabled={file.busy}>File case</button>
          </form>
        )}
      </Card>
    </div>
  );
}

function CaseDetail({ id }) {
  const q = useApi(`/cases/${id}`);
  const hearings = useApi(`/cases/${id}/hearings`);
  const [msg, setMsg] = useState('');
  const [grounds, setGrounds] = useState('');
  const act = useAction(async (fn) => { const r = await fn(); q.reload(); setMsg(''); return r; });
  return (
    <Loader q={q}>{(c) => (
      <div className="mt-3 space-y-3 text-sm">
        <p className="text-royal-50">{c.description}</p>
        {c.decision && <p className="rounded-lg bg-royal-950/40 p-3">Decision: <b>{label(c.decision.outcome)}</b>. {c.decision.reasons}</p>}
        {(hearings.data?.items || []).map((h) => <p key={h._id} className="rounded-lg bg-royal-950/40 p-3">Hearing {dateTime(h.scheduledAt)} · {label(h.mode)} · {label(h.status)}{h.meetingLink ? <> · <a href={h.meetingLink}>join link</a></> : ''}</p>)}
        <ul className="space-y-1">{(c.comments || []).map((m) => <li key={m._id || m.at} className="rounded bg-royal-950/30 p-2">{m.body} <span className="text-xs text-royal-300">{dateTime(m.at || m.createdAt)}</span></li>)}</ul>
        <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); act.run(() => api('POST', `/cases/${id}/comments`, { body: { body: msg } })); }}><input className="input" value={msg} onChange={(e) => setMsg(e.target.value)} placeholder="Add a message or evidence" required /><button type="submit" className="btn-ghost">Send</button></form>
        {c.status === 'communicated' && (
          <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); act.run(() => api('POST', `/cases/${id}/appeal`, { body: { grounds, requestedRemedy: 'Review the decision' } })); }}><input className="input" value={grounds} onChange={(e) => setGrounds(e.target.value)} placeholder="Grounds for appeal" required /><button type="submit" className="btn-ghost">Appeal</button></form>
        )}
        <ErrorBox error={act.error} />
      </div>
    )}</Loader>
  );
}

function Tickets() {
  const q = useApi('/support/tickets/me');
  const act = useAction(async (fn) => { const r = await fn(); q.reload(); return r; });
  return (
    <>
      <div className="mb-4"><Link to="/support" className="btn-primary">New support ticket</Link></div>
      <ErrorBox error={act.error} />
      <Loader q={q} empty="No tickets.">{(d) => <div className="space-y-3">{d.items.map((t) => (
        <Card key={t._id} title={`${t.ref} · ${t.subject}`} actions={<Badge>{t.status}</Badge>}>
          <ul className="space-y-1 text-sm">{(t.messages || []).map((m, i) => <li key={i} className={`rounded p-2 ${m.staff ? 'bg-royal-500/30' : 'bg-royal-950/30'}`}>{m.staff ? 'Support: ' : ''}{m.body}</li>)}</ul>
          {t.status !== 'closed' && <form className="mt-2 flex gap-2" onSubmit={(e) => { e.preventDefault(); const v = e.currentTarget.elements.msg.value; act.run(() => api('POST', `/support/tickets/${t._id}/messages`, { body: { body: v } })); e.currentTarget.reset(); }}><input name="msg" className="input" placeholder="Reply" required /><button type="submit" className="btn-ghost">Send</button></form>}
          {t.status === 'closed' && !t.rating && <div className="mt-2 flex items-center gap-2 text-sm">Rate the help: {[1, 2, 3, 4, 5].map((s) => <button key={s} type="button" className="btn-ghost px-2 py-1" onClick={() => act.run(() => api('POST', `/support/tickets/${t._id}/rating`, { body: { score: s } }))}>{s}★</button>)}</div>}
        </Card>
      ))}</div>}</Loader>
    </>
  );
}

function Privacy() {
  const consents = useApi('/me/consents');
  const dels = useApi('/me/deletion-requests');
  const act = useAction(async (fn) => { const r = await fn(); consents.reload(); dels.reload(); return r; });
  return (
    <div className="grid gap-6 md:grid-cols-2">
      <Card title="Your consents"><Loader q={consents}>{(c) => (
        <div className="space-y-2 text-sm">
          <p>Marketing: <b>{c.current?.marketing ? 'on' : 'off'}</b> {c.current?.marketing && <button type="button" className="ml-2 text-amber-300" onClick={() => act.run(() => api('POST', '/me/consents/withdraw', { body: { type: 'marketing' } }))}>Withdraw</button>}</p>
          {(c.current?.registrations || []).map((r) => (
            <div key={r.registrationId} className="rounded-lg bg-royal-950/40 p-3">
              <p>Public profile: <b>{r.publicProfile ? 'on' : 'off'}</b> {r.publicProfile && <button type="button" className="ml-2 text-amber-300" onClick={() => act.run(() => api('POST', '/me/consents/withdraw', { body: { type: 'publicProfile', registrationId: r.registrationId } }))}>Withdraw</button>}</p>
              <p>Media release: <b>{r.mediaRelease ? 'on' : 'off'}</b> {r.mediaRelease && <button type="button" className="ml-2 text-amber-300" onClick={() => act.run(() => api('POST', '/me/consents/withdraw', { body: { type: 'mediaRelease', registrationId: r.registrationId } }))}>Withdraw</button>}</p>
            </div>
          ))}
        </div>
      )}</Loader><ErrorBox error={act.error} /></Card>
      <Card title="Your data">
        <p className="text-sm text-royal-100">Download everything the league holds about you, or ask for your account to be deleted.</p>
        <div className="mt-3 flex flex-wrap gap-2">
          <button type="button" className="btn-blue" onClick={() => act.run(async () => { const d = await api('GET', '/me/data-export'); saveFile(JSON.stringify(d, null, 2), 'my-ict10-data.json', 'application/json'); return d; })}>Download my data</button>
          <button type="button" className="btn-ghost" onClick={() => { if (window.confirm('Ask the league to delete your account? An admin reviews the request.')) act.run(() => api('POST', '/me/deletion-requests', { body: { reason: 'Requested from the website' } })); }}>Request deletion</button>
        </div>
        <Loader q={dels}>{(d) => (d.items?.length ? <ul className="mt-3 text-sm">{d.items.map((x) => <li key={x._id}>{x.ref}: {label(x.status)}</li>)}</ul> : null)}</Loader>
      </Card>
    </div>
  );
}

function Learning() {
  const q = useApi('/learning/progress/me');
  return <Loader q={q} empty={<>No courses started. <Link to="/learn">Browse courses</Link>.</>}>{(d) => <Card><DataTable rows={d.items} columns={[{ key: 'moduleTitle', label: 'Course', render: (p) => <Link to={`/learn/${p.moduleId}`}>{p.moduleTitle}</Link> }, { key: 'percent', label: 'Progress', render: (p) => `${p.percent}%` }, { key: 'status', label: 'Status', render: (p) => label(p.status) }]} /></Card>}</Loader>;
}

const TABS = [['profile', 'Profile', Profile], ['registrations', 'Registrations', Registrations], ['orders', 'Orders', Orders], ['notifications', 'Notifications', Notifications], ['cases', 'Cases', Cases], ['tickets', 'Support', Tickets], ['learning', 'Learning', Learning], ['privacy', 'Privacy', Privacy]];

export default function Account() {
  const { user } = useAuth();
  const [params, setParams] = useSearchParams();
  const tab = params.get('tab') || 'profile';
  if (!user) return <Page title="My account"><SignInPrompt what="your account" /></Page>;
  const Current = (TABS.find((t) => t[0] === tab) || TABS[0])[2];
  return (
    <Page title={`Hello, ${user.name || 'there'}`} intro="Your registrations, orders, messages, cases and privacy settings.">
      <Tabs value={tab} onChange={(v) => setParams({ tab: v })} tabs={TABS.map(([value, l]) => ({ value, label: l }))} />
      {Current ? <Current /> : <Empty />}
    </Page>
  );
}
