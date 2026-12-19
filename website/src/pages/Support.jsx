import { useState } from 'react';
import { useAuth } from '../lib/auth.jsx';
import { useAction } from '../lib/hooks.js';
import { api } from '../lib/api.js';
import { Page, Card, Field, ErrorBox, Success } from '../components/ui.jsx';
import { label } from '../lib/format.js';

export default function Support() {
  const { user } = useAuth();
  const [f, setF] = useState({ category: 'registration', subject: '', message: '', contactEmail: user?.email || '', contactMobile: user?.mobile || '' });
  const send = useAction(() => api('POST', '/support/tickets', { body: Object.fromEntries(Object.entries(f).filter(([, v]) => v)) }));
  const set = (k) => (e) => setF((x) => ({ ...x, [k]: e.target.value }));
  return (
    <Page title="Support" intro="Questions about registration, payments, kit or your account? We reply within a working day.">
      <Card className="mx-auto max-w-xl">
        {send.result ? <Success>Thanks. Your ticket number is {send.result.ref}. {user ? 'You can follow it under My account, Support.' : 'We will reply to the contact you gave.'}</Success> : (
          <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); send.run(); }}>
            <Field label="Topic"><select className="input" value={f.category} onChange={set('category')}>{['registration', 'payment', 'kit', 'account', 'match', 'brand', 'other'].map((c) => <option key={c} value={c}>{label(c)}</option>)}</select></Field>
            <Field label="Subject"><input className="input" value={f.subject} onChange={set('subject')} required /></Field>
            <Field label="Message"><textarea className="input" rows="5" value={f.message} onChange={set('message')} required /></Field>
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Email"><input className="input" type="email" value={f.contactEmail} onChange={set('contactEmail')} /></Field>
              <Field label="Mobile"><input className="input" value={f.contactMobile} onChange={set('contactMobile')} /></Field>
            </div>
            <p className="text-xs text-royal-200">Give at least one way to reach you.</p>
            <ErrorBox error={send.error} />
            <button type="submit" className="btn-primary w-full" disabled={send.busy}>Send</button>
          </form>
        )}
      </Card>
    </Page>
  );
}
