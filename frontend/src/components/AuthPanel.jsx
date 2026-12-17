import { useState } from 'react';
import { sendRequest, trimBase } from '../lib/request.js';
import { rememberFromResponse } from '../lib/ids.js';

export const ROLES = ['super_admin', 'admin', 'finance', 'franchise_owner', 'team_manager', 'player', 'fan', 'brand', 'umpire', 'scorer', 'media', 'medical'];

const input = 'w-full rounded-md border border-slate-300 px-2 py-1.5 text-sm focus:border-indigo-500 focus:outline-none';
const btn = 'rounded-md bg-indigo-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-indigo-500 disabled:opacity-50';
const btnGhost = 'rounded-md border border-slate-300 px-3 py-1.5 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50';

function errorText(r) {
  if (r.networkError) return r.error;
  const e = r.data?.error;
  if (!e) return `Request failed with status ${r.status}`;
  const details = Array.isArray(e.details) ? e.details.map((d) => d.message).join('; ') : '';
  return `${e.message}${details ? `: ${details}` : ''} (${r.status})`;
}

const randomMobile = () => `+919${String(Math.floor(Math.random() * 1e9)).padStart(9, '0')}`;

export default function AuthPanel({ base, prefix, auth, setAuth, sessions, setSessions, signIn, hints, setHints, hasDevTools }) {
  const [chosenTab, setTab] = useState(null);
  // The API list may load after this panel, so the default tab follows whether demo sign-in exists.
  const tab = chosenTab || (hasDevTools ? 'demo' : 'otp');
  const [open, setOpen] = useState(!auth.token);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState(null);
  const [role, setRole] = useState('super_admin');
  const [mobile, setMobile] = useState(randomMobile);
  const [accountType, setAccountType] = useState('player');
  const [name, setName] = useState('');
  const [otp, setOtp] = useState('');
  const [otpSent, setOtpSent] = useState(false);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [mfa, setMfa] = useState(null);
  const [tokenDraft, setTokenDraft] = useState('');

  const call = async (method, path, body, token) => {
    setBusy(true);
    setMsg(null);
    const headers = { Accept: 'application/json', 'Content-Type': 'application/json' };
    if (token) headers.Authorization = `Bearer ${token}`;
    const r = await sendRequest({ method, url: `${trimBase(base)}${prefix}${path}`, headers, body: body ? JSON.stringify(body) : undefined });
    setBusy(false);
    if (!r.ok) setMsg({ kind: 'error', text: errorText(r) });
    return r;
  };

  const demoLogin = async () => {
    const r = await call('post', '/dev/login', { role });
    if (r.ok) { signIn(r.data.token, r.data.user, `Demo ${role}`); setMsg({ kind: 'ok', text: `Signed in as demo ${role}.` }); }
  };

  const seed = async () => {
    const r = await call('post', '/dev/seed');
    if (r.ok) {
      rememberFromResponse('/dev/seed', r.data);
      setMsg({ kind: 'ok', text: `${r.data.created ? 'Added' : 'Already had'} a demo season, 2 districts, a hub, 2 franchises, a venue and a kit product. Their ids now fill forms for you.` });
    }
  };

  const requestOtp = async () => {
    const r = await call('post', '/auth/otp/request', { mobile });
    if (r.ok) {
      setOtpSent(true);
      if (r.data.devOtp) { setOtp(r.data.devOtp); setHints({ ...hints, devOtp: r.data.devOtp }); }
      setMsg({ kind: 'ok', text: r.data.devOtp ? `OTP ${r.data.devOtp} (shown because the server is not in production mode).` : 'OTP sent by SMS.' });
    }
  };

  const verifyOtp = async () => {
    const body = { mobile, otp, accountType };
    if (name.trim()) body.name = name.trim();
    const r = await call('post', '/auth/otp/verify', body);
    if (r.ok) { signIn(r.data.token, r.data.user); setOtpSent(false); setMsg({ kind: 'ok', text: r.data.isNewUser ? 'New account made and signed in.' : 'Signed in.' }); }
  };

  const staffLogin = async () => {
    const r = await call('post', '/auth/login', { email, password });
    if (!r.ok) return;
    if (r.data.mfaRequired) {
      setMfa({ mfaToken: r.data.mfaToken, otp: r.data.devOtp || '' });
      setMsg({ kind: 'ok', text: 'Password accepted. Confirm the OTP to finish.' });
    } else { signIn(r.data.token, r.data.user); setMsg({ kind: 'ok', text: 'Signed in.' }); }
  };

  const verifyMfa = async () => {
    const r = await call('post', '/auth/mfa/verify', mfa);
    if (r.ok) { signIn(r.data.token, r.data.user); setMfa(null); setPassword(''); setMsg({ kind: 'ok', text: 'Signed in.' }); }
  };

  const useToken = async () => {
    const token = tokenDraft.trim().replace(/^Bearer\s+/i, '');
    if (!token) return;
    const r = await call('get', '/auth/me', null, token);
    if (r.ok) { signIn(token, r.data); setTokenDraft(''); setMsg({ kind: 'ok', text: 'Token works. Signed in.' }); }
  };

  const user = auth.user;
  const tabs = [...(hasDevTools ? [['demo', 'Demo role']] : []), ['otp', 'Phone OTP'], ['staff', 'Staff'], ['token', 'Token / key']];

  return (
    <section className="border-b border-slate-200 bg-slate-50/60 p-3 text-sm">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          {auth.token ? (
            <>
              <p className="truncate font-medium">{user?.name || user?.email || user?.mobile || 'Signed in'}</p>
              <p className="truncate text-xs text-slate-500">{(user?.roles || []).join(', ') || 'token set'}</p>
            </>
          ) : (
            <p className="font-medium text-slate-700">Not signed in</p>
          )}
          {auth.apiKey && <p className="text-xs text-slate-500">Partner API key set</p>}
        </div>
        <div className="flex shrink-0 gap-1">
          {auth.token && <button type="button" className="rounded px-2 py-1 text-xs text-slate-600 hover:bg-slate-200" onClick={() => setAuth({ ...auth, token: '', user: null })}>Sign out</button>}
          <button type="button" className="rounded px-2 py-1 text-xs font-medium text-indigo-700 hover:bg-indigo-50" onClick={() => setOpen(!open)} aria-expanded={open}>
            {open ? 'Hide' : auth.token ? 'Switch' : 'Sign in'}
          </button>
        </div>
      </div>

      {sessions.length > 1 && (
        <select aria-label="Switch to a saved sign-in" className={`${input} mt-2`} value=""
          onChange={(e) => { const s = sessions.find((x) => x.id === e.target.value); if (s) setAuth({ ...auth, token: s.token, user: s.user }); }}>
          <option value="">Switch to a saved sign-in…</option>
          {sessions.map((s) => <option key={s.id} value={s.id}>{s.label}</option>)}
        </select>
      )}

      {open && (
        <div className="mt-3">
          <div className="mb-2 flex gap-1" role="tablist">
            {tabs.map(([k, label]) => (
              <button key={k} type="button" role="tab" aria-selected={tab === k} onClick={() => { setTab(k); setMsg(null); }}
                className={`rounded-md px-2 py-1 text-xs font-medium ${tab === k ? 'bg-indigo-600 text-white' : 'text-slate-600 hover:bg-slate-200'}`}>{label}</button>
            ))}
          </div>

          {tab === 'demo' && (
            <div className="space-y-2">
              <p className="text-xs text-slate-600">Sign in as any role in one step. This works on the demo server only, never in production.</p>
              <div className="flex gap-2">
                <select aria-label="Role" className={input} value={role} onChange={(e) => setRole(e.target.value)}>
                  {ROLES.map((r) => <option key={r} value={r}>{r}</option>)}
                </select>
                <button type="button" className={btn} disabled={busy} onClick={demoLogin}>Sign in</button>
              </div>
              <button type="button" className={btnGhost} disabled={busy} onClick={seed}>Add sample league data</button>
            </div>
          )}

          {tab === 'otp' && (
            <form className="space-y-2" onSubmit={(e) => { e.preventDefault(); if (otpSent) verifyOtp(); else requestOtp(); }}>
              <label className="block text-xs text-slate-600">Mobile<input className={input} value={mobile} onChange={(e) => setMobile(e.target.value)} /></label>
              <div className="flex gap-2">
                <label className="block flex-1 text-xs text-slate-600">Account type
                  <select className={input} value={accountType} onChange={(e) => setAccountType(e.target.value)}>
                    <option value="player">player</option><option value="fan">fan</option><option value="brand">brand</option>
                  </select>
                </label>
                <label className="block flex-1 text-xs text-slate-600">Name (new accounts)<input className={input} value={name} onChange={(e) => setName(e.target.value)} /></label>
              </div>
              {otpSent && <label className="block text-xs text-slate-600">OTP<input className={input} value={otp} onChange={(e) => setOtp(e.target.value)} inputMode="numeric" /></label>}
              <div className="flex gap-2">
                <button type="submit" className={btn} disabled={busy}>{otpSent ? 'Verify and sign in' : 'Send OTP'}</button>
                {otpSent && <button type="button" className={btnGhost} onClick={() => { setOtpSent(false); setMobile(randomMobile()); }}>New number</button>}
              </div>
            </form>
          )}

          {tab === 'staff' && (
            <form className="space-y-2" onSubmit={(e) => { e.preventDefault(); if (mfa) verifyMfa(); else staffLogin(); }}>
              {!mfa ? (
                <>
                  <label className="block text-xs text-slate-600">Email<input className={input} type="email" value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="username" /></label>
                  <label className="block text-xs text-slate-600">Password<input className={input} type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" /></label>
                  <p className="text-xs text-slate-500">For accounts made with POST /admin/users. Admin and finance accounts also confirm an OTP.</p>
                </>
              ) : (
                <label className="block text-xs text-slate-600">MFA OTP<input className={input} value={mfa.otp} onChange={(e) => setMfa({ ...mfa, otp: e.target.value })} inputMode="numeric" /></label>
              )}
              <button type="submit" className={btn} disabled={busy}>{mfa ? 'Confirm OTP' : 'Sign in'}</button>
            </form>
          )}

          {tab === 'token' && (
            <div className="space-y-2">
              <label className="block text-xs text-slate-600">Bearer token
                <textarea className={`${input} h-16 font-mono text-xs`} value={tokenDraft} onChange={(e) => setTokenDraft(e.target.value)} placeholder="eyJhbGciOi…" />
              </label>
              <button type="button" className={btn} disabled={busy || !tokenDraft.trim()} onClick={useToken}>Use token</button>
              <label className="block text-xs text-slate-600">Partner API key (X-API-Key, for /partner/v1)
                <input className={`${input} font-mono`} value={auth.apiKey || ''} onChange={(e) => setAuth({ ...auth, apiKey: e.target.value.trim() })} placeholder="Made with POST /admin/partner-keys" />
              </label>
              {sessions.length > 0 && <button type="button" className="text-xs text-slate-500 hover:underline" onClick={() => setSessions([])}>Forget saved sign-ins</button>}
            </div>
          )}

          {msg && <p role={msg.kind === 'error' ? 'alert' : 'status'} className={`mt-2 text-xs ${msg.kind === 'error' ? 'text-rose-700' : 'text-emerald-700'}`}>{msg.text}</p>}
        </div>
      )}
    </section>
  );
}
