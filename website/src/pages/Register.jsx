import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { useAuth } from '../lib/auth.jsx';
import { useApi, useAction } from '../lib/hooks.js';
import { api } from '../lib/api.js';
import { Page, Card, Field, ErrorBox, Success, SignInPrompt } from '../components/ui.jsx';
import { rupees, label } from '../lib/format.js';

const ageOn = (dob) => { if (!dob) return null; const d = new Date(dob); const n = new Date(); let a = n.getFullYear() - d.getFullYear(); if (n < new Date(n.getFullYear(), d.getMonth(), d.getDate())) a -= 1; return a; };

export default function Register() {
  const { user } = useAuth();
  const seasons = useApi('/seasons', { status: 'registration_open' });
  const states = useApi('/geo/states');
  const [f, setF] = useState({
    seasonId: '', category: 'player', fullName: user?.name || '', dateOfBirth: '', gender: 'prefer_not_to_say', email: '',
    stateId: '', districtId: '', city: '', pincode: '',
    ecName: '', ecMobile: '+91', ecRelationship: '',
    playingRole: 'all_rounder', battingStyle: 'right_hand', bowlingStyle: 'right_arm_medium', experienceYears: 0,
    productId: '', size: '', fulfilmentMethod: 'collection', line1: '', addrCity: '', addrState: '', addrPincode: '',
    gName: '', gMobile: '+91', gRelationship: '', gConsent: false,
    terms: false, privacy: false, refundPolicy: false, publicProfile: true, mediaRelease: true, marketing: false,
  });
  const set = (k) => (e) => setF((x) => ({ ...x, [k]: e.target.type === 'checkbox' ? e.target.checked : e.target.value }));
  useEffect(() => { if (!f.seasonId && seasons.data?.items?.length) setF((x) => ({ ...x, seasonId: seasons.data.items[0]._id })); }, [seasons.data, f.seasonId]);
  const districts = useApi(f.stateId ? '/geo/districts' : null, { stateId: f.stateId });
  const products = useApi(f.seasonId ? '/products' : null, { seasonId: f.seasonId, category: f.category });
  const resolved = useApi(f.seasonId && f.districtId ? '/geo/resolve' : null, { seasonId: f.seasonId, districtId: f.districtId });
  const product = (products.data?.items || []).find((p) => p._id === f.productId);
  const minor = useMemo(() => { const a = ageOn(f.dateOfBirth); return a !== null && a < 18; }, [f.dateOfBirth]);

  const submit = useAction(() => {
    const body = {
      seasonId: f.seasonId, category: f.category,
      profile: { fullName: f.fullName, dateOfBirth: f.dateOfBirth, gender: f.gender, ...(f.email ? { email: f.email } : {}) },
      location: { stateId: f.stateId, districtId: f.districtId, city: f.city, pincode: f.pincode },
      emergencyContact: { name: f.ecName, mobile: f.ecMobile, relationship: f.ecRelationship },
      consents: { terms: f.terms, privacy: f.privacy, refundPolicy: f.refundPolicy, publicProfile: f.publicProfile, mediaRelease: f.mediaRelease, marketing: f.marketing },
    };
    if (f.category === 'player') body.player = { playingRole: f.playingRole, battingStyle: f.battingStyle, bowlingStyle: f.bowlingStyle, experienceYears: Number(f.experienceYears) };
    if (f.productId) body.kit = { productId: f.productId, ...(f.size ? { size: f.size } : {}), fulfilmentMethod: f.fulfilmentMethod, ...(f.fulfilmentMethod === 'delivery' ? { address: { line1: f.line1, city: f.addrCity, state: f.addrState, pincode: f.addrPincode } } : {}) };
    if (minor) body.guardian = { name: f.gName, mobile: f.gMobile, relationship: f.gRelationship, consentGiven: f.gConsent };
    return api('POST', '/registrations', { body });
  });

  if (!user) return <Page title="Register"><SignInPrompt what="the registration form (sign in with your phone as a player or fan)" /></Page>;
  if (submit.result) {
    const r = submit.result;
    return (
      <Page title="Registration received">
        <Card>
          <Success>Thanks, {r.profile?.fullName}. Your application is {label(r.status?.application)}.</Success>
          {r.allocation?.franchiseId && <p className="text-royal-100">Your district maps to {r.allocation.franchiseName || 'a team'}.</p>}
          {r.note && <p className="mt-2 text-sm text-royal-200">{r.note}</p>}
          <div className="mt-4 flex flex-wrap gap-2"><Link className="btn-primary" to="/account?tab=registrations">{r.kit ? 'Pay for the kit and track it' : 'Track my registration'}</Link></div>
        </Card>
      </Page>
    );
  }
  return (
    <Page title="Register for the season" intro="Players register for district trials; fans and supporters join the community. Your team is worked out from your district.">
      <form className="grid gap-6 lg:grid-cols-3" onSubmit={(e) => { e.preventDefault(); submit.run(); }}>
        <div className="space-y-6 lg:col-span-2">
          <Card title="About you">
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Season"><select className="input" value={f.seasonId} onChange={set('seasonId')} required>{(seasons.data?.items || []).map((s) => <option key={s._id} value={s._id}>{s.name}</option>)}{!seasons.data?.items?.length && <option value="">No season is open for registration</option>}</select></Field>
              <Field label="I am registering as"><select className="input" value={f.category} onChange={set('category')}>{['player', 'fan', 'supporter', 'community'].map((c) => <option key={c} value={c}>{label(c)}</option>)}</select></Field>
              <Field label="Full name"><input className="input" value={f.fullName} onChange={set('fullName')} required /></Field>
              <Field label="Date of birth"><input className="input" type="date" value={f.dateOfBirth} onChange={set('dateOfBirth')} required /></Field>
              <Field label="Gender"><select className="input" value={f.gender} onChange={set('gender')}>{['male', 'female', 'non_binary', 'other', 'prefer_not_to_say'].map((g) => <option key={g} value={g}>{label(g)}</option>)}</select></Field>
              <Field label="Email (optional)"><input className="input" type="email" value={f.email} onChange={set('email')} /></Field>
            </div>
          </Card>
          <Card title="Where you live">
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="State"><select className="input" value={f.stateId} onChange={(e) => setF((x) => ({ ...x, stateId: e.target.value, districtId: '' }))} required><option value="">Choose a state</option>{(states.data?.items || []).map((s) => <option key={s._id} value={s._id}>{s.name}</option>)}</select></Field>
              <Field label="District"><select className="input" value={f.districtId} onChange={set('districtId')} required><option value="">Choose a district</option>{(districts.data?.items || []).map((d) => <option key={d._id} value={d._id}>{d.name}</option>)}</select></Field>
              <Field label="City or town"><input className="input" value={f.city} onChange={set('city')} required /></Field>
              <Field label="PIN code"><input className="input" value={f.pincode} onChange={set('pincode')} required inputMode="numeric" pattern="[1-9][0-9]{5}" /></Field>
            </div>
            {resolved.data && <p className="mt-3 rounded-lg bg-royal-950/40 p-3 text-sm">{resolved.data.status === 'mapped' ? `Your district plays for ${resolved.data.franchiseName || 'a mapped team'}. ${resolved.data.reason || ''}` : 'Your district is not mapped to a team yet; the league allocates one after you register.'}</p>}
          </Card>
          {f.category === 'player' && (
            <Card title="Your cricket">
              <div className="grid gap-3 sm:grid-cols-2">
                <Field label="Playing role"><select className="input" value={f.playingRole} onChange={set('playingRole')}>{['batter', 'bowler', 'all_rounder', 'wicket_keeper'].map((x) => <option key={x} value={x}>{label(x)}</option>)}</select></Field>
                <Field label="Batting"><select className="input" value={f.battingStyle} onChange={set('battingStyle')}><option value="right_hand">Right hand</option><option value="left_hand">Left hand</option></select></Field>
                <Field label="Bowling"><select className="input" value={f.bowlingStyle} onChange={set('bowlingStyle')}>{['none', 'right_arm_fast', 'right_arm_medium', 'left_arm_fast', 'left_arm_medium', 'off_spin', 'leg_spin', 'left_arm_orthodox', 'left_arm_wrist_spin'].map((x) => <option key={x} value={x}>{label(x)}</option>)}</select></Field>
                <Field label="Years of experience"><input className="input" type="number" min="0" max="50" value={f.experienceYears} onChange={set('experienceYears')} /></Field>
              </div>
            </Card>
          )}
          <Card title="Emergency contact">
            <div className="grid gap-3 sm:grid-cols-3">
              <Field label="Name"><input className="input" value={f.ecName} onChange={set('ecName')} required /></Field>
              <Field label="Mobile"><input className="input" value={f.ecMobile} onChange={set('ecMobile')} required /></Field>
              <Field label="Relationship"><input className="input" value={f.ecRelationship} onChange={set('ecRelationship')} required /></Field>
            </div>
          </Card>
          {minor && (
            <Card title="Parent or guardian (under 18)">
              <p className="mb-3 text-sm text-royal-100">We verify a parent or guardian by a code sent to their phone before the application is approved.</p>
              <div className="grid gap-3 sm:grid-cols-3">
                <Field label="Name"><input className="input" value={f.gName} onChange={set('gName')} required /></Field>
                <Field label="Mobile"><input className="input" value={f.gMobile} onChange={set('gMobile')} required /></Field>
                <Field label="Relationship"><input className="input" value={f.gRelationship} onChange={set('gRelationship')} required /></Field>
              </div>
              <label className="mt-3 flex items-start gap-2 text-sm"><input type="checkbox" className="mt-1" checked={f.gConsent} onChange={set('gConsent')} required /> The guardian has agreed to this registration.</label>
            </Card>
          )}
        </div>
        <div className="space-y-6">
          <Card title="Kit package (optional)">
            <Field label="Package"><select className="input" value={f.productId} onChange={set('productId')}><option value="">No kit</option>{(products.data?.items || []).map((p) => <option key={p._id} value={p._id}>{p.name} · {rupees(p.pricePaise)}</option>)}</select></Field>
            {product && (
              <div className="mt-3 space-y-3">
                <p className="text-sm text-royal-100">Includes {(product.inclusions || []).join(', ')}.</p>
                <Field label="Size"><select className="input" value={f.size} onChange={set('size')} required><option value="">Choose</option>{(product.kitVariants || []).map((v) => <option key={v.size} value={v.size} disabled={!v.inStock}>{v.size}{v.inStock ? '' : ' (out of stock)'}</option>)}</select></Field>
                <Field label="Get it by"><select className="input" value={f.fulfilmentMethod} onChange={set('fulfilmentMethod')}><option value="collection">Collection at the hub</option><option value="delivery">Delivery</option></select></Field>
                {f.fulfilmentMethod === 'delivery' && (
                  <>
                    <Field label="Address line"><input className="input" value={f.line1} onChange={set('line1')} required /></Field>
                    <div className="grid grid-cols-2 gap-2"><Field label="City"><input className="input" value={f.addrCity} onChange={set('addrCity')} required /></Field><Field label="State"><input className="input" value={f.addrState} onChange={set('addrState')} required /></Field></div>
                    <Field label="PIN code"><input className="input" value={f.addrPincode} onChange={set('addrPincode')} required /></Field>
                  </>
                )}
              </div>
            )}
          </Card>
          <Card title="Consents">
            <div className="space-y-2 text-sm">
              <label className="flex items-start gap-2"><input type="checkbox" className="mt-1" checked={f.terms} onChange={set('terms')} required /> I accept the <Link to="/policies/terms">terms of use</Link>.</label>
              <label className="flex items-start gap-2"><input type="checkbox" className="mt-1" checked={f.privacy} onChange={set('privacy')} required /> I have read the <Link to="/policies/privacy">privacy policy</Link>.</label>
              {f.productId && <label className="flex items-start gap-2"><input type="checkbox" className="mt-1" checked={f.refundPolicy} onChange={set('refundPolicy')} required /> I accept the <Link to="/policies/refund">refund policy</Link>.</label>}
              <label className="flex items-start gap-2"><input type="checkbox" className="mt-1" checked={f.publicProfile} onChange={set('publicProfile')} /> Show my player profile publicly.</label>
              <label className="flex items-start gap-2"><input type="checkbox" className="mt-1" checked={f.mediaRelease} onChange={set('mediaRelease')} /> The league may use photos and video of me.</label>
              <label className="flex items-start gap-2"><input type="checkbox" className="mt-1" checked={f.marketing} onChange={set('marketing')} /> Send me news and offers.</label>
            </div>
          </Card>
          <ErrorBox error={submit.error} />
          <button type="submit" className="btn-primary w-full py-3 text-base" disabled={submit.busy}>{submit.busy ? 'Submitting…' : 'Submit registration'}</button>
        </div>
      </form>
    </Page>
  );
}
