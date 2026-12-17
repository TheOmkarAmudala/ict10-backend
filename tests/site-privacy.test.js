'use strict';
const h = require('./helpers');
const { buildWorld } = require('./world');

const { get, post, put, patch, expectStatus } = h;
let w; let fan;

beforeAll(async () => {
  await h.start();
  w = await buildWorld({ playersPerTeam: 1 });
  fan = await h.otpUser('fan', 'Privacy Fan');
});
afterAll(() => h.stop('site-privacy'));

describe('about page, partners, sitemap', () => {
  test('admins set the About page and grievance officer; the public reads it', async () => {
    expect((await get('/public/about')).body).toEqual({});
    expect((await put('/admin/site-settings', { token: fan.token, body: { about: 'x' } })).status).toBe(403);
    expect((await put('/admin/site-settings', { token: w.admin.token, body: {} })).status).toBe(400);
    const s = expectStatus(await put('/admin/site-settings', {
      token: w.admin.token,
      body: { about: 'Indian Cricket League T10', mission: 'Grassroots cricket', contact: { email: 'hello@example.org', phone: '+919876543210' }, grievanceOfficer: { name: 'G Officer', email: 'grievance@example.org' } },
    }), 200).body;
    expect(s).toMatchObject({ about: 'Indian Cricket League T10', grievanceOfficer: { name: 'G Officer' } });
    expect(s).not.toHaveProperty('updatedBy');
    expectStatus(await put('/admin/site-settings', { token: w.admin.token, body: { vision: 'T10 in every district' } }), 200);
    const pub = expectStatus(await get('/public/about'), 200).body;
    expect(pub).toMatchObject({ about: 'Indian Cricket League T10', vision: 'T10 in every district' });
  });

  test('partners are listed by tier and can be hidden', async () => {
    const assoc = expectStatus(await post('/admin/partners', { token: w.admin.token, body: { name: 'Assoc Co', tier: 'associate', logoUrl: 'https://example.org/a.png', seasonId: w.season._id } }), 201).body;
    expectStatus(await post('/admin/partners', { token: w.admin.token, body: { name: 'Title Co', tier: 'title', logoUrl: 'https://example.org/t.png', seasonId: w.season._id } }), 201);
    expect((await post('/admin/partners', { token: w.admin.token, body: { name: 'No tier', logoUrl: 'https://example.org/x.png' } })).status).toBe(400);
    let list = expectStatus(await get('/partners', { query: { seasonId: w.season._id } }), 200).body.items;
    expect(list.map((p) => p.name)).toEqual(['Title Co', 'Assoc Co']);
    expectStatus(await patch(`/admin/partners/${assoc._id}`, { token: w.admin.token, body: { active: false } }), 200);
    list = expectStatus(await get('/partners'), 200).body.items;
    expect(list.map((p) => p.name)).toEqual(['Title Co']);
    expect((await patch(`/admin/partners/${h.nextMobile().slice(0, 0)}00000000-0000-4000-8000-000000000000`, { token: w.admin.token, body: { active: true } })).status).toBe(404);
  });

  test('the sitemap lists seasons, teams and public players', async () => {
    const sm = expectStatus(await get('/public/sitemap'), 200).body;
    expect(sm.urls.some((u) => u.path === `/teams/${w.teamA._id}`)).toBe(true);
    expect(sm.urls.some((u) => u.path === `/seasons/${w.season._id}`)).toBe(true);
    expect(sm.urls.some((u) => u.type === 'player')).toBe(true);
    expect(sm.count).toBe(sm.urls.length);
  });
});

describe('analytics events', () => {
  test('events are accepted without personal data and summarised as a funnel', async () => {
    const send = (name, anonymousId, properties, token) => post('/analytics/events', { token, body: { name, anonymousId, properties } });
    expect((await send('page_view', 'a1', { email: 'me@example.org' })).status).toBe(400);
    expect((await send('page_view', 'a1', { phone: '+919876543210' })).status).toBe(400);
    expect((await send('not_an_event', 'a1')).status).toBe(400);
    expectStatus(await send('registration_started', 'a1', { step: 1 }), 202);
    expectStatus(await send('registration_started', 'a2', {}, fan.token), 202);
    expectStatus(await send('registration_submitted', 'a1', { ok: true }), 202);
    const s = expectStatus(await get('/admin/analytics/events/summary', { token: w.admin.token, query: { from: h.isoDate(-1), to: h.isoDate(1) } }), 200).body;
    expect(s).toMatchObject({ total: 3, uniqueVisitors: 2, byName: { registration_started: 2, registration_submitted: 1 } });
    expect(s.funnel[0]).toEqual({ step: 'registration_started', count: 2, conversionFromPrevious: null });
    expect(s.funnel[1]).toEqual({ step: 'registration_submitted', count: 1, conversionFromPrevious: 50 });
    expect(s.funnel[2].conversionFromPrevious).toBe(0);
    expect(s.funnel[3].conversionFromPrevious).toBeNull();
    const none = expectStatus(await get('/admin/analytics/events/summary', { token: w.admin.token, query: { from: h.isoDate(5) } }), 200).body;
    expect(none.total).toBe(0);
    expect(expectStatus(await get('/admin/analytics/events/summary', { token: w.admin.token }), 200).body.total).toBe(3);
    expect((await get('/admin/analytics/events/summary', { token: fan.token })).status).toBe(403);
  });
});

describe('email verification', () => {
  test('a code is sent and confirms the address; wrong codes are counted', async () => {
    expect((await post('/auth/email/verify/request', { token: fan.token })).status).toBe(422);
    expect((await post('/auth/email/verify', { token: fan.token, body: { code: '123456' } })).status).toBe(401);
    expectStatus(await patch('/auth/me', { token: fan.token, body: { email: 'privacy.fan@example.org' } }), 200);
    const r = expectStatus(await post('/auth/email/verify/request', { token: fan.token }), 200).body;
    expect(r).toMatchObject({ sent: true, email: 'privacy.fan@example.org' });
    expect(r.devCode).toMatch(/^\d{6}$/);
    const wrong = r.devCode === '000000' ? '111111' : '000000';
    expect((await post('/auth/email/verify', { token: fan.token, body: { code: wrong } })).status).toBe(401);
    expect((await post('/auth/email/verify', { token: fan.token, body: { code: 'abc' } })).status).toBe(400);
    const ok = expectStatus(await post('/auth/email/verify', { token: fan.token, body: { code: r.devCode } }), 200).body;
    expect(ok).toMatchObject({ verified: true, email: 'privacy.fan@example.org' });
    expect((await post('/auth/email/verify/request', { token: fan.token })).status).toBe(409);
    expect((await post('/auth/email/verify', { token: fan.token, body: { code: r.devCode } })).status).toBe(401);
    const me = expectStatus(await get('/auth/me', { token: fan.token }), 200).body;
    expect(me.emailVerified).toBe(true);
  });

  test('too many wrong codes lock the code', async () => {
    const u = await h.otpUser('fan', 'Locked Out');
    expectStatus(await patch('/auth/me', { token: u.token, body: { email: 'locked.out@example.org' } }), 200);
    const r = expectStatus(await post('/auth/email/verify/request', { token: u.token }), 200).body;
    const wrong = r.devCode === '000000' ? '111111' : '000000';
    for (let i = 0; i < 5; i++) expect((await post('/auth/email/verify', { token: u.token, body: { code: wrong } })).status).toBe(401); // eslint-disable-line no-await-in-loop
    expect((await post('/auth/email/verify', { token: u.token, body: { code: r.devCode } })).status).toBe(429);
    const max = require('../src/config').otp.maxRequestsPerHour; // eslint-disable-line global-require
    for (let i = 1; i < max; i++) expectStatus(await post('/auth/email/verify/request', { token: u.token }), 200); // eslint-disable-line no-await-in-loop
    expect((await post('/auth/email/verify/request', { token: u.token })).status).toBe(429);
  });
});

describe('consents, data export and deletion', () => {
  test('a player sees consents, withdraws them, and the profile is hidden', async () => {
    const p = w.players.A[0];
    const c = expectStatus(await get('/me/consents', { token: p.token }), 200).body;
    expect(c.current.registrations[0]).toMatchObject({ registrationId: p.registration._id, publicProfile: true, mediaRelease: true });
    expect(c.history.length).toBeGreaterThan(0);
    expectStatus(await post('/me/consents/withdraw', { token: p.token, body: { type: 'marketing' } }), 200);
    const pp = expectStatus(await post('/me/consents/withdraw', { token: p.token, body: { type: 'publicProfile', registrationId: p.registration._id, reason: 'Privacy' } }), 200).body;
    expect(pp.applied).toEqual([p.registration._id]);
    expect((await get(`/players/${p.registration._id}`)).status).toBe(404);
    expectStatus(await post('/me/consents/withdraw', { token: p.token, body: { type: 'mediaRelease' } }), 200);
    const after = expectStatus(await get('/me/consents', { token: p.token }), 200).body;
    expect(after.current).toMatchObject({ marketing: false });
    expect(after.current.registrations[0]).toMatchObject({ publicProfile: false, mediaRelease: false });
    expect((await post('/me/consents/withdraw', { token: fan.token, body: { type: 'publicProfile' } })).status).toBe(404);
    expect((await post('/me/consents/withdraw', { token: fan.token, body: { type: 'terms' } })).status).toBe(400);
  });

  test('the data export holds my account, registrations and consents', async () => {
    const p = w.players.A[0];
    const res = expectStatus(await get('/me/data-export', { token: p.token }), 200);
    expect(res.headers['content-disposition']).toMatch(/attachment/);
    expect(res.body.account._id).toBe(p.user._id);
    expect(res.body.account).not.toHaveProperty('passwordHash');
    expect(res.body.registrations).toHaveLength(1);
    expect(res.body.consents.length).toBeGreaterThan(0);
  });

  test('deletion requests are reviewed by an admin and anonymise the account', async () => {
    const p = w.players.B[0];
    const dr = expectStatus(await post('/me/deletion-requests', { token: p.token, body: { reason: 'Leaving' } }), 201).body;
    expect(dr).toMatchObject({ status: 'pending', ref: expect.stringMatching(/^DEL-/) });
    expect((await post('/me/deletion-requests', { token: p.token, body: {} })).status).toBe(409);
    expect(expectStatus(await get('/me/deletion-requests', { token: p.token }), 200).body.items).toHaveLength(1);
    expect(expectStatus(await get('/admin/deletion-requests', { token: w.admin.token, query: { status: 'pending' } }), 200).body.total).toBe(1);
    expect((await get('/admin/deletion-requests', { token: p.token })).status).toBe(403);
    expect((await post(`/admin/deletion-requests/${dr._id}/decision`, { token: w.admin.token, body: { decision: 'reject' } })).status).toBe(400);

    const own = expectStatus(await post('/me/deletion-requests', { token: w.admin.token, body: {} }), 201).body;
    expect((await post(`/admin/deletion-requests/${own._id}/decision`, { token: w.admin.token, body: { decision: 'reject', reason: 'Own' } })).status).toBe(403);
    expectStatus(await post(`/admin/deletion-requests/${own._id}/decision`, { token: w.root.token, body: { decision: 'reject', reason: 'Staff account' } }), 200);
    expect((await post(`/admin/deletion-requests/${own._id}/decision`, { token: w.root.token, body: { decision: 'reject', reason: 'Again' } })).status).toBe(409);

    const done = expectStatus(await post(`/admin/deletion-requests/${dr._id}/decision`, { token: w.admin.token, body: { decision: 'complete' } }), 200).body;
    expect(done).toMatchObject({ status: 'completed', summary: { registrations: 1 } });
    expect(done.retained.length).toBe(2);
    expect((await get('/auth/me', { token: p.token })).status).toBe(401);
    const reg = expectStatus(await get(`/registrations/${p.registration._id}`, { token: w.admin.token }), 200).body;
    expect(reg.profile.fullName).toBe('Deleted user');
    expect(reg.profile.email).toBeUndefined();
    expect((await post('/admin/deletion-requests/00000000-0000-4000-8000-000000000000/decision', { token: w.admin.token, body: { decision: 'complete' } })).status).toBe(404);
  });
});
