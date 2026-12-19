import { useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { useAuth } from '../lib/auth.jsx';
import { useAction } from '../lib/hooks.js';
import { api } from '../lib/api.js';
import { Page, Card, Field, ErrorBox, Tabs } from '../components/ui.jsx';
import { label } from '../lib/format.js';

const ROLES = ['fan', 'player', 'franchise_owner', 'team_manager', 'brand', 'umpire', 'scorer', 'media', 'medical', 'finance', 'admin', 'super_admin'];

export default function SignIn() {
  const { signIn } = useAuth();
  const nav = useNavigate();
  const [params] = useSearchParams();
  const after = params.get('next') || '/account';
  const [tab, setTab] = useState('otp');
  const done = (r) => { if (r?.token) { signIn(r.token, r.user); nav(after); } return r; };

  const [mobile, setMobile] = useState('+91');
  const [otp, setOtp] = useState('');
  const [name, setName] = useState('');
  const [accountType, setAccountType] = useState('player');
  const [sent, setSent] = useState(null);
  const request = useAction(() => api('POST', '/auth/otp/request', { body: { mobile }, token: null }).then((r) => { setSent(r); if (r?.devOtp) setOtp(r.devOtp); return r; }));
  const verify = useAction(() => api('POST', '/auth/otp/verify', { body: { mobile, otp, accountType, ...(name ? { name } : {}) }, token: null }).then(done));

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [mfa, setMfa] = useState(null);
  const [mfaOtp, setMfaOtp] = useState('');
  const staff = useAction(() => api('POST', '/auth/login', { body: { email, password }, token: null }).then((r) => {
    if (r?.mfaRequired) { setMfa(r); if (r.devOtp) setMfaOtp(r.devOtp); return r; }
    return done(r);
  }));
  const mfaVerify = useAction(() => api('POST', '/auth/mfa/verify', { body: { mfaToken: mfa.mfaToken, otp: mfaOtp }, token: null }).then(done));

  const [role, setRole] = useState('admin');
  const demo = useAction(() => api('POST', '/dev/login', { body: { role }, token: null }).then(done));

  return (
    <Page title="Sign in" intro="Players, fans and brands sign in with a one-time code on their phone. League staff sign in with email, password and a second code.">
      <div className="mx-auto max-w-lg">
        <Tabs value={tab} onChange={setTab} tabs={[{ value: 'otp', label: 'Phone code' }, { value: 'staff', label: 'Staff' }, { value: 'demo', label: 'Demo role' }]} />
        {tab === 'otp' && (
          <Card>
            <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); if (sent) verify.run(); else request.run(); }}>
              <Field label="Mobile number" hint="Indian mobile number, for example +919876543210"><input className="input" value={mobile} onChange={(e) => setMobile(e.target.value)} inputMode="tel" required /></Field>
              {sent && (
                <>
                  <Field label="Code from SMS" hint={sent.devOtp ? 'This demo server shows the code here instead of sending an SMS.' : undefined}><input className="input" value={otp} onChange={(e) => setOtp(e.target.value)} inputMode="numeric" required /></Field>
                  <Field label="I am signing up as" hint="Only used the first time you sign in."><select className="input" value={accountType} onChange={(e) => setAccountType(e.target.value)}><option value="player">Player</option><option value="fan">Fan</option><option value="brand">Brand</option></select></Field>
                  <Field label="Your name (first time only)"><input className="input" value={name} onChange={(e) => setName(e.target.value)} /></Field>
                </>
              )}
              <ErrorBox error={request.error || verify.error} />
              <button type="submit" className="btn-primary w-full" disabled={request.busy || verify.busy}>{sent ? 'Sign in' : 'Send code'}</button>
              {sent && <button type="button" className="btn-ghost w-full" onClick={() => { setSent(null); setOtp(''); }}>Use another number</button>}
            </form>
          </Card>
        )}
        {tab === 'staff' && (
          <Card>
            {!mfa ? (
              <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); staff.run(); }}>
                <Field label="Email"><input className="input" type="email" value={email} onChange={(e) => setEmail(e.target.value)} required autoComplete="username" /></Field>
                <Field label="Password"><input className="input" type="password" value={password} onChange={(e) => setPassword(e.target.value)} required autoComplete="current-password" /></Field>
                <ErrorBox error={staff.error} />
                <button type="submit" className="btn-primary w-full" disabled={staff.busy}>Continue</button>
              </form>
            ) : (
              <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); mfaVerify.run(); }}>
                <p className="text-sm text-royal-100">We sent a sign-in code to your registered phone.{mfa.devOtp ? ' This demo server shows it below.' : ''}</p>
                <Field label="Sign-in code"><input className="input" value={mfaOtp} onChange={(e) => setMfaOtp(e.target.value)} required inputMode="numeric" /></Field>
                <ErrorBox error={mfaVerify.error} />
                <button type="submit" className="btn-primary w-full" disabled={mfaVerify.busy}>Sign in</button>
              </form>
            )}
          </Card>
        )}
        {tab === 'demo' && (
          <Card>
            <p className="mb-4 text-sm text-royal-100">On the demo server you can try any role without a password. This option does not exist on a production server.</p>
            <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); demo.run(); }}>
              <Field label="Role"><select className="input" value={role} onChange={(e) => setRole(e.target.value)}>{ROLES.map((r) => <option key={r} value={r}>{label(r)}</option>)}</select></Field>
              <ErrorBox error={demo.error} />
              <button type="submit" className="btn-primary w-full" disabled={demo.busy}>Sign in as {label(role)}</button>
            </form>
          </Card>
        )}
      </div>
    </Page>
  );
}
