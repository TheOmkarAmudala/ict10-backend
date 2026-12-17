'use strict';
const h = require('./helpers');
const { buildWorld, registerPlayer, registrationBody } = require('./world');

const { get, post, patch, put, expectStatus } = h;
let w;

beforeAll(async () => {
  await h.start();
  w = await buildWorld({ playersPerTeam: 0 });
});
afterAll(() => h.stop('league'));

describe('seasons, rules and venues', () => {
  test('public season list hides drafts; details and default rules are readable', async () => {
    const draft = expectStatus(await post('/admin/seasons', { token: w.admin.token, body: { name: 'Draft season', code: `D${Date.now() % 1e6}`, startDate: h.isoDate(100), endDate: h.isoDate(130) } }), 201).body;
    const list = expectStatus(await get('/seasons'), 200).body.items.map((s) => s._id);
    expect(list).toContain(w.season._id);
    expect(list).not.toContain(draft._id);
    expect(expectStatus(await get('/seasons', { query: { status: 'draft' } }), 200).body.items.map((s) => s._id)).toContain(draft._id);
    expect(expectStatus(await get(`/seasons/${w.season._id}`), 200).body.code).toBe(w.season.code);
    expect((await get('/seasons/nope')).status).toBe(404);
    const rules = expectStatus(await get(`/seasons/${draft._id}/rules`), 200).body;
    expect(rules.approved).toBe(false);
    expect(rules.rules.oversPerInnings).toBe(10);
  });

  test('rule versions need super admin approval and supersede earlier versions', async () => {
    const v1 = expectStatus(await post(`/admin/seasons/${w.season._id}/rule-versions`, { token: w.admin.token, body: { rules: { oversPerInnings: 10, points: { win: 2 } }, notes: 'v1' } }), 201).body;
    expect(v1.status).toBe('draft');
    expect((await post(`/admin/seasons/${w.season._id}/rule-versions/${v1._id}/approve`, { token: w.admin.token })).status).toBe(403);
    expectStatus(await post(`/admin/seasons/${w.season._id}/rule-versions/${v1._id}/approve`, { token: w.root.token }), 200);
    expect((await post(`/admin/seasons/${w.season._id}/rule-versions/${v1._id}/approve`, { token: w.root.token })).status).toBe(409);
    const v2 = expectStatus(await post(`/admin/seasons/${w.season._id}/rule-versions`, { token: w.admin.token, body: { rules: { appealWindowHours: 48 } } }), 201).body;
    expectStatus(await post(`/admin/seasons/${w.season._id}/rule-versions/${v2._id}/approve`, { token: w.root.token }), 200);
    const versions = expectStatus(await get(`/admin/seasons/${w.season._id}/rule-versions`, { token: w.admin.token }), 200).body.items;
    expect(versions.find((x) => x._id === v1._id).status).toBe('superseded');
    const pub = expectStatus(await get(`/seasons/${w.season._id}/rules`), 200).body;
    expect(pub.approved).toBe(true);
    expect(pub.version).toBe(2);
    expect(pub.rules.appealWindowHours).toBe(48);
    expect((await post(`/admin/seasons/${w.season._id}/rule-versions`, { token: w.admin.token, body: { rules: { ballsPerOver: 8 } } })).status).toBe(400);
  });

  test('venues can be created, listed and deactivated', async () => {
    const v = expectStatus(await post('/admin/venues', { token: w.admin.token, body: { name: 'Gymkhana Ground', city: 'Hyderabad', districtId: w.d1._id, capacity: 5000, floodlights: true } }), 201).body;
    expect(expectStatus(await get('/venues'), 200).body.items.map((x) => x._id)).toContain(v._id);
    expectStatus(await patch(`/admin/venues/${v._id}`, { token: w.admin.token, body: { active: false } }), 200);
    expect(expectStatus(await get('/venues'), 200).body.items.map((x) => x._id)).not.toContain(v._id);
    expect((await patch('/admin/venues/missing', { token: w.admin.token, body: { active: false } })).status).toBe(404);
    expect((await patch(`/admin/seasons/missing`, { token: w.admin.token, body: { name: 'x' } })).status).toBe(404);
  });
});

describe('geography and territory mapping', () => {
  test('public lists and server-side team resolution', async () => {
    expect(expectStatus(await get('/geo/states'), 200).body.items.map((s) => s._id)).toContain(w.state._id);
    expect(expectStatus(await get('/geo/districts', { query: { stateId: w.state._id } }), 200).body.items).toHaveLength(2);
    expect(expectStatus(await get('/geo/hubs', { query: { stateId: w.state._id } }), 200).body.items).toHaveLength(2);
    const res = expectStatus(await get('/geo/resolve', { query: { seasonId: w.season._id, districtId: w.d1._id } }), 200).body;
    expect(res.status).toBe('mapped');
    expect(res.franchiseId).toBe(w.teamA._id);
    expect(res.reason).toMatch(/Hyderabad/);
  });

  test('district import creates and updates by code', async () => {
    const r = expectStatus(await post('/admin/geo/districts/import', { token: w.admin.token, body: { stateId: w.state._id, districts: [{ name: 'Khammam', code: 'KMM-IMP' }, { name: 'Nalgonda', code: 'NLG-IMP' }] } }), 200).body;
    expect(r).toEqual({ created: 2, updated: 0 });
    const r2 = expectStatus(await post('/admin/geo/districts/import', { token: w.admin.token, body: { stateId: w.state._id, districts: [{ name: 'Khammam Urban', code: 'KMM-IMP' }] } }), 200).body;
    expect(r2).toEqual({ created: 0, updated: 1 });
    expect((await post('/admin/geo/districts/import', { token: w.admin.token, body: { stateId: 'nope', districts: [{ name: 'A', code: 'AA' }] } })).status).toBe(400);
    expect((await post('/admin/geo/districts', { token: w.admin.token, body: { stateId: 'nope', name: 'A', code: 'AB' } })).status).toBe(400);
    expect((await post('/admin/geo/states', { token: w.admin.token, body: { name: 'Dup', code: w.state.code } })).status).toBe(409);
  });

  test('maker-checker on mappings, unmapped districts and ending a mapping', async () => {
    const imported = expectStatus(await get('/geo/districts', { query: { stateId: w.state._id } }), 200).body.items.find((d) => d.code === 'NLG-IMP');
    const pending = expectStatus(await get('/geo/resolve', { query: { seasonId: w.season._id, districtId: imported._id } }), 200).body;
    expect(pending.status).toBe('allocation_pending');
    const m = expectStatus(await post('/admin/geo/mappings', { token: w.admin.token, body: { seasonId: w.season._id, districtId: imported._id, hubId: w.hub2._id, franchiseId: w.teamB._id, effectiveFrom: h.isoDate(-1), reason: 'Expansion' } }), 201).body;
    expect((await post(`/admin/geo/mappings/${m._id}/decision`, { token: w.admin.token, body: { decision: 'approve' } })).status).toBe(403);
    const admin2 = await h.createStaff(w.root.token, ['admin']);
    expectStatus(await post(`/admin/geo/mappings/${m._id}/decision`, { token: admin2.token, body: { decision: 'approve', reason: 'ok' } }), 200);
    expect((await post(`/admin/geo/mappings/${m._id}/decision`, { token: admin2.token, body: { decision: 'reject' } })).status).toBe(409);
    expect(expectStatus(await get('/geo/resolve', { query: { seasonId: w.season._id, districtId: imported._id } }), 200).body.franchiseId).toBe(w.teamB._id);
    const listed = expectStatus(await get('/admin/geo/mappings', { token: w.admin.token, query: { seasonId: w.season._id, status: 'approved' } }), 200).body;
    expect(listed.total).toBe(3);
    expectStatus(await patch(`/admin/geo/mappings/${m._id}`, { token: w.admin.token, body: { effectiveTo: h.isoDate(-0.5), reason: 'Territory ended' } }), 200);
    expect(expectStatus(await get('/geo/resolve', { query: { seasonId: w.season._id, districtId: imported._id } }), 200).body.status).toBe('allocation_pending');
    expect((await patch('/admin/geo/mappings/none', { token: w.admin.token, body: { priority: 2, reason: 'x' } })).status).toBe(404);
    expect((await post('/admin/geo/mappings', { token: w.admin.token, body: { seasonId: 'x', districtId: 'y', hubId: 'z', franchiseId: 'q', effectiveFrom: h.isoDate(0), reason: 'bad' } })).status).toBe(400);
  });
});

describe('franchises', () => {
  test('public list and team page; admin update', async () => {
    const list = expectStatus(await get('/franchises', { query: { seasonId: w.season._id } }), 200).body.items;
    expect(list.map((f) => f.name).sort()).toEqual(['Hyderabad Hawks', 'Warangal Warriors']);
    expect(list[0].staff).toBeUndefined();
    expectStatus(await patch(`/admin/franchises/${w.teamA._id}`, { token: w.admin.token, body: { primaryColour: '#112233', about: 'From the city' } }), 200);
    const page = expectStatus(await get(`/franchises/${w.teamA._id}`), 200).body;
    expect(page.primaryColour).toBe('#112233');
    expect(page.squad).toEqual([]);
    expect((await get('/franchises/nope')).status).toBe(404);
    expect((await patch('/admin/franchises/nope', { token: w.admin.token, body: { about: 'x' } })).status).toBe(404);
  });
});

describe('packages and registration', () => {
  test('packages list shows stock flags, not counts; stock adjustments are guarded', async () => {
    const items = expectStatus(await get('/products', { query: { seasonId: w.season._id, category: 'player' } }), 200).body;
    const p = items.items.find((x) => x._id === w.product._id);
    expect(p.kitVariants).toEqual([{ size: 'M', inStock: true }, { size: 'L', inStock: true }]);
    expect(items.note).toMatch(/do not guarantee selection/);
    expectStatus(await post(`/admin/products/${w.product._id}/stock`, { token: w.admin.token, body: { size: 'M', delta: 5, reason: 'Delivery from supplier' } }), 200);
    expect((await post(`/admin/products/${w.product._id}/stock`, { token: w.admin.token, body: { size: 'M', delta: -1000, reason: 'x' } })).status).toBe(409);
    expect((await post(`/admin/products/${w.product._id}/stock`, { token: w.admin.token, body: { size: 'XXL', delta: 1, reason: 'x' } })).status).toBe(400);
    const off = expectStatus(await post('/admin/products', { token: w.admin.token, body: { sku: 'FAN-PACK-1', name: 'Fan pack', seasonId: w.season._id, pricePaise: 49900, inclusions: ['Scarf'] } }), 201).body;
    expect(off.active).toBe(false);
    expectStatus(await patch(`/admin/products/${off._id}`, { token: w.admin.token, body: { active: true, eligibleCategories: ['fan'] } }), 200);
    expect((await patch('/admin/products/none', { token: w.admin.token, body: { active: true } })).status).toBe(404);
  });

  test('adult player registration resolves the team server-side and can be edited', async () => {
    const p = await registerPlayer(w, { district: w.d1, name: 'Arjun Reddy', kit: { productId: w.product._id, size: 'M', fulfilmentMethod: 'collection' } });
    const r = p.registration;
    expect(r.status).toMatchObject({ application: 'submitted', payment: 'unpaid', kit: 'awaiting_payment', sporting: 'unscouted' });
    expect(r.allocation.franchiseId).toBe(w.teamA._id);
    expect(r.note).toMatch(/do not guarantee/);
    expect((await post('/registrations', { token: p.token, body: registrationBody({ seasonId: w.season._id, stateId: w.state._id, districtId: w.d1._id, name: 'Arjun Again' }) })).status).toBe(409);
    const mine = expectStatus(await get('/registrations/me', { token: p.token }), 200).body.items;
    expect(mine).toHaveLength(1);
    expectStatus(await get(`/registrations/${r._id}`, { token: p.token }), 200);
    const other = await h.otpUser('player');
    expect((await get(`/registrations/${r._id}`, { token: other.token })).status).toBe(404);
    const ed = expectStatus(await patch(`/registrations/${r._id}`, { token: p.token, body: { player: { experienceYears: 6 }, location: { stateId: w.state._id, districtId: w.d2._id, city: 'Warangal', pincode: '506001' }, accessibilityNeeds: 'None' } }), 200).body;
    expect(ed.player.experienceYears).toBe(6);
    expect(ed.allocation.franchiseId).toBe(w.teamB._id);
    expect((await patch(`/registrations/${r._id}`, { token: p.token, body: { profile: { dateOfBirth: '2000-01-01' } } })).status).toBe(422);
    expect((await patch(`/registrations/${r._id}`, { token: p.token, body: { kit: { size: 'XXL' } } })).status).toBe(400);
    expectStatus(await patch(`/registrations/${r._id}`, { token: p.token, body: { kit: { fulfilmentMethod: 'delivery', address: { line1: '1 Main Road', city: 'Warangal', state: 'Telangana', pincode: '506001' } }, consents: { marketing: true } } }), 200);
    expect((await patch(`/registrations/${r._id}`, { token: w.admin.token, body: { accessibilityNeeds: 'x' } })).status).toBe(403);
  });

  test('registration is refused when closed, out of age range or with a bad district', async () => {
    const u = await h.otpUser('player');
    const base = { seasonId: w.season._id, stateId: w.state._id, districtId: w.d1._id, name: 'Old Timer' };
    expect((await post('/registrations', { token: u.token, body: registrationBody({ ...base, dob: '1950-01-01' }) })).status).toBe(422);
    expect((await post('/registrations', { token: u.token, body: registrationBody({ ...base, districtId: 'nope' }) })).status).toBe(400);
    expect((await post('/registrations', { token: u.token, body: registrationBody({ ...base, kit: { productId: w.product._id, size: 'M', fulfilmentMethod: 'delivery' } }) })).status).toBe(400);
    const noRefund = registrationBody({ ...base, kit: { productId: w.product._id, size: 'M', fulfilmentMethod: 'collection' } });
    noRefund.consents.refundPolicy = false;
    expect((await post('/registrations', { token: u.token, body: noRefund })).status).toBe(400);
    const staff = await h.createStaff(w.admin.token, ['umpire']);
    expect((await post('/registrations', { token: staff.token, body: registrationBody(base) })).status).toBe(403);
  });

  test('fan registration and a minor who needs verified guardian consent', async () => {
    const fan = await h.otpUser('fan');
    const fr = expectStatus(await post('/registrations', { token: fan.token, body: registrationBody({ seasonId: w.season._id, stateId: w.state._id, districtId: w.d1._id, name: 'Fan Person', category: 'fan', extra: { fan: { favouriteFranchiseId: w.teamA._id, merchandiseInterest: true } } }) }), 201).body;
    expect(fr.status.sporting).toBe('not_applicable');
    expect((await post(`/registrations/${fr._id}/guardian-consent/request-otp`, { token: fan.token })).status).toBe(400);

    const kid = await h.otpUser('player');
    const body = registrationBody({ seasonId: w.season._id, stateId: w.state._id, districtId: w.d1._id, name: 'Junior Player', dob: h.isoDate(-15 * 365) });
    expect((await post('/registrations', { token: kid.token, body })).status).toBe(400);
    const guardianMobile = h.nextMobile();
    body.guardian = { name: 'Parent Person', mobile: guardianMobile, relationship: 'mother', consentGiven: true };
    body.consents.marketing = true;
    const r = expectStatus(await post('/registrations', { token: kid.token, body }), 201).body;
    expect(r.isMinor).toBe(true);
    expect(r.consents.marketing).toBe(false);
    expect(r.status.application).toBe('verification_pending');
    expect((await post(`/admin/registrations/${r._id}/review`, { token: w.admin.token, body: { action: 'approve' } })).status).toBe(422);
    const otp = expectStatus(await post(`/registrations/${r._id}/guardian-consent/request-otp`, { token: kid.token }), 200).body;
    expect(otp.to).toMatch(/XXXX/);
    const ok = expectStatus(await post(`/registrations/${r._id}/guardian-consent/verify`, { token: kid.token, body: { otp: otp.devOtp, allowPublicProfile: true, allowMediaRelease: false } }), 200).body;
    expect(ok.guardian.verified).toBe(true);
    expect(ok.consents.mediaRelease).toBe(false);
    expect((await post(`/registrations/${r._id}/guardian-consent/request-otp`, { token: kid.token })).status).toBe(409);
    expect((await post(`/registrations/${fr._id}/guardian-consent/verify`, { token: fan.token, body: { otp: '123456' } })).status).toBe(400);
    const appr = expectStatus(await post(`/admin/registrations/${r._id}/review`, { token: w.admin.token, body: { action: 'approve' } }), 200).body;
    expect(appr.status.application).toBe('approved');
    expect(appr.publicProfile).toBe(true);
    const pub = expectStatus(await get(`/players/${r._id}`), 200).body;
    expect(pub.socialHandles).toBeUndefined();
    expect(pub.photoUrl).toBeUndefined();
  });

  test('admin queue, export, review transitions, manual allocation and sporting status', async () => {
    const p = await registerPlayer(w, { district: w.d2, name: 'Queue Person' });
    const q = expectStatus(await get('/admin/registrations', { token: w.admin.token, query: { seasonId: w.season._id, category: 'player', application: 'submitted', q: 'queue' } }), 200).body;
    expect(q.items.map((x) => x._id)).toContain(p.registration._id);
    expectStatus(await get('/admin/registrations', { token: w.admin.token, query: { flagged: false, minor: false, districtId: w.d2._id, franchiseId: w.teamB._id, allocation: 'mapped', payment: 'not_required', kit: 'not_applicable', sporting: 'unscouted' } }), 200);
    const csv = expectStatus(await get('/admin/registrations/export', { token: w.admin.token, query: { seasonId: w.season._id } }), 200);
    expect(csv.headers['content-type']).toMatch(/text\/csv/);
    expect(csv.text.split('\n')[0]).toMatch(/^registrationId,registrationNo,name/);
    expect((await post(`/admin/registrations/${p.registration._id}/review`, { token: w.admin.token, body: { action: 'reject' } })).status).toBe(400);
    expectStatus(await post(`/admin/registrations/${p.registration._id}/review`, { token: w.admin.token, body: { action: 'request_correction', reason: 'Photo unclear' } }), 200);
    expect((await post(`/admin/registrations/${p.registration._id}/review`, { token: w.admin.token, body: { action: 'approve' } })).status).toBe(409);
    const fixed = expectStatus(await patch(`/registrations/${p.registration._id}`, { token: p.token, body: { profile: { photoUrl: 'https://example.com/p.jpg' } } }), 200).body;
    expect(fixed.status.application).toBe('submitted');
    expectStatus(await post(`/admin/registrations/${p.registration._id}/review`, { token: w.admin.token, body: { action: 'waitlist' } }), 200);
    expectStatus(await post(`/admin/registrations/${p.registration._id}/review`, { token: w.admin.token, body: { action: 'approve' } }), 200);
    expect((await patch(`/registrations/${p.registration._id}`, { token: p.token, body: { player: { skills: 'yorkers' } } })).status).toBe(422);
    const al = expectStatus(await post(`/admin/registrations/${p.registration._id}/allocate`, { token: w.admin.token, body: { hubId: w.hub1._id, franchiseId: w.teamA._id, reason: 'Lives on the border' } }), 200).body;
    expect(al.allocation).toMatchObject({ franchiseId: w.teamA._id, manual: true });
    expect((await post(`/admin/registrations/${p.registration._id}/allocate`, { token: w.admin.token, body: { hubId: 'x', franchiseId: 'y', reason: 'bad' } })).status).toBe(400);
    const sp = expectStatus(await patch(`/admin/registrations/${p.registration._id}/sporting-status`, { token: w.admin.token, body: { sporting: 'trial_invited', season: 'active', reason: 'Trials on Sunday' } }), 200).body;
    expect(sp.status.sporting).toBe('trial_invited');
    expect(sp.history.length).toBeGreaterThan(3);
    expect((await patch('/admin/registrations/none/sporting-status', { token: w.admin.token, body: { season: 'active', reason: 'x' } })).status).toBe(404);
    expect((await post('/admin/registrations/none/review', { token: w.admin.token, body: { action: 'approve' } })).status).toBe(404);
    expect((await post('/admin/registrations/none/allocate', { token: w.admin.token, body: { hubId: 'x', franchiseId: 'y', reason: 'bad' } })).status).toBe(404);
  });

  test('mapping correction requests with evidence', async () => {
    const p = await registerPlayer(w, { district: w.d1, name: 'Correction Person' });
    const c = expectStatus(await post(`/registrations/${p.registration._id}/mapping-corrections`, { token: p.token, body: { requestedFranchiseId: w.teamB._id, reason: 'I live in Warangal now', evidenceUrls: ['https://example.com/bill.pdf'] } }), 201).body;
    expect((await post(`/registrations/${p.registration._id}/mapping-corrections`, { token: p.token, body: { requestedHubId: w.hub2._id, reason: 'again' } })).status).toBe(409);
    expect(expectStatus(await get('/admin/mapping-corrections', { token: w.admin.token, query: { status: 'pending' } }), 200).body.items.map((x) => x._id)).toContain(c._id);
    const d = expectStatus(await post(`/admin/mapping-corrections/${c._id}/decision`, { token: w.admin.token, body: { decision: 'approve', reason: 'Utility bill checks out' } }), 200).body;
    expect(d.status).toBe('approved');
    const reg = expectStatus(await get(`/registrations/${p.registration._id}`, { token: p.token }), 200).body;
    expect(reg.allocation.franchiseId).toBe(w.teamB._id);
    expect((await post(`/admin/mapping-corrections/${c._id}/decision`, { token: w.admin.token, body: { decision: 'reject', reason: 'x' } })).status).toBe(409);
    const c2 = expectStatus(await post(`/registrations/${p.registration._id}/mapping-corrections`, { token: p.token, body: { requestedHubId: w.hub1._id, reason: 'Back again' } }), 201).body;
    expect(expectStatus(await post(`/admin/mapping-corrections/${c2._id}/decision`, { token: w.admin.token, body: { decision: 'reject', reason: 'No evidence' } }), 200).body.status).toBe('rejected');
    expect((await post('/admin/mapping-corrections/none/decision', { token: w.admin.token, body: { decision: 'reject', reason: 'x' } })).status).toBe(404);
  });
});

describe('squads, availability and medical', () => {
  let p1; let p2;
  beforeAll(async () => {
    p1 = await registerPlayer(w, { district: w.d1, name: 'Squad One' });
    p2 = await registerPlayer(w, { district: w.d1, name: 'Squad Two' });
    for (const p of [p1, p2]) expectStatus(await post(`/admin/registrations/${p.registration._id}/review`, { token: w.admin.token, body: { action: 'approve' } }), 200);
  });

  test('owners propose, admins decide; players appear on the team page', async () => {
    expect((await post(`/franchise/${w.teamB._id}/squad-requests`, { token: w.ownerA.token, body: { seasonId: w.season._id, type: 'add', registrationId: p1.registration._id, reason: 'x' } })).status).toBe(403);
    const rq = expectStatus(await post(`/franchise/${w.teamA._id}/squad-requests`, { token: w.ownerA.token, body: { seasonId: w.season._id, type: 'add', registrationId: p1.registration._id, jerseyNumber: 7, iconType: 'icon_player', reason: 'Top scorer at trials' } }), 201).body;
    const pending = expectStatus(await get('/admin/squad-requests', { token: w.admin.token, query: { status: 'pending', franchiseId: w.teamA._id } }), 200).body;
    expect(pending.items.map((x) => x._id)).toContain(rq._id);
    expectStatus(await post(`/admin/squad-requests/${rq._id}/decision`, { token: w.admin.token, body: { decision: 'approve' } }), 200);
    expect((await post(`/admin/squad-requests/${rq._id}/decision`, { token: w.admin.token, body: { decision: 'approve' } })).status).toBe(409);
    const dup = expectStatus(await post(`/franchise/${w.teamB._id}/squad-requests`, { token: w.ownerB.token, body: { seasonId: w.season._id, type: 'add', registrationId: p1.registration._id, reason: 'Poach' } }), 201).body;
    expect((await post(`/admin/squad-requests/${dup._id}/decision`, { token: w.admin.token, body: { decision: 'approve' } })).status).toBe(409);
    expectStatus(await post(`/admin/squad-requests/${dup._id}/decision`, { token: w.admin.token, body: { decision: 'reject', reason: 'Already in a squad' } }), 200);
    const page = expectStatus(await get(`/franchises/${w.teamA._id}`, { query: { seasonId: w.season._id } }), 200).body;
    expect(page.squad.map((s) => s.registrationId)).toContain(p1.registration._id);
    const pl = expectStatus(await get('/players', { query: { seasonId: w.season._id, franchiseId: w.teamA._id, role: 'all_rounder', q: 'squad' } }), 200).body;
    expect(pl.items.map((x) => x._id)).toEqual([p1.registration._id]);
    const prof = expectStatus(await get(`/players/${p1.registration._id}`), 200).body;
    expect(prof.stats).toBeDefined();
    expect((await get('/players/none')).status).toBe(404);
  });

  test('replace and remove requests; managers need delegation', async () => {
    const mgr = await h.createStaff(w.admin.token, ['team_manager']);
    expectStatus(await post(`/admin/franchises/${w.teamA._id}/staff`, { token: w.admin.token, body: { userId: mgr.user._id, staffRole: 'team_manager' } }), 200);
    const mgrToken = await h.staffLogin(mgr.email, mgr.password);
    expect((await post(`/franchise/${w.teamA._id}/squad-requests`, { token: mgrToken, body: { seasonId: w.season._id, type: 'add', registrationId: p2.registration._id, reason: 'x' } })).status).toBe(403);
    const rep = expectStatus(await post(`/franchise/${w.teamA._id}/squad-requests`, { token: w.ownerA.token, body: { seasonId: w.season._id, type: 'replace', registrationId: p2.registration._id, replaceRegistrationId: p1.registration._id, reason: 'Injury replacement' } }), 201).body;
    expectStatus(await post(`/admin/squad-requests/${rep._id}/decision`, { token: w.admin.token, body: { decision: 'approve' } }), 200);
    const sq = expectStatus(await get(`/franchise/${w.teamA._id}/squad`, { token: w.ownerA.token, query: { seasonId: w.season._id } }), 200).body.items;
    expect(sq.find((x) => x.registrationId === p1.registration._id).status).toBe('released');
    expect(sq.find((x) => x.registrationId === p2.registration._id).status).toBe('active');
    const rm = expectStatus(await post(`/franchise/${w.teamA._id}/squad-requests`, { token: w.ownerA.token, body: { seasonId: w.season._id, type: 'remove', registrationId: p2.registration._id, reason: 'Released' } }), 201).body;
    expectStatus(await post(`/admin/squad-requests/${rm._id}/decision`, { token: w.admin.token, body: { decision: 'approve' } }), 200);
    const back = expectStatus(await post(`/franchise/${w.teamA._id}/squad-requests`, { token: w.ownerA.token, body: { seasonId: w.season._id, type: 'add', registrationId: p2.registration._id, listType: 'reserve', reason: 'Back as reserve' } }), 201).body;
    expectStatus(await post(`/admin/squad-requests/${back._id}/decision`, { token: w.admin.token, body: { decision: 'approve' } }), 200);
    expect((await post('/admin/squad-requests/none/decision', { token: w.admin.token, body: { decision: 'approve' } })).status).toBe(404);
    const unapproved = await registerPlayer(w, { district: w.d1, name: 'Not Approved Yet' });
    expect((await post(`/franchise/${w.teamA._id}/squad-requests`, { token: w.ownerA.token, body: { seasonId: w.season._id, type: 'add', registrationId: unapproved.registration._id, reason: 'x' } })).status).toBe(422);
  });

  test('injury blocks availability until medical clearance; clinical notes stay with medical staff', async () => {
    const med = await h.createStaff(w.admin.token, ['medical']);
    const regId = p2.registration._id;
    const inj = expectStatus(await post('/medical/injuries', { token: med.token, body: { registrationId: regId, seasonId: w.season._id, injuryDate: h.isoDate(-1), bodyArea: 'Hamstring', clinicalNotes: 'Grade 1 strain' } }), 201).body;
    expect((await post('/medical/injuries', { token: w.ownerA.token, body: { registrationId: regId, seasonId: w.season._id, injuryDate: h.isoDate(-1) } })).status).toBe(403);
    expect((await post('/medical/injuries', { token: med.token, body: { registrationId: p1.registration._id, seasonId: w.season._id, injuryDate: h.isoDate(-1) } })).status).toBe(400);
    const sq = expectStatus(await get(`/franchise/${w.teamA._id}/squad`, { token: w.ownerA.token, query: { seasonId: w.season._id } }), 200).body.items;
    const row = sq.find((x) => x.registrationId === regId && x.status === 'reserve');
    expect(row.availability.available).toBe(false);
    expect(JSON.stringify(row)).not.toMatch(/Grade 1 strain/);
    expect((await put(`/franchise/${w.teamA._id}/players/${regId}/availability`, { token: w.ownerA.token, body: { seasonId: w.season._id, available: true } })).status).toBe(409);
    const list = expectStatus(await get('/medical/injuries', { token: med.token, query: { franchiseId: w.teamA._id, status: 'active' } }), 200).body;
    expect(list.items[0].clinicalNotes).toBe('Grade 1 strain');
    expectStatus(await patch(`/medical/injuries/${inj._id}`, { token: med.token, body: { fitnessClearance: 'cleared', returnToPlayStage: 6, status: 'closed' } }), 200);
    expect((await patch('/medical/injuries/none', { token: med.token, body: { status: 'closed' } })).status).toBe(404);
    const av = expectStatus(await put(`/franchise/${w.teamA._id}/players/${regId}/availability`, { token: w.ownerA.token, body: { seasonId: w.season._id, available: false, reason: 'travel', note: 'Exams', expectedReviewDate: h.isoDate(7) } }), 200).body;
    expect(av.available).toBe(false);
    expect((await put(`/franchise/${w.teamA._id}/players/${p1.registration._id}/availability`, { token: w.ownerA.token, body: { seasonId: w.season._id, available: true } })).status).toBe(404);
    const dash = expectStatus(await get(`/franchise/${w.teamA._id}/dashboard`, { token: w.ownerA.token, query: { seasonId: w.season._id } }), 200).body;
    expect(dash.squad.reserve).toBe(1);
    expect(dash.outstandingActions.unavailablePlayers).toBe(1);
    expect((await get(`/franchise/${w.teamB._id}/dashboard`, { token: w.ownerA.token, query: { seasonId: w.season._id } })).status).toBe(403);
  });
});
