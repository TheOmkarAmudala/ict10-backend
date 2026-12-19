// The full ICT10 API self-test: walks the league the way people use it (staff sign-in, a season,
// teams, registrations, payments, a real ball-by-ball match, brands and campaigns, media, cases,
// communications and finance) and checks the answer of every API against what it should be.
//
// Every record it creates is tagged "Self-test" plus a run code, so it is easy to tell apart
// from real data. Content that the public site shows (About page, a policy) is written as
// sensible league copy.
//
// signer: optional { checkout(orderId, paymentId), webhook(rawBody) }. Only a test run that
// knows the payment gateway's secret (the local Vitest run) can complete a payment. Against a
// live server the scenario checks that the API refuses an unsigned payment, and that the steps
// which need a paid order refuse cleanly too.

import { createRunner } from './runner.js';

const PASSWORD = 'Selftest-Pass-2026';

const pad = (n, w) => String(n).padStart(w, '0');
const days = (n) => new Date(Date.now() + n * 86400000);
const isoDate = (n) => days(n).toISOString().slice(0, 10);
function at(dayOffset, hour) { const d = days(dayOffset); d.setUTCHours(hour, 0, 0, 0); return d.toISOString(); }
const randDigits = (n) => Array.from({ length: n }, () => Math.floor(Math.random() * 10)).join('');
const mobile = () => `+919${randDigits(9)}`;
const uuid = () => (globalThis.crypto?.randomUUID ? globalThis.crypto.randomUUID() : `00000000-0000-4000-8000-${randDigits(12)}`);
const ZERO = '00000000-0000-4000-8000-000000000000';

export async function runScenario({ base, fetchImpl, onEvent, signer = null, runCode } = {}) {
  const run = runCode || Math.random().toString(36).slice(2, 7).toUpperCase().replace(/[^A-Z0-9]/g, 'X');
  const T = createRunner({ base, fetchImpl, onEvent });
  const { call, json, section } = T;
  const paid = !!signer;
  const ctx = { run, paid };
  let seq = 0;
  const next = () => { seq += 1; return seq; };

  // ---------- helpers -------------------------------------------------------------------------
  async function devLogin(role, name) {
    const r = await json('POST /dev/login', { body: { role, name } });
    return { label: `demo ${role}`, token: r?.token, user: r?.user };
  }

  async function staffLogin(email, password, label) {
    const r = await json('POST /auth/login', { body: { email, password }, label: `Staff sign-in (${label})` });
    if (r?.mfaRequired) {
      const v = await json('POST /auth/mfa/verify', { body: { mfaToken: r.mfaToken, otp: r.devOtp }, label: `MFA code (${label})` });
      return v?.token;
    }
    return r?.token;
  }

  async function createStaff(by, roles, name) {
    const n = next();
    const email = `selftest-${roles[0].replace(/_/g, '-')}-${run.toLowerCase()}-${n}@example.org`;
    const user = await json('POST /admin/users', { as: by, body: { name, email, mobile: mobile(), password: PASSWORD, roles }, expect: 201, label: `Create ${roles.join(', ')} account` });
    const token = await staffLogin(email, PASSWORD, roles[0]);
    return { label: name, token, user, email };
  }

  async function otpUser(accountType, name) {
    const m = mobile();
    const r = await json('POST /auth/otp/request', { body: { mobile: m }, label: `OTP for ${name}` });
    const v = await json('POST /auth/otp/verify', { body: { mobile: m, otp: r?.devOtp, accountType, name }, label: `Sign in ${name}` });
    return { label: name, token: v?.token, user: v?.user, mobile: m };
  }

  async function upload(as, { fileName = 'photo.png', contentType = 'image/png', bytes = 'PNG-SELFTEST', type = 'photo', title } = {}) {
    const r = await json('POST /media/uploads', { as, body: { fileName, contentType, sizeBytes: bytes.length, type, title }, expect: 201, label: `Start upload ${fileName}` });
    if (r?.upload?.url) await call('PUT /media/files/{key}', { url: r.upload.url, raw: bytes, contentType, label: `Upload bytes for ${fileName}` });
    return r?.asset?._id;
  }

  function regBody(w, { name, dob = '1998-05-10', category = 'player', districtId, kit, extra = {} }) {
    const body = {
      seasonId: w.season._id, category,
      profile: { fullName: name, dateOfBirth: dob, gender: 'male', email: `${name.toLowerCase().replace(/[^a-z0-9]+/g, '.')}.${run.toLowerCase()}@example.org` },
      location: { stateId: w.state._id, districtId: districtId || w.d1._id, city: 'Hyderabad', pincode: '500001' },
      emergencyContact: { name: 'Next Of Kin', mobile: '+919000000001', relationship: 'parent' },
      consents: { terms: true, privacy: true, refundPolicy: true, publicProfile: true, mediaRelease: true },
      ...extra,
    };
    if (category === 'player') body.player = { playingRole: 'all_rounder', battingStyle: 'right_hand', bowlingStyle: 'right_arm_medium', experienceYears: 4 };
    if (kit) body.kit = kit;
    return body;
  }

  const w = { players: { A: [], B: [] } };

  // ---------- 1. platform, sign-in and accounts ----------------------------------------------
  await section('Platform and sign-in', async () => {
    await call('GET /health');
    await call('GET /auth/me', { expect: 401, label: 'Guests are refused' });
    w.root = await devLogin('super_admin', 'Self-test super admin');
    await call('POST /dev/seed', { as: w.root, expect: [200, 201] });
    w.admin = await createStaff(w.root, ['admin'], `League admin ${run}`);
    w.admin2 = await devLogin('admin', 'Demo second admin');
    w.finance = await createStaff(w.root, ['finance'], `Finance desk ${run}`);
    w.finance2 = await devLogin('finance', 'Demo finance approver');
    w.media = await createStaff(w.admin, ['media'], `Media editor ${run}`);
    w.media2 = await devLogin('media', 'Demo media reviewer');
    w.medical = await createStaff(w.admin, ['medical'], `Team doctor ${run}`);
    w.umpire = await createStaff(w.admin, ['umpire'], `Umpire One ${run}`);
    w.umpire2 = await createStaff(w.admin, ['umpire'], `Umpire Two ${run}`);
    w.umpire3 = await createStaff(w.admin, ['umpire'], `Umpire Three ${run}`);
    w.scorer = await createStaff(w.admin, ['scorer'], `Scorer ${run}`);
    w.ownerA = await createStaff(w.admin, ['franchise_owner'], `Owner A ${run}`);
    w.ownerB = await createStaff(w.admin, ['franchise_owner'], `Owner B ${run}`);
    w.manager = await createStaff(w.admin, ['team_manager'], `Team manager ${run}`);
    w.brandOwner = await createStaff(w.root, ['brand'], `Brand owner ${run}`);
    w.brandMate = await createStaff(w.root, ['brand'], `Brand colleague ${run}`);
    w.fan = await otpUser('fan', `Self-test Fan ${run}`);
    await call('GET /auth/me', { as: w.fan });
    await call('PATCH /auth/me', { as: w.fan, body: { name: `Self-test Fan ${run}`, preferredLanguage: 'en' } });
    await call('GET /admin/users', { as: w.fan, expect: 403, label: 'Fans cannot open admin pages' });
    await call('GET /admin/users', { as: w.admin, q: { role: 'umpire', q: run, limit: 20 } });
    await call('PATCH /admin/users/{id}', { as: w.admin, p: { id: w.umpire3.user?._id }, body: { name: `Umpire Three ${run} (renamed)` } });
    await call('GET /admin/users/{id}/login-history', { as: w.admin, p: { id: w.umpire.user?._id } });
  });

  // ---------- 2. league set-up ----------------------------------------------------------------
  await section('Seasons, geography, teams and packages', async () => {
    const A = w.admin;
    w.state = await json('POST /admin/geo/states', { as: A, body: { name: `Telangana (self-test ${run})`, code: `TS-${run}` }, expect: 201 });
    w.d1 = await json('POST /admin/geo/districts', { as: A, body: { stateId: w.state?._id, name: 'Hyderabad', code: `HYD-${run}` }, expect: 201 });
    w.d2 = await json('POST /admin/geo/districts', { as: A, body: { stateId: w.state?._id, name: 'Warangal', code: `WGL-${run}` }, expect: 201 });
    await call('POST /admin/geo/districts/import', { as: A, body: { stateId: w.state?._id, districts: [{ name: 'Nalgonda', code: `NLG-${run}` }] } });
    w.hub1 = await json('POST /admin/geo/hubs', { as: A, body: { name: `Central Hub ${run}`, code: `CEN-${run}`, stateId: w.state?._id, districtIds: [w.d1?._id] }, expect: 201 });
    w.hub2 = await json('POST /admin/geo/hubs', { as: A, body: { name: `North Hub ${run}`, code: `NOR-${run}`, stateId: w.state?._id, districtIds: [w.d2?._id] }, expect: 201 });
    w.season = await json('POST /admin/seasons', { as: A, body: { name: `ICL T10 Self-test ${run}`, code: `T${run}`, startDate: isoDate(-30), endDate: isoDate(90), teamCount: 2, squadMin: 11, squadMax: 18, eligibility: { minAge: 12, maxAge: 45 } }, expect: 201 });
    await call('PATCH /admin/seasons/{id}', { as: A, p: { id: w.season?._id }, body: { status: 'registration_open' } });
    await call('GET /seasons');
    await call('GET /seasons/{id}', { p: { id: w.season?._id } });
    const rv = await json('POST /admin/seasons/{id}/rule-versions', { as: A, p: { id: w.season?._id }, body: { rules: { playersPerSide: 3, oversPerInnings: 1, maxOversPerBowler: 1 }, notes: 'Self-test short format' }, expect: 201 });
    await call('POST /admin/seasons/{id}/rule-versions/{versionId}/approve', { as: A, p: { id: w.season?._id, versionId: rv?._id }, expect: 403, label: 'Only a super admin approves rules' });
    await call('POST /admin/seasons/{id}/rule-versions/{versionId}/approve', { as: w.root, p: { id: w.season?._id, versionId: rv?._id } });
    await call('GET /admin/seasons/{id}/rule-versions', { as: A, p: { id: w.season?._id } });
    await call('GET /seasons/{id}/rules', { p: { id: w.season?._id } });
    w.venue = await json('POST /admin/venues', { as: A, body: { name: `Gymkhana Ground ${run}`, city: 'Hyderabad', districtId: w.d1?._id, capacity: 5000, floodlights: true }, expect: 201 });
    w.venue2 = await json('POST /admin/venues', { as: A, body: { name: `Hanamkonda Stadium ${run}`, city: 'Warangal', districtId: w.d2?._id }, expect: 201 });
    await call('PATCH /admin/venues/{id}', { as: A, p: { id: w.venue2?._id }, body: { capacity: 8000 } });
    await call('GET /venues');
    w.teamA = await json('POST /admin/franchises', { as: A, body: { name: `Hyderabad Hawks ${run}`, code: `HH${run}`, region: 'Central', seasonIds: [w.season?._id], status: 'active' }, expect: 201 });
    w.teamB = await json('POST /admin/franchises', { as: A, body: { name: `Warangal Warriors ${run}`, code: `WW${run}`, region: 'North', seasonIds: [w.season?._id], status: 'active' }, expect: 201 });
    await call('PATCH /admin/franchises/{id}', { as: A, p: { id: w.teamA?._id }, body: { primaryColour: '#1D4ED8', about: 'Self-test team from Hyderabad' } });
    for (const [d, hub, team] of [[w.d1, w.hub1, w.teamA], [w.d2, w.hub2, w.teamB]]) {
      const m = await json('POST /admin/geo/mappings', { as: A, body: { seasonId: w.season?._id, districtId: d?._id, hubId: hub?._id, franchiseId: team?._id, effectiveFrom: isoDate(-60), reason: 'Self-test territory plan' }, expect: 201 });
      if (team === w.teamA) await call('POST /admin/geo/mappings/{id}/decision', { as: A, p: { id: m?._id }, body: { decision: 'approve' }, expect: 403, label: 'The proposer cannot approve their own mapping' });
      await call('POST /admin/geo/mappings/{id}/decision', { as: w.root, p: { id: m?._id }, body: { decision: 'approve', reason: 'Checked' } });
      if (team === w.teamB) await call('PATCH /admin/geo/mappings/{id}', { as: A, p: { id: m?._id }, body: { priority: 2, reason: 'Self-test priority' } });
    }
    await call('GET /admin/geo/mappings', { as: A, q: { seasonId: w.season?._id } });
    await call('GET /geo/states');
    await call('GET /geo/districts', { q: { stateId: w.state?._id } });
    await call('GET /geo/hubs', { q: { stateId: w.state?._id } });
    await call('GET /geo/resolve', { q: { seasonId: w.season?._id, districtId: w.d1?._id } });
    await call('GET /franchises', { q: { seasonId: w.season?._id } });
    await call('GET /franchises/{id}', { p: { id: w.teamA?._id } });
    w.product = await json('POST /admin/products', { as: A, body: { sku: `KIT-${run}`, name: `Player registration and kit (self-test ${run})`, seasonId: w.season?._id, pricePaise: 299900, gstRatePercent: 18, priceIncludesGst: true, inclusions: ['Jersey', 'Cap', 'Trial entry'], kitVariants: [{ size: 'M', stock: 50 }, { size: 'L', stock: 20 }], eligibleCategories: ['player', 'fan'], active: true }, expect: 201 });
    await call('PATCH /admin/products/{id}', { as: A, p: { id: w.product?._id }, body: { inclusions: ['Jersey', 'Cap', 'Trial entry', 'Kit bag'] } });
    await call('POST /admin/products/{id}/stock', { as: A, p: { id: w.product?._id }, body: { size: 'M', delta: 5, reason: 'Delivery from supplier' } });
    await call('GET /products', { q: { seasonId: w.season?._id } });
    await call('POST /admin/franchises/{id}/staff', { as: A, p: { id: w.teamA?._id }, body: { userId: w.ownerA.user?._id, staffRole: 'franchise_owner' } });
    await call('POST /admin/franchises/{id}/staff', { as: A, p: { id: w.teamB?._id }, body: { userId: w.ownerB.user?._id, staffRole: 'franchise_owner' } });
    await call('POST /admin/franchises/{id}/staff', { as: A, p: { id: w.teamA?._id }, body: { userId: w.manager.user?._id, staffRole: 'team_manager' } });
    w.manager.token = await staffLogin(w.manager.email, PASSWORD, 'team manager again');
    await call('PUT /admin/seasons/{id}/format', { as: A, p: { id: w.season?._id }, body: { type: 'league', legs: 1 } });
    await call('GET /seasons/{id}/format', { p: { id: w.season?._id } });
    await call('POST /admin/seasons/{id}/fixtures/generate', { as: A, p: { id: w.season?._id }, body: { startDate: isoDate(40), venueIds: [w.venue?._id], legs: 1 }, label: 'Preview a generated schedule' });
  });

  // ---------- 3. registrations, squads and medical -------------------------------------------
  await section('Registrations, squads and medical', async () => {
    const A = w.admin;
    for (const [key, team, owner, district] of [['A', w.teamA, w.ownerA, w.d1], ['B', w.teamB, w.ownerB, w.d2]]) {
      for (let i = 0; i < 3; i += 1) {
        const name = `Player ${key}${i + 1} Selftest`;
        // eslint-disable-next-line no-await-in-loop
        const u = await otpUser('player', name);
        // eslint-disable-next-line no-await-in-loop
        const reg = await json('POST /registrations', { as: u, body: regBody(w, { name, districtId: district?._id }), expect: 201 });
        // eslint-disable-next-line no-await-in-loop
        await call('POST /admin/registrations/{id}/review', { as: A, p: { id: reg?._id }, body: { action: 'approve' } });
        // eslint-disable-next-line no-await-in-loop
        const rq = await json('POST /franchise/{franchiseId}/squad-requests', { as: owner, p: { franchiseId: team?._id }, body: { seasonId: w.season?._id, type: 'add', registrationId: reg?._id, jerseyNumber: i + 1, reason: 'Trial selection' }, expect: 201 });
        if (key === 'A' && i === 0) {
          // eslint-disable-next-line no-await-in-loop
          await call('GET /admin/squad-requests', { as: A, q: { status: 'pending', franchiseId: team?._id } });
        }
        // eslint-disable-next-line no-await-in-loop
        await call('POST /admin/squad-requests/{id}/decision', { as: A, p: { id: rq?._id }, body: { decision: 'approve' } });
        w.players[key].push({ ...u, registration: reg });
      }
    }
    const pa = (i) => w.players.A[i]?.registration?._id;
    w.buyer = await otpUser('player', `Kit Buyer ${run}`);
    const kit = { productId: w.product?._id, size: 'M', fulfilmentMethod: 'delivery', address: { line1: '2 Lake Road', city: 'Hyderabad', state: 'Telangana', pincode: '500001' } };
    w.buyerReg = await json('POST /registrations', { as: w.buyer, body: regBody(w, { name: `Kit Buyer ${run}`, kit }), expect: 201 });
    await call('GET /registrations/me', { as: w.buyer });
    await call('GET /registrations/{id}', { as: w.buyer, p: { id: w.buyerReg?._id } });
    await call('GET /registrations/{id}', { as: w.fan, p: { id: w.buyerReg?._id }, expect: 404, label: 'Others cannot read my registration' });
    await call('PATCH /registrations/{id}', { as: w.buyer, p: { id: w.buyerReg?._id }, body: { player: { experienceYears: 6 }, accessibilityNeeds: 'None' } });
    await call('GET /admin/registrations/{id}/duplicates', { as: A, p: { id: w.buyerReg?._id } });
    await call('POST /admin/registrations/{id}/duplicates/resolve', { as: A, p: { id: w.buyerReg?._id }, body: { decision: 'not_duplicate', reason: 'Self-test: checked, one person' } });
    const corr = await json('POST /registrations/{id}/mapping-corrections', { as: w.buyer, p: { id: w.buyerReg?._id }, body: { requestedFranchiseId: w.teamB?._id, reason: 'I moved to Warangal', evidenceUrls: ['https://example.org/bill.pdf'] }, expect: 201 });
    await call('GET /admin/mapping-corrections', { as: A, q: { status: 'pending' } });
    await call('POST /admin/mapping-corrections/{id}/decision', { as: A, p: { id: corr?._id }, body: { decision: 'reject', reason: 'Self-test: no proof of address' } });
    await call('GET /admin/registrations', { as: A, q: { seasonId: w.season?._id, category: 'player' } });
    await call('GET /admin/registrations/export', { as: A, q: { seasonId: w.season?._id } });
    await call('POST /admin/registrations/{id}/review', { as: A, p: { id: w.buyerReg?._id }, body: { action: 'approve' } });
    await call('POST /admin/registrations/{id}/allocate', { as: A, p: { id: w.buyerReg?._id }, body: { hubId: w.hub1?._id, franchiseId: w.teamA?._id, reason: 'Lives on the border' } });
    await call('PATCH /admin/registrations/{id}/sporting-status', { as: A, p: { id: w.buyerReg?._id }, body: { sporting: 'trial_invited', season: 'active', reason: 'Trials on Sunday' } });
    await call('POST /registrations', { as: w.umpire, body: regBody(w, { name: 'Umpire Trying' }), expect: 403, label: 'Staff cannot register as players' });

    // A minor, who needs verified guardian consent before approval.
    w.kid = await otpUser('player', `Junior Selftest ${run}`);
    const kb = regBody(w, { name: `Junior Selftest ${run}`, dob: isoDate(-15 * 365) });
    kb.guardian = { name: 'Parent Person', mobile: mobile(), relationship: 'mother', consentGiven: true };
    w.kidReg = await json('POST /registrations', { as: w.kid, body: kb, expect: 201 });
    const go = await json('POST /registrations/{id}/guardian-consent/request-otp', { as: w.kid, p: { id: w.kidReg?._id } });
    await call('POST /registrations/{id}/guardian-consent/verify', { as: w.kid, p: { id: w.kidReg?._id }, body: { otp: go?.devOtp, allowPublicProfile: true, allowMediaRelease: false } });

    await call('GET /players', { q: { seasonId: w.season?._id, franchiseId: w.teamA?._id } });
    await call('GET /players/{id}', { p: { id: pa(0) } });
    await call('GET /franchise/{franchiseId}/squad', { as: w.ownerA, p: { franchiseId: w.teamA?._id }, q: { seasonId: w.season?._id } });
    await call('GET /franchise/{franchiseId}/dashboard', { as: w.ownerA, p: { franchiseId: w.teamA?._id }, q: { seasonId: w.season?._id } });
    await call('GET /franchise/{franchiseId}/dashboard', { as: w.ownerA, p: { franchiseId: w.teamB?._id }, q: { seasonId: w.season?._id }, expect: 403, label: 'Owners only see their own team' });
    const inj = await json('POST /medical/injuries', { as: w.medical, body: { registrationId: pa(2), seasonId: w.season?._id, injuryDate: isoDate(-1), bodyArea: 'Hamstring', clinicalNotes: 'Grade 1 strain (self-test)' }, expect: 201 });
    await call('GET /medical/injuries', { as: w.medical, q: { franchiseId: w.teamA?._id } });
    await call('PATCH /medical/injuries/{id}', { as: w.medical, p: { id: inj?._id }, body: { fitnessClearance: 'cleared', returnToPlayStage: 6, status: 'closed' } });
    await call('PUT /franchise/{franchiseId}/players/{registrationId}/availability', { as: w.ownerA, p: { franchiseId: w.teamA?._id, registrationId: pa(2) }, body: { seasonId: w.season?._id, available: true, note: 'Cleared to play' } });
  });

  // ---------- 4. payments, orders and kit -----------------------------------------------------
  await section('Payments, orders and kit', async () => {
    const co = await json('POST /registrations/{id}/checkout', { as: w.buyer, p: { id: w.buyerReg?._id }, h: { 'Idempotency-Key': `selftest-${run}-1` }, expect: 201 });
    w.orderId = co?.order?._id;
    const gwOrder = co?.checkout?.gatewayOrderId;
    await call('POST /payments/verify', { as: w.buyer, body: { gatewayOrderId: gwOrder, gatewayPaymentId: 'pay_selftest_bad', signature: 'a'.repeat(64) }, expect: 400, label: 'A forged payment signature is refused' });
    w.payId = `pay_selftest_${run.toLowerCase()}`;
    if (paid) {
      await call('POST /payments/verify', { as: w.buyer, body: { gatewayOrderId: gwOrder, gatewayPaymentId: w.payId, signature: signer.checkout(gwOrder, w.payId) }, label: 'Signed payment callback confirms the order' });
      const raw = JSON.stringify({ id: `evt_${run}_dup`, event: 'payment.captured', payload: { payment: { id: `${w.payId}_dup`, orderId: gwOrder, amount: 299900 } } });
      await call('POST /payments/webhook', { raw, contentType: 'application/json', h: { 'X-Gateway-Signature': signer.webhook(raw) }, label: 'Signed webhook for a duplicate payment' });
    } else {
      const raw = JSON.stringify({ id: `evt_${run}`, event: 'payment.captured', payload: { payment: { id: w.payId, orderId: gwOrder, amount: 299900 } } });
      await call('POST /payments/webhook', { raw, contentType: 'application/json', h: { 'X-Gateway-Signature': 'not-a-real-signature' }, expect: 401, label: 'An unsigned gateway webhook is refused' });
    }
    await call('GET /orders/me', { as: w.buyer });
    await call('GET /orders/{id}', { as: w.buyer, p: { id: w.orderId } });
    await call('GET /orders/{id}', { as: w.finance, p: { id: w.orderId } });
    await call('GET /orders/{id}/receipt', { as: w.buyer, p: { id: w.orderId }, expect: paid ? 200 : 422, label: paid ? '' : 'No receipt until the order is paid' });
    await call('PATCH /admin/orders/{id}/fulfilment', { as: w.admin, p: { id: w.orderId }, body: { status: 'packed' }, expect: paid ? 200 : '4xx', label: paid ? 'Pack the kit' : 'Unpaid kit cannot be packed' });
    if (paid) {
      await call('PATCH /admin/orders/{id}/fulfilment', { as: w.admin, p: { id: w.orderId }, body: { status: 'dispatched', courier: 'BlueDart', trackingNumber: `BD${run}` }, label: 'Dispatch with tracking' });
      await call('PATCH /admin/orders/{id}/fulfilment', { as: w.admin, p: { id: w.orderId }, body: { status: 'delivered', proofOfDelivery: 'Signed by player' }, label: 'Delivered' });
    }
    await call('POST /orders/{id}/exchange-request', { as: w.buyer, p: { id: w.orderId }, body: { newSize: 'L', reason: 'Too small' }, expect: paid ? 200 : '4xx', label: paid ? '' : 'No exchange before delivery' });
    const rf = await json('POST /admin/orders/{id}/refunds', { as: w.admin, p: { id: w.orderId }, body: { amountPaise: 11800, reason: 'Goodwill (self-test)' }, expect: paid ? 201 : '4xx', label: paid ? '' : 'No refund on an unpaid order' });
    const refunds = await json('GET /admin/refunds', { as: w.finance, q: { status: 'pending_approval' } });
    const pendingRefund = (refunds?.items || []).find((r) => r.orderId === w.orderId) || null;
    await call('POST /admin/refunds/{id}/decision', { as: w.finance, p: { id: pendingRefund?._id || ZERO }, body: { decision: 'approve' }, expect: pendingRefund ? 200 : 404, label: pendingRefund ? 'Approve the duplicate-payment refund' : 'No refund awaits approval (needs a paid order)' });
    await call('GET /admin/orders', { as: w.finance, q: { seasonId: w.season?._id } });
    await call('GET /admin/finance/summary', { as: w.finance, q: { seasonId: w.season?._id } });
    const rec = await json('GET /admin/finance/reconciliation', { as: w.finance, q: { status: 'open' } });
    const ex = (rec?.exceptions || []).find((e) => e.orderId === w.orderId) || (rec?.exceptions || [])[0];
    await call('POST /admin/finance/reconciliation/{id}/resolve', { as: w.finance, p: { id: ex?._id }, body: { note: 'Self-test: forged callback checked' } });
    await call('GET /admin/finance/reconciliation/export', { as: w.finance, q: { status: 'open' } });
    await call('POST /admin/finance/credit-notes', { as: w.finance, p: {}, body: { refundId: rf?._id || ZERO, note: 'Goodwill' }, expect: paid ? 201 : 404, label: paid ? '' : 'No processed refund to credit (needs a paid order)' });
    await call('GET /admin/finance/credit-notes', { as: w.finance });
    await call('GET /admin/finance/invoices', { as: w.finance, q: { seasonId: w.season?._id } });
    await call('POST /admin/finance/settlements/import', { as: w.finance, body: { settlementId: `setl_${run}`, settledOn: isoDate(0), utr: `UTR${run}1`, rows: [{ paymentId: paid ? w.payId : `pay_unknown_${run}`, grossPaise: 299900, feePaise: 5998, taxOnFeePaise: 1080 }] }, expect: 201 });
    await call('GET /admin/finance/settlements', { as: w.finance });
    const dsp = await json('POST /admin/finance/disputes', { as: w.finance, body: { orderId: w.orderId, gatewayDisputeId: `disp_${run}`, amountPaise: 299900, reason: 'Not recognised (self-test)', respondBy: isoDate(7) }, expect: 201 });
    await call('PATCH /admin/finance/disputes/{id}', { as: w.finance, p: { id: dsp?._id || ZERO }, body: { status: 'under_review' } });
    await call('GET /admin/finance/disputes', { as: w.finance });
    const po = await json('POST /admin/finance/payouts', { as: w.finance, body: { payeeType: 'vendor', payeeId: uuid(), amountPaise: 150000, purpose: 'Ground hire (self-test)', reference: `INV-${run}` }, expect: 201 });
    await call('POST /admin/finance/payouts/{id}/decision', { as: w.finance, p: { id: po?._id }, body: { decision: 'approve' }, expect: 403, label: 'The maker cannot approve their own payout' });
    await call('POST /admin/finance/payouts/{id}/decision', { as: w.finance2, p: { id: po?._id }, body: { decision: 'approve' } });
    await call('POST /admin/finance/payouts/{id}/mark-paid', { as: w.finance, p: { id: po?._id }, body: { utr: `UTR${run}22`, paidOn: isoDate(0) } });
    await call('GET /admin/finance/payouts', { as: w.finance });
    const adj = await json('POST /admin/finance/adjustments', { as: w.finance, body: { orderId: w.orderId, amountPaise: -1080, category: 'gateway_fee', reason: 'GST on fee (self-test)' }, expect: 201 });
    await call('POST /admin/finance/adjustments/{id}/decision', { as: w.finance2, p: { id: adj?._id }, body: { decision: 'approve' } });
    await call('GET /admin/finance/adjustments', { as: w.finance });
  });

  // ---------- 5. fixtures, officials and a real match -----------------------------------------
  await section('Fixtures, officials and a live match', async () => {
    const A = w.admin;
    const pa = (i) => w.players.A[i]?.registration?._id;
    const pb = (i) => w.players.B[i]?.registration?._id;
    const hour = 4 + Math.floor(Math.random() * 10);
    w.f1 = await json('POST /admin/fixtures', { as: A, body: { seasonId: w.season?._id, teamAId: w.teamA?._id, teamBId: w.teamB?._id, venueId: w.venue?._id, startTime: at(5, hour) }, expect: 201 });
    w.f2 = await json('POST /admin/fixtures', { as: A, body: { seasonId: w.season?._id, teamAId: w.teamB?._id, teamBId: w.teamA?._id, venueId: w.venue2?._id, startTime: at(12, hour), status: 'draft' }, expect: 201 });
    await call('PATCH /admin/fixtures/{id}', { as: A, p: { id: w.f2?._id }, body: { status: 'scheduled', reason: 'Published' } });
    await call('PATCH /admin/fixtures/{id}', { as: A, p: { id: w.f1?._id }, body: { broadcast: { status: 'planned', streamUrl: 'https://stream.example.org/selftest' }, reason: 'Stream booked' } });
    await call('POST /officials/me/conflicts', { as: w.umpire2, body: { franchiseId: w.teamA?._id, relationship: 'Brother plays for the team' }, expect: 201 });
    await call('GET /officials/me/conflicts', { as: w.umpire2 });
    await call('GET /officials/me/availability', { as: w.umpire2 });
    await call('PUT /officials/me/availability', { as: w.umpire2, body: { unavailableDates: [isoDate(60)], notes: 'Family function' } });
    await call('POST /admin/fixtures/{id}/officials', { as: A, p: { id: w.f1?._id }, body: { userId: w.umpire2.user?._id, role: 'on_field_umpire' }, expect: 409, label: 'A declared conflict of interest blocks the assignment' });
    await call('POST /admin/fixtures/{id}/officials', { as: A, p: { id: w.f1?._id }, body: { userId: w.umpire.user?._id, role: 'on_field_umpire' } });
    await call('POST /admin/fixtures/{id}/officials', { as: A, p: { id: w.f1?._id }, body: { userId: w.scorer.user?._id, role: 'scorer' } });
    await call('POST /admin/fixtures/{id}/officials', { as: A, p: { id: w.f1?._id }, body: { userId: w.umpire3.user?._id, role: 'third_umpire' } });
    await call('DELETE /admin/fixtures/{id}/officials/{userId}', { as: A, p: { id: w.f1?._id, userId: w.umpire3.user?._id }, q: { reason: 'Swapped (self-test)' } });
    await call('GET /officials/assignments/me', { as: w.umpire, q: { upcoming: true } });
    await call('POST /officials/assignments/{fixtureId}/acknowledge', { as: w.umpire, p: { fixtureId: w.f1?._id } });
    await call('POST /officials/assignments/{fixtureId}/checklist', { as: w.umpire, p: { fixtureId: w.f1?._id }, body: { groundFit: true, equipmentOk: true, teamSheetsChecked: true, weather: 'Clear' }, expect: 201 });
    await call('GET /admin/officials', { as: A });
    await call('POST /fixtures/{id}/team-sheets', { as: w.ownerA, p: { id: w.f1?._id }, body: { franchiseId: w.teamA?._id, playingXI: [pa(0), pa(1), pa(2)], captainId: pa(0), wicketKeeperId: pa(1) } });
    await call('POST /fixtures/{id}/team-sheets', { as: w.ownerB, p: { id: w.f1?._id }, body: { franchiseId: w.teamB?._id, playingXI: [pb(0), pb(1), pb(2)], captainId: pb(0), wicketKeeperId: pb(1) } });
    await call('GET /fixtures/{id}/team-sheets', { p: { id: w.f1?._id } });
    await call('POST /fixtures/{id}/team-sheets/{franchiseId}/verify', { as: w.umpire, p: { id: w.f1?._id, franchiseId: w.teamA?._id } });
    await call('POST /fixtures/{id}/team-sheets/{franchiseId}/verify', { as: w.umpire, p: { id: w.f1?._id, franchiseId: w.teamB?._id } });
    await call('POST /fixtures/{id}/toss', { as: w.umpire, p: { id: w.f1?._id }, body: { winnerId: w.teamB?._id, decision: 'bowl' } });
    const ball = (innings, batterId, nonStrikerId, bowlerId, runsOffBat, more = {}) => call('POST /fixtures/{id}/balls', { as: w.scorer, p: { id: w.f1?._id }, body: { innings, batterId, nonStrikerId, bowlerId, runsOffBat, ...more }, expect: 201, label: `Innings ${innings}: ${runsOffBat} run(s)${more.wicket ? ', wicket' : ''}` });
    await call('POST /fixtures/{id}/balls', { as: w.umpire, p: { id: w.f1?._id }, body: { innings: 1, batterId: pa(0), nonStrikerId: pa(1), bowlerId: pb(0), runsOffBat: 1 }, expect: 403, label: 'Only the assigned scorer records deliveries' });
    await ball(1, pa(0), pa(1), pb(0), 4, { commentary: 'Driven through cover for four' });
    await ball(1, pa(0), pa(1), pb(0), 1);
    await ball(1, pa(1), pa(0), pb(0), 0, { wicket: { kind: 'caught', playerOutId: pa(1), fielderId: pb(1) } });
    await ball(1, pa(2), pa(0), pb(0), 2);
    await ball(1, pa(2), pa(0), pb(0), 1);
    await ball(1, pa(0), pa(2), pb(0), 0);
    await call('POST /fixtures/{id}/balls/undo', { as: w.scorer, p: { id: w.f1?._id }, body: { reason: 'Self-test: undo the last ball' } });
    await ball(1, pa(0), pa(2), pb(0), 0);
    await ball(2, pb(0), pb(1), pa(0), 6);
    await ball(2, pb(0), pb(1), pa(0), 1);
    await ball(2, pb(1), pb(0), pa(0), 2);
    await call('GET /fixtures/{id}/live', { p: { id: w.f1?._id }, sse: true, label: 'Live score stream sends the scoreboard' });
    await call('GET /fixtures/{id}/balls', { p: { id: w.f1?._id }, q: { includeVoided: true } });
    await call('GET /fixtures/{id}/scorecard', { p: { id: w.f1?._id } });
    await call('GET /fixtures/{id}/scorecard/export', { p: { id: w.f1?._id } });
    await call('GET /fixtures/{id}/scorecard/pdf', { p: { id: w.f1?._id } });
    await call('POST /fixtures/{id}/result', { as: w.scorer, p: { id: w.f1?._id }, body: { playerOfMatchId: pb(0), notes: 'Clean match (self-test)' } });
    await call('POST /admin/fixtures/{id}/finalise', { as: A, p: { id: w.f1?._id }, body: { decision: 'approve' } });
    const c1 = await json('POST /fixtures/{id}/corrections', { as: w.scorer, p: { id: w.f1?._id }, body: { seq: 2, reason: 'Self-test: check the second ball', changes: { runsOffBat: 2 } }, expect: 201 });
    await call('GET /admin/score-corrections', { as: A, q: { fixtureId: w.f1?._id } });
    await call('POST /admin/score-corrections/{id}/decision', { as: A, p: { id: c1?._id }, body: { decision: 'reject', reason: 'Self-test: replay shows one run' } });
    await call('GET /seasons/{id}/points-table', { p: { id: w.season?._id } });
    await call('GET /seasons/{id}/points-table/history', { p: { id: w.season?._id } });
    await call('GET /seasons/{id}/leaderboards', { p: { id: w.season?._id } });
    await call('GET /seasons/{id}/team-stats', { p: { id: w.season?._id } });
    await call('GET /seasons/{id}/player-stats', { p: { id: w.season?._id } });
    await call('GET /fixtures', { q: { seasonId: w.season?._id } });
    await call('GET /fixtures/{id}', { p: { id: w.f1?._id } });
    await call('GET /fixtures/export', { q: { seasonId: w.season?._id } });
    await call('POST /fixtures/{id}/incidents', { as: w.umpire, p: { id: w.f1?._id }, body: { type: 'code_of_conduct', severity: 'low', involvedFranchiseId: w.teamA?._id, involvedPlayerIds: [pa(0)], description: 'Self-test: dissent at a decision', over: '0.3' }, expect: 201 });
    await call('GET /admin/incidents', { as: A, q: { fixtureId: w.f1?._id } });
    await call('POST /admin/officials/{userId}/evaluations', { as: A, p: { userId: w.umpire.user?._id }, body: { fixtureId: w.f1?._id, scores: { decisionAccuracy: 4, communication: 5 }, summary: 'Calm and accurate' }, expect: 201 });
    await call('GET /admin/officials/{userId}/evaluations', { as: A, p: { userId: w.umpire.user?._id } });
    await call('GET /officials/me/evaluations', { as: w.umpire });
    await call('PUT /admin/fixtures/{id}/report', { as: w.media, p: { id: w.f1?._id }, body: { headline: 'Warriors chase it down in a thriller', body: 'Player B1 struck a six first ball and the Warriors chased the target with two balls to spare (self-test report).', highlights: ['Six off the first ball'], status: 'published' }, expect: [200, 201] });
    await call('GET /fixtures/{id}/report', { p: { id: w.f1?._id } });
    await call('GET /seasons/{id}/reports', { p: { id: w.season?._id } });
    const key = await json('POST /admin/partner-keys', { as: A, body: { name: `Self-test partner ${run}`, scopes: ['fixtures', 'scores', 'standings', 'players'], ratePerMinute: 30 }, expect: 201 });
    await call('GET /admin/partner-keys', { as: A });
    await call('GET /partner/v1/fixtures', { expect: 401, label: 'Partner API needs a key' });
    await call('GET /partner/v1/fixtures', { apiKey: key?.apiKey, q: { seasonId: w.season?._id } });
    await call('GET /partner/v1/fixtures/{id}/scorecard', { apiKey: key?.apiKey, p: { id: w.f1?._id } });
    await call('GET /partner/v1/seasons/{id}/standings', { apiKey: key?.apiKey, p: { id: w.season?._id } });
    await call('GET /partner/v1/seasons/{id}/player-stats', { apiKey: key?.apiKey, p: { id: w.season?._id } });
    await call('POST /admin/partner-keys/{id}/revoke', { as: A, p: { id: key?._id }, body: { reason: 'Self-test finished' } });
    await call('GET /partner/v1/fixtures', { apiKey: key?.apiKey, expect: 401, label: 'A revoked key stops working' });
  });

  // ---------- 6. officials' own area --------------------------------------------------------
  await section('Officials: profile, bank details, fees and training', async () => {
    const U = w.umpire;
    await call('GET /officials/me/profile', { as: U });
    await call('PUT /officials/me/profile', { as: U, body: { bio: 'Level 1 umpire (self-test)', languages: ['Telugu', 'Hindi'], experienceYears: 6, homeDistrictId: w.d1?._id } });
    const bank = await json('PUT /officials/me/bank-details', { as: U, body: { accountName: 'Self Test', accountNumber: '123456789012', ifsc: 'SBIN0001234', upiId: 'selftest@okhdfc' }, expect: 202 });
    await call('GET /officials/me/bank-details', { as: U });
    await call('GET /admin/officials/bank-changes', { as: w.finance });
    await call('POST /admin/officials/bank-changes/{id}/decision', { as: w.finance, p: { id: bank?._id }, body: { decision: 'approve' } });
    await call('PUT /admin/officials/fees', { as: w.finance, body: { seasonId: w.season?._id, role: 'on_field_umpire', amountPaise: 300000, travelAllowancePaise: 50000 } });
    await call('GET /admin/officials/fees', { as: w.admin, q: { seasonId: w.season?._id } });
    const po = await json('POST /admin/finance/payouts', { as: w.finance, body: { payeeType: 'official', payeeId: U.user?._id, amountPaise: 350000, purpose: 'Match fee (self-test)', fixtureIds: [w.f1?._id] }, expect: 201, label: 'Match fee payout for the umpire' });
    await call('POST /admin/finance/payouts/{id}/decision', { as: w.admin, p: { id: po?._id }, body: { decision: 'reject', reason: 'Self-test: not due yet' } });
    await call('GET /officials/me/payments', { as: U });
    await call('POST /admin/officials/training', { as: w.admin, body: { userId: U.user?._id, course: 'Laws of T10', completedAt: isoDate(-5), validUntil: isoDate(300), score: 88 }, expect: 201 });
    await call('GET /officials/me/training', { as: U });
    await call('GET /officials/me/dashboard', { as: U });
    await call('GET /officials/me/dashboard', { as: w.fan, expect: 403, label: 'Fans have no officials dashboard' });
  });

  // ---------- 7. brands, creators and campaigns ----------------------------------------------
  await section('Brands, creators and campaigns', async () => {
    const A = w.admin; const B = w.brandOwner;
    const body = { legalName: `Deccan Beverages ${run} Pvt Ltd`, displayName: 'Deccan Cola (self-test)', businessEmail: 'brand@example.org', gstin: '36ABCDE1234F1Z5', website: 'https://deccan.example.org', category: 'soft_drinks', authorityConfirmed: true };
    w.brand = await json('POST /brands', { as: B, body, expect: 201 });
    w.agency = await json('POST /brands', { as: B, body: { ...body, legalName: `Spin Media ${run} LLP`, type: 'agency', gstin: undefined, clientBrandNames: ['Deccan Cola'] }, expect: 201 });
    await call('GET /brands/me', { as: B });
    const doc = await upload(B, { fileName: 'gst.pdf', contentType: 'application/pdf', bytes: '%PDF-1.4 selftest', type: 'document' });
    await call('POST /brands/{id}/documents', { as: B, p: { id: w.brand?._id }, body: { type: 'gst_certificate', assetId: doc }, expect: 201 });
    await call('POST /admin/brands/{id}/verify', { as: A, p: { id: w.brand?._id }, body: { decision: 'verified' } });
    await call('GET /admin/brands', { as: A, q: { status: 'verified' } });
    await call('POST /brands/{id}/members', { as: B, p: { id: w.brand?._id }, body: { email: w.brandMate.email }, expect: 201 });
    await call('GET /brands/{id}/members', { as: w.brandMate, p: { id: w.brand?._id } });
    await call('DELETE /brands/{id}/members/{userId}', { as: B, p: { id: w.brand?._id, userId: w.brandMate.user?._id }, expect: 204 });
    const mandate = await upload(B, { fileName: 'mandate.pdf', contentType: 'application/pdf', bytes: '%PDF-1.4 mandate', type: 'document' });
    const client = await json('POST /brands/{id}/clients', { as: B, p: { id: w.agency?._id }, body: { clientLegalName: `Biryani House ${run}`, category: 'food', mandateAssetId: mandate, mandateValidUntil: isoDate(200) }, expect: 201 });
    await call('GET /brands/{id}/clients', { as: B, p: { id: w.agency?._id } });
    await call('POST /admin/agency-clients/{id}/review', { as: A, p: { id: client?._id }, body: { decision: 'approved' } });

    w.creatorUser = await otpUser('player', `Creator Kiran ${run}`);
    const handle = (platform, followers) => ({ platform, handle: `@${platform}${followers}`, followers, asOf: isoDate(-2), source: 'Platform insights screenshot' });
    const cbase = { seasonId: w.season?._id, role: 'core_creator', languages: ['te', 'en'], categories: ['cricket'], region: 'Telangana', consentToListing: true };
    w.c1 = await json('POST /admin/creators', { as: A, body: { ...cbase, name: `Kiran ${run}`, franchiseId: w.teamA?._id, userId: w.creatorUser.user?._id, handles: [handle('instagram', 52000), handle('youtube', 12000)] }, expect: 201 });
    w.c2 = await json('POST /admin/creators', { as: A, body: { ...cbase, name: `Asha ${run}`, franchiseId: w.teamA?._id, handles: [handle('instagram', 40000)] }, expect: 201 });
    await call('PATCH /admin/creators/{id}', { as: A, p: { id: w.c2?._id }, body: { region: 'Hyderabad', handles: [handle('instagram', 45000)] } });
    await call('GET /marketplace/creators', { as: B });
    await call('GET /marketplace/creators', { as: w.fan, expect: 403, label: 'Fans cannot browse the creator marketplace' });
    await call('GET /marketplace/creators/{id}', { as: B, p: { id: w.c1?._id } });
    await call('GET /marketplace/teams/{id}', { as: B, p: { id: w.teamA?._id }, q: { seasonId: w.season?._id } });
    await call('GET /marketplace/compare', { as: B, q: { ids: `${w.c1?._id},${w.c2?._id}` } });
    const sl = await json('POST /marketplace/shortlists', { as: B, body: { creatorId: w.c1?._id, note: 'Festive campaign' }, expect: 201 });
    await call('GET /marketplace/shortlists', { as: B });
    await call('DELETE /marketplace/shortlists/{id}', { as: B, p: { id: sl?._id }, expect: 204 });
    const q = await json('POST /marketplace/creators/{id}/questions', { as: B, p: { id: w.c1?._id }, body: { brandId: w.brand?._id, question: 'Does Kiran post in Telugu?', private: false }, expect: 201 });
    await call('GET /marketplace/creators/{id}/questions', { as: B, p: { id: w.c1?._id } });
    await call('POST /admin/creator-questions/{id}/answer', { as: A, p: { id: q?._id }, body: { answer: 'Yes, about half of the posts.' } });
    const dc = await json('POST /marketplace/discovery-calls', { as: B, body: { brandId: w.brand?._id, topic: 'creator', creatorId: w.c1?._id, preferredSlots: [days(3).toISOString()] }, expect: 201 });
    await call('GET /marketplace/discovery-calls', { as: B });
    await call('PATCH /admin/discovery-calls/{id}', { as: A, p: { id: dc?._id }, body: { status: 'scheduled', scheduledAt: days(3).toISOString(), meetingLink: 'https://meet.example.org/selftest' } });
    const item = await json('POST /creators/me/portfolio', { as: w.creatorUser, body: { title: 'Diwali reel', url: 'https://instagram.example.org/p/selftest', brand: 'Local sweets', year: 2026, permissionConfirmed: true }, expect: 201 });
    await call('GET /creators/me', { as: w.creatorUser });
    await call('POST /admin/creators/{id}/portfolio/{itemId}/review', { as: A, p: { id: w.c1?._id, itemId: item?._id }, body: { decision: 'approve' } });

    w.pkg = await json('POST /admin/sponsorship-packages', { as: A, body: { seasonId: w.season?._id, code: `GOLD${run}`, name: 'Gold Partner', pricePaise: 1000000, gstRatePct: 18, summary: 'Jersey logo and reels', inventory: [{ item: 'Sponsored reel', quantity: 2, platform: 'instagram' }, { item: 'Jersey sleeve logo', quantity: 1 }] }, expect: 201 });
    await call('PATCH /admin/sponsorship-packages/{id}', { as: A, p: { id: w.pkg?._id }, body: { maxSold: 3 } });
    await call('GET /sponsorship-packages', { q: { seasonId: w.season?._id } });
    const enq = await json('POST /enquiries', { body: { name: 'Ravi (self-test)', company: 'Ravi Motors', email: 'ravi@example.org', interest: 'package', packageId: w.pkg?._id, message: 'Interested in Gold', consentToContact: true }, expect: 201 });
    await call('GET /admin/enquiries', { as: A, q: { stage: 'new' } });
    await call('PATCH /admin/enquiries/{id}', { as: A, p: { id: enq?._id }, body: { stage: 'contacted', note: 'Called on Monday', ownerUserId: A.user?._id } });
    const ben = await json('POST /admin/sponsorship-benefits', { as: A, body: { seasonId: w.season?._id, name: `Boundary board ${run}`, category: 'ground_branding', unit: 'board', quantity: 10, indicativePricePaise: 5000000 }, expect: 201 });
    await call('PATCH /admin/sponsorship-benefits/{id}', { as: A, p: { id: ben?._id }, body: { indicativePricePaise: 4500000 } });
    await call('GET /sponsorship-benefits', { q: { seasonId: w.season?._id } });
    const hold = await json('POST /brands/{id}/benefit-holds', { as: B, p: { id: w.brand?._id }, body: { benefitId: ben?._id, quantity: 2 }, expect: 201 });
    const hold2 = await json('POST /brands/{id}/benefit-holds', { as: B, p: { id: w.brand?._id }, body: { benefitId: ben?._id, quantity: 1 }, expect: 201 });
    await call('POST /brands/{id}/benefit-holds/{holdId}/release', { as: B, p: { id: w.brand?._id, holdId: hold2?._id } });
    await call('POST /admin/benefit-holds/{id}/decision', { as: A, p: { id: hold?._id }, body: { decision: 'confirm', contractRef: `SP-${run}` } });
    await call('GET /brands/{id}/benefit-holds', { as: B, p: { id: w.brand?._id } });

    const brief = { brandId: w.brand?._id, packageId: w.pkg?._id, title: `Festive refresh ${run}`, objective: 'Awareness in Telangana', category: 'soft_drinks', targetGeography: ['Hyderabad'], budgetPaise: 1500000, startDate: isoDate(5), endDate: isoDate(40), deliverablesWanted: 'A reel and a jersey logo', preferredFranchiseIds: [w.teamA?._id], preferredCreatorIds: [w.c1?._id], approvalContacts: [{ name: 'Brand Lead', email: 'lead@example.org' }] };
    w.camp = await json('POST /campaigns/briefs', { as: B, body: brief, expect: 201 });
    await call('GET /campaigns', { as: B });
    await call('GET /campaigns/{id}', { as: B, p: { id: w.camp?._id } });
    const sent = await json('POST /admin/campaigns/{id}/proposal', { as: A, p: { id: w.camp?._id }, body: {
      pricePaise: 1000000, gstRatePct: 18,
      deliverables: [
        { type: 'reel', platform: 'instagram', creatorId: w.c1?._id, franchiseId: w.teamA?._id, dueDate: isoDate(20), description: 'Festive reel' },
        { type: 'logo_placement', franchiseId: w.teamA?._id, dueDate: isoDate(10), requiresCreatorApproval: false },
      ],
      milestones: [{ label: 'Advance', amountPaise: 590000, dueDate: isoDate(3), requiredForConfirmation: true }, { label: 'Balance', amountPaise: 590000, dueDate: isoDate(45) }],
      usageLicence: { platforms: ['instagram'], territory: 'India', expiresAt: isoDate(200) }, cancellationTerms: '50% after confirmation', termsVersion: 'v1', validUntil: isoDate(10),
    } });
    const [reel, logo] = sent?.deliverables || [];
    const acc = await json('POST /campaigns/{id}/respond', { as: B, p: { id: w.camp?._id }, body: { decision: 'accept', signatoryName: 'Self Test', signatoryTitle: 'Brand lead', termsVersionAccepted: 'v1' } });
    await call('POST /admin/campaigns/{id}/creator-approvals', { as: A, p: { id: w.camp?._id }, body: { deliverableId: reel?._id, decision: 'approved', evidence: 'Self-test confirmation from the creator' } });
    await call('POST /admin/campaigns/{id}/milestones/{milestoneId}/mark-paid', { as: A, p: { id: w.camp?._id, milestoneId: acc?.milestones?.[0]?._id }, body: { paymentReference: `UTR${run}9`, receivedAt: new Date().toISOString(), amountPaise: 590000 } });
    await call('POST /admin/campaigns/{id}/deliverables/{deliverableId}/drafts', { as: A, p: { id: w.camp?._id, deliverableId: reel?._id }, body: { previewUrl: 'https://example.org/draft-1', caption: 'Festive vibes #ad' } });
    await call('POST /campaigns/{id}/deliverables/{deliverableId}/review', { as: B, p: { id: w.camp?._id, deliverableId: reel?._id }, body: { decision: 'approve', comment: 'Looks good' } });
    await call('POST /campaigns/{id}/deliverables/{deliverableId}/review', { as: A, p: { id: w.camp?._id, deliverableId: reel?._id }, body: { decision: 'approve', comment: 'League approves' }, label: 'League approval of the draft' });
    await call('POST /admin/campaigns/{id}/deliverables/{deliverableId}/publish', { as: A, p: { id: w.camp?._id, deliverableId: reel?._id }, body: { liveUrl: 'https://instagram.example.org/p/1', disclosure: 'paid_partnership_label', publishedAt: new Date().toISOString() } });
    await call('POST /admin/campaigns/{id}/deliverables/{deliverableId}/metrics', { as: A, p: { id: w.camp?._id, deliverableId: reel?._id }, body: { views: 50000, reach: 30000, engagements: 2400, asOf: new Date().toISOString(), source: 'Instagram insights' } });
    await call('POST /admin/campaigns/{id}/close', { as: A, p: { id: w.camp?._id }, body: { summary: 'Reel delivered; logo moved to next season (self-test)', makeGoods: [{ deliverableId: logo?._id, resolution: 'make_good', note: 'Print deadline missed' }] } });
    await call('GET /campaigns/{id}/report', { as: B, p: { id: w.camp?._id } });
    await call('POST /campaigns/{id}/feedback', { as: B, p: { id: w.camp?._id }, body: { rating: 5, comment: 'Smooth' } });
  });

  // ---------- 8. media library ----------------------------------------------------------------
  await section('Media library', async () => {
    const M = w.media; const M2 = w.media2;
    const asset = await upload(M, { fileName: 'winning-six.png', bytes: 'PNG-VERSION-1', title: 'Winning six (self-test)' });
    const v2 = await upload(M, { fileName: 'winning-six-v2.png', bytes: 'PNG-VERSION-2' });
    await call('POST /media/assets/{id}/versions', { as: M, p: { id: asset }, body: { fileAssetId: v2, note: 'Colour corrected' }, expect: 201 });
    await call('GET /media/assets/{id}/versions', { as: M2, p: { id: asset } });
    await call('POST /media/assets/{id}/versions/{version}/restore', { as: M, p: { id: asset, version: 1 } });
    const thumb = await upload(M, { fileName: 'thumb.png', bytes: 'PNG-THUMB' });
    await call('PUT /media/assets/{id}/renditions/{kind}', { as: M, p: { id: asset, kind: 'thumbnail' }, body: { fileAssetId: thumb, width: 320, height: 180 } });
    const sq = await upload(M, { fileName: 'square.png', bytes: 'PNG-SQUARE' });
    await call('PUT /media/assets/{id}/renditions/{kind}', { as: M, p: { id: asset, kind: 'social_square' }, body: { fileAssetId: sq }, label: 'Second rendition' });
    await call('DELETE /media/assets/{id}/renditions/{kind}', { as: M, p: { id: asset, kind: 'social_square' }, expect: 204 });
    await call('PATCH /media/assets/{id}', { as: M, p: { id: asset }, body: { seasonId: w.season?._id, franchiseIds: [w.teamB?._id], tags: ['six', 'self-test'], visibility: 'public', photographer: 'League staff', rights: { licence: 'League owned', territory: 'Worldwide', platforms: ['web', 'instagram'], expiresAt: days(20).toISOString(), releasesObtained: true } } });
    await call('POST /media/assets/{id}/transition', { as: M, p: { id: asset }, body: { to: 'in_review', note: 'Ready' } });
    await call('POST /media/assets/{id}/transition', { as: M, p: { id: asset }, body: { to: 'approved' }, expect: 403, label: 'A second person must approve' });
    await call('POST /media/assets/{id}/transition', { as: M2, p: { id: asset }, body: { to: 'approved', note: 'Checked' } });
    await call('POST /media/assets/{id}/transition', { as: M, p: { id: asset }, body: { to: 'published', note: 'Live' } });
    await call('GET /media/assets/{id}/renditions', { p: { id: asset } });
    await call('GET /media/public', { q: { seasonId: w.season?._id } });
    await call('GET /media/assets', { as: M });
    await call('GET /media/assets/{id}', { as: w.fan, p: { id: asset } });
    const link = await json('POST /media/assets/{id}/download', { as: w.fan, p: { id: asset }, body: { acceptLicence: true, purpose: 'Fan page (self-test)' } });
    if (link?.url) await call('GET /media/files/{key}', { url: link.url, label: 'Download through the signed link' });
    else await call('GET /media/files/{key}', { p: { key: 'none' }, expect: 400 });
    const col = await json('POST /admin/media/collections', { as: M, body: { title: `Self-test gallery ${run}`, seasonId: w.season?._id, assetIds: [asset] }, expect: 201 });
    await call('PATCH /admin/media/collections/{id}', { as: M, p: { id: col?._id }, body: { status: 'published', coverAssetId: asset } });
    await call('GET /admin/media/collections', { as: M });
    await call('GET /media/collections', { q: { seasonId: w.season?._id } });
    await call('GET /media/collections/{slug}', { p: { slug: col?.slug } });
    await call('POST /media/assets/{id}/usages', { as: w.fan, p: { id: asset }, body: { platform: 'Instagram', usedOn: isoDate(1), url: 'https://instagram.example.org/p/x' }, expect: 201 });
    await call('GET /admin/media/usages', { as: M });
    await call('GET /admin/media/rights-expiring', { as: M, q: { days: 30 } });
    await call('GET /admin/media/downloads', { as: w.admin, q: { assetId: asset } });
    await call('POST /media/assets/{id}/takedown', { as: w.admin, p: { id: sq }, body: { reason: 'Self-test takedown' } });
  });

  // ---------- 9. appeals, hearings and discipline --------------------------------------------
  await section('Cases, hearings and discipline', async () => {
    const A = w.admin; const A2 = w.admin2;
    const kase = await json('POST /cases', { as: w.fan, body: { type: 'general_grievance', seasonId: w.season?._id, title: `Seating at Gymkhana (self-test ${run})`, description: 'Stand C had no shade', requestedRemedy: 'Add covers' }, expect: 201 });
    await call('GET /cases/me', { as: w.fan });
    await call('GET /cases/{id}', { as: w.fan, p: { id: kase?._id } });
    await call('POST /cases/{id}/comments', { as: w.fan, p: { id: kase?._id }, body: { body: 'Photo attached later' }, expect: 201 });
    await call('POST /cases/{id}/comments', { as: A, p: { id: kase?._id }, body: { body: 'Check with the venue team', internal: true }, expect: 201, label: 'Internal staff note' });
    await call('GET /admin/cases', { as: A, q: { status: 'submitted' } });
    await call('POST /admin/cases/{id}/transition', { as: A, p: { id: kase?._id }, body: { to: 'acknowledged', note: 'Received' } });
    await call('POST /admin/cases/{id}/transition', { as: A, p: { id: kase?._id }, body: { to: 'assigned', assigneeId: A2.user?._id }, label: 'Assign a reviewer' });
    await call('POST /admin/cases/{id}/transition', { as: A2, p: { id: kase?._id }, body: { to: 'evidence_requested', note: 'Please send a photo of Stand C' }, label: 'Reviewer asks for evidence' });
    await call('POST /cases/{id}/comments', { as: w.fan, p: { id: kase?._id }, body: { body: 'Photo of Stand C' }, expect: 201, label: 'Filer sends the evidence' });
    await call('POST /admin/cases/{id}/decision', { as: A2, p: { id: kase?._id }, body: { outcome: 'upheld', reasons: 'Shade is required at every stand', publicSummary: 'Covers will be added to Stand C' } });
    await call('POST /admin/cases/{id}/decision/approve', { as: A2, p: { id: kase?._id }, body: { decision: 'approve' }, expect: 403, label: 'The drafter cannot approve their own decision' });
    await call('POST /admin/cases/{id}/decision/approve', { as: A, p: { id: kase?._id }, body: { decision: 'approve', publishPublicly: true } });
    await call('GET /decisions', { q: { seasonId: w.season?._id } });
    await call('POST /cases/{id}/appeal', { as: w.fan, p: { id: kase?._id }, body: { grounds: 'Covers are not enough', requestedRemedy: 'Move seating' }, expect: 201 });
    const k2 = await json('POST /cases', { as: w.fan, body: { type: 'general_grievance', title: `Abuse at the ground (self-test ${run})`, description: 'A player abused spectators after the match.', requestedRemedy: 'Action under the code of conduct' }, expect: 201 });
    await call('POST /admin/cases/{id}/transition', { as: A, p: { id: k2?._id }, body: { to: 'acknowledged' }, label: 'Acknowledge the second case' });
    await call('POST /admin/cases/{id}/transition', { as: A, p: { id: k2?._id }, body: { to: 'assigned', assigneeId: A2.user?._id }, label: 'Assign the second case' });
    const hearing = await json('POST /admin/cases/{id}/hearings', { as: A2, p: { id: k2?._id }, body: { scheduledAt: days(2 + Math.random()).toISOString(), mode: 'video', meetingLink: 'https://meet.example.org/case' }, expect: 201 });
    await call('GET /cases/{id}/hearings', { as: w.fan, p: { id: k2?._id } });
    await call('POST /admin/cases/{id}/hearings/{hearingId}/record', { as: A2, p: { id: k2?._id, hearingId: hearing?._id }, body: { status: 'adjourned', reason: 'Witness unwell (self-test)' } });
    const da = await json('POST /admin/disciplinary-actions', { as: A2, body: { subjectType: 'player', subjectId: w.players.A[0]?.registration?._id, seasonId: w.season?._id, action: 'warning', reason: 'Dissent shown at the umpire (self-test)', caseId: k2?._id, publicSummary: 'Formal warning for dissent' }, expect: 201 });
    await call('POST /admin/disciplinary-actions/{id}/decision', { as: A, p: { id: da?._id }, body: { decision: 'approve' } });
    await call('GET /admin/disciplinary-actions', { as: A, q: { seasonId: w.season?._id } });
    await call('GET /admin/eligibility/{subjectType}/{subjectId}', { as: A, p: { subjectType: 'player', subjectId: w.players.A[0]?.registration?._id } });
    await call('GET /decisions/sanctions', { q: { seasonId: w.season?._id } });
    await call('POST /admin/disciplinary-actions/{id}/revoke', { as: A, p: { id: da?._id }, body: { reason: 'Self-test: appeal upheld' } });
  });

  // ---------- 10. communications, content and the public site -------------------------------
  await section('Support, notifications and content', async () => {
    const A = w.admin;
    await call('POST /support/tickets', { body: { category: 'payment', subject: 'Paid twice (self-test)', message: 'I was charged twice', contactEmail: 'guest@example.org' }, expect: 201, label: 'Guest ticket' });
    const t = await json('POST /support/tickets', { as: w.fan, body: { category: 'kit', subject: 'Wrong size (self-test)', message: 'Got L instead of M', contactMobile: w.fan.mobile }, expect: 201 });
    await call('GET /support/tickets/me', { as: w.fan });
    await call('POST /support/tickets/{id}/messages', { as: w.fan, p: { id: t?._id }, body: { body: 'Photo of the label attached' } });
    await call('POST /support/tickets/{id}/messages', { as: A, p: { id: t?._id }, body: { body: 'An exchange is on its way' }, label: 'Staff reply' });
    await call('GET /admin/support/tickets', { as: A, q: { category: 'kit' } });
    await call('PATCH /admin/support/tickets/{id}', { as: A, p: { id: t?._id }, body: { status: 'closed', assigneeId: A.user?._id } });
    await call('POST /support/tickets/{id}/rating', { as: w.fan, p: { id: t?._id }, body: { score: 5, comment: 'Quick' } });
    await call('GET /admin/support/report', { as: A });
    await call('GET /notifications/me', { as: w.fan });
    await call('POST /notifications/me/read', { as: w.fan, body: { all: true } });
    await call('GET /notifications/preferences', { as: w.fan });
    await call('PUT /notifications/preferences', { as: w.fan, body: { marketing: true, whatsapp: false, favouriteFranchiseIds: [w.teamA?._id] } });
    await call('POST /admin/notification-templates', { as: A, body: { key: `selftest.${run.toLowerCase()}`, channel: 'in_app', category: 'transactional', subject: 'Gates', body: 'Gates open at {{time}}' } });
    await call('GET /admin/notification-templates', { as: A });
    await call('POST /admin/announcements', { as: A, body: { templateKey: `selftest.${run.toLowerCase()}`, vars: { time: '6 PM' }, audience: { favouriteFranchiseId: w.teamA?._id }, dryRun: true }, label: 'Dry run of an announcement' });
    const dev = await json('POST /notifications/devices', { as: w.fan, body: { token: `selftest-device-token-${run}-000000`, platform: 'android', appVersion: '1.0.0' }, expect: 201 });
    await call('GET /notifications/devices', { as: w.fan });
    await call('DELETE /notifications/devices/{id}', { as: w.fan, p: { id: dev?._id }, expect: 204 });
    const link = await json('GET /notifications/unsubscribe-link', { as: w.fan, q: { topic: 'marketing' } });
    await call('POST /notifications/unsubscribe', { body: { uid: link?.uid, topic: 'marketing', sig: link?.sig } });
    const msgs = await json('GET /admin/messages', { as: A, q: { userId: w.fan.user?._id } });
    await call('GET /admin/messages/summary', { as: A });
    const failed = (msgs?.items || []).find((m) => m.status === 'failed');
    await call('POST /admin/messages/{id}/retry', { as: A, p: { id: failed?._id || msgs?.items?.[0]?._id }, expect: failed ? 200 : 409, label: failed ? '' : 'Only failed messages can be retried (none failed)' });
    const seg = await json('POST /admin/segments', { as: A, body: { name: `Self-test fans ${run}`, audience: { roles: ['fan'] } }, expect: 201 });
    await call('GET /admin/segments', { as: A });
    await call('GET /admin/segments/{id}/preview', { as: A, p: { id: seg?._id }, q: { templateKey: `selftest.${run.toLowerCase()}` } });
    const day = new Date(Date.now() + 2 * 86400000); day.setUTCHours(0, 0, 0, 0);
    const istNoon = new Date(day.getTime() + 6.5 * 3600000);
    const sch = await json('POST /admin/scheduled-announcements', { as: A, body: { templateKey: `selftest.${run.toLowerCase()}`, segmentId: seg?._id, sendAt: istNoon.toISOString(), vars: { time: '6 PM' } }, expect: 201 });
    await call('GET /admin/scheduled-announcements', { as: A });
    await call('POST /admin/scheduled-announcements/{id}/cancel', { as: A, p: { id: sch?._id } });
    await call('POST /admin/scheduled-announcements/run-due', { as: A });
    await call('DELETE /admin/segments/{id}', { as: A, p: { id: seg?._id }, expect: [204, 409] });

    const news = await json('POST /admin/news', { as: w.media, body: { title: `Season self-test ${run}: trials open`, summary: 'Trials open in every district', body: 'District trials start next week. Register on the website to take part.', category: 'league', franchiseIds: [w.teamA?._id] }, expect: 201 });
    await call('PATCH /admin/news/{id}', { as: w.media, p: { id: news?._id }, body: { status: 'in_review' } });
    await call('PATCH /admin/news/{id}', { as: w.media2, p: { id: news?._id }, body: { status: 'published' }, label: 'A second editor publishes' });
    await call('GET /news');
    await call('GET /news/{slug}', { p: { slug: news?.slug } });
    await call('POST /admin/policies', { as: A, body: { key: 'grievance', title: 'Grievance redressal', body: 'Raise a grievance through the Support page or by writing to the grievance officer named on the About page. We acknowledge every grievance within 48 hours and resolve it within 30 days.', effectiveFrom: isoDate(0), changeSummary: 'Current process' }, expect: 201 });
    await call('GET /policies');
    await call('GET /policies/{key}', { p: { key: 'grievance' } });
    await call('PUT /admin/site-settings', { as: A, body: { about: 'ICL T10 is a ten-over cricket league that finds players in every district and gives them a stage.', mission: 'Grassroots cricket for every district', vision: 'T10 cricket in every district', contact: { email: 'hello@example.org', phone: '+919876543210' }, grievanceOfficer: { name: 'Grievance Officer', email: 'grievance@example.org' } } });
    await call('GET /public/about');
    const partner = await json('POST /admin/partners', { as: A, body: { name: `Self-test partner ${run}`, tier: 'associate', logoUrl: 'https://example.org/logo.png', seasonId: w.season?._id }, expect: 201 });
    await call('PATCH /admin/partners/{id}', { as: A, p: { id: partner?._id }, body: { active: false } });
    await call('GET /partners');
    await call('GET /public/sitemap');
    await call('GET /public/home');
    await call('POST /analytics/events', { body: { name: 'registration_started', anonymousId: `selftest-${run}`, properties: { step: 1 } }, expect: 202 });
    await call('GET /admin/analytics/events/summary', { as: A });
  });

  // ---------- 11. learning, privacy, franchise extras and admin -----------------------------
  await section('Learning, privacy, franchise portal and admin reports', async () => {
    const A = w.admin;
    const mod = await json('POST /admin/learning/modules', { as: A, body: { title: `Laws of T10 (self-test ${run})`, audience: 'player', topic: 'laws', lessons: [{ _id: 'l1', title: 'Overs and powerplay', type: 'article', body: 'Ten overs a side.' }, { _id: 'q1', title: 'Quiz', type: 'quiz' }], passMarkPercent: 70 }, expect: 201 });
    await call('PATCH /admin/learning/modules/{id}', { as: A, p: { id: mod?._id }, body: { status: 'published' } });
    await call('GET /learning/modules', { q: { audience: 'player' } });
    await call('GET /learning/modules/{id}', { as: w.fan, p: { id: mod?._id } });
    await call('POST /learning/modules/{id}/progress', { as: w.fan, p: { id: mod?._id }, body: { lessonId: 'l1' } });
    await call('GET /learning/progress/me', { as: w.fan });
    const opp = await json('POST /admin/opportunities', { as: A, body: { title: `Hyderabad trials (self-test ${run})`, type: 'trial', districtIds: [w.d1?._id], applyBy: isoDate(10), capacity: 20, seasonId: w.season?._id }, expect: 201 });
    await call('GET /opportunities', { q: { districtId: w.d1?._id } });
    await call('POST /opportunities/{id}/interest', { as: w.fan, p: { id: opp?._id }, body: { note: 'Keen' }, expect: 201 });
    await call('GET /admin/opportunities/{id}/interests', { as: A, p: { id: opp?._id } });

    await call('PATCH /auth/me', { as: w.fan, body: { email: `selftest.fan.${run.toLowerCase()}@example.org` }, label: 'Add an email address' });
    const ev = await json('POST /auth/email/verify/request', { as: w.fan });
    await call('POST /auth/email/verify', { as: w.fan, body: { code: ev?.devCode } });
    const P = w.players.A[1];
    await call('GET /me/consents', { as: P });
    await call('POST /me/consents/withdraw', { as: P, body: { type: 'marketing' } });
    await call('GET /me/data-export', { as: P });
    const leaver = await otpUser('fan', `Leaving Fan ${run}`);
    const dr = await json('POST /me/deletion-requests', { as: leaver, body: { reason: 'Self-test: leaving' }, expect: 201 });
    await call('GET /me/deletion-requests', { as: leaver });
    await call('GET /admin/deletion-requests', { as: A, q: { status: 'pending' } });
    await call('POST /admin/deletion-requests/{id}/decision', { as: A, p: { id: dr?._id }, body: { decision: 'complete' } });

    const F = w.teamA?._id;
    await call('GET /franchise/{franchiseId}/fixtures', { as: w.ownerA, p: { franchiseId: F }, q: { seasonId: w.season?._id } });
    await call('GET /franchise/{franchiseId}/performance', { as: w.ownerA, p: { franchiseId: F }, q: { seasonId: w.season?._id } });
    await call('GET /franchise/{franchiseId}/player-stats', { as: w.ownerA, p: { franchiseId: F }, q: { seasonId: w.season?._id } });
    await call('GET /franchise/{franchiseId}/staff', { as: w.manager, p: { franchiseId: F } });
    const doc = await upload(w.ownerA, { fileName: 'agreement.pdf', contentType: 'application/pdf', bytes: '%PDF-1.4 agreement', type: 'document' });
    await call('POST /franchise/{franchiseId}/documents', { as: w.ownerA, p: { franchiseId: F }, body: { title: 'Franchise agreement (self-test)', type: 'franchise_agreement', assetId: doc }, expect: 201 });
    await call('GET /franchise/{franchiseId}/documents', { as: w.ownerA, p: { franchiseId: F } });
    await call('GET /franchise/{franchiseId}/commercial', { as: w.ownerA, p: { franchiseId: F } });
    await call('DELETE /admin/franchises/{id}/staff/{userId}', { as: A, p: { id: F, userId: w.manager.user?._id }, q: { reason: 'Self-test: left the club' } });

    await call('GET /admin/dashboard', { as: A, q: { seasonId: w.season?._id } });
    await call('GET /admin/audit-logs', { as: A, q: { limit: 20 } });
    await call('GET /admin/audit-logs/verify', { as: w.root });
    await call('GET /admin/reports/{name}', { as: A, p: { name: 'registrations' }, q: { seasonId: w.season?._id } });
    await call('POST /auth/logout', { as: w.kid, label: 'Sign out everywhere' });
  });

  return { ...T, ctx, world: w };
}
