'use strict';
const h = require('./helpers');
const { buildWorld, registrationBody } = require('./world');
const storage = require('../src/services/storage');

const { get, post, put, patch, expectStatus } = h;
let w; let media1; let media2; let fan; let fan2; let kid;

async function upload(token, { type = 'photo', contentType = 'image/png', bytes = Buffer.from('fake-png-bytes'), fileName = 'photo.png', send } = {}) {
  const r = expectStatus(await post('/media/uploads', { token, body: { fileName, contentType, sizeBytes: bytes.length, type } }), 201).body;
  const res = await h.request(h.getApp()).put(r.upload.url).set('Content-Type', contentType).send(send || bytes);
  return { asset: r.asset, url: r.upload.url, res };
}

beforeAll(async () => {
  await h.start();
  w = await buildWorld({ playersPerTeam: 1 });
  media1 = await h.createStaff(w.admin.token, ['media'], { name: 'Media One' });
  media2 = await h.createStaff(w.admin.token, ['media'], { name: 'Media Two' });
  fan = await h.otpUser('fan', 'Fan One');
  fan2 = await h.otpUser('fan', 'Fan Two');
  kid = await h.otpUser('player', 'Junior Player');
  const body = registrationBody({ seasonId: w.season._id, stateId: w.state._id, districtId: w.d1._id, name: 'Junior Player', dob: h.isoDate(-15 * 365) });
  body.guardian = { name: 'Parent Person', mobile: h.nextMobile(), relationship: 'mother', consentGiven: true };
  expectStatus(await post('/registrations', { token: kid.token, body }), 201);
});
afterAll(() => h.stop('media-comms-admin'));

describe('media library', () => {
  let photo; let doc;

  test('uploads go through signed URLs, size and type checks and a virus scan', async () => {
    expect((await post('/media/uploads', { token: fan.token, body: { fileName: 'x.png', contentType: 'image/png', sizeBytes: 10, type: 'photo' } })).status).toBe(403);
    expect((await post('/media/uploads', { token: fan.token, body: { fileName: 'x.exe', contentType: 'application/x-msdownload', sizeBytes: 10 } })).status).toBe(400);
    doc = await upload(fan.token, { type: 'document', contentType: 'application/pdf', fileName: 'id.pdf', bytes: Buffer.from('%PDF-1.4 test') });
    expect(doc.res.status).toBe(200);
    expect(doc.res.body).toMatchObject({ status: 'uploaded', scan: { status: 'clean' } });
    expect((await h.request(h.getApp()).put(doc.url).set('Content-Type', 'application/pdf').send(Buffer.from('%PDF again')))).toHaveProperty('status', 409);

    const r = expectStatus(await post('/media/uploads', { token: media1.token, body: { fileName: 'six.png', contentType: 'image/png', sizeBytes: 14, type: 'photo', title: 'Winning six' } }), 201).body;
    const raw = (url, type, bytes) => h.request(h.getApp()).put(url).set('Content-Type', type).send(bytes);
    expect((await raw(r.upload.url.replace(/sig=[0-9a-f]+/, `sig=${'0'.repeat(64)}`), 'image/png', Buffer.from('fake-png-bytes'))).status).toBe(403);
    expect((await raw(r.upload.url.replace('action=put', 'action=get'), 'image/png', Buffer.from('fake-png-bytes'))).status).toBe(403);
    expect((await raw(r.upload.url, 'image/jpeg', Buffer.from('fake-png-bytes'))).status).toBe(400);
    expect((await raw(r.upload.url, 'image/png', Buffer.from('this is far too long'))).status).toBe(400);
    expect((await raw(r.upload.url, 'image/png', Buffer.alloc(0))).status).toBe(400);
    expect((await raw(r.upload.url, 'image/png', Buffer.from('fake-png-bytes'))).body.status).toBe('uploaded');
    photo = r.asset;
    expect((await h.request(h.getApp()).get(r.upload.url)).status).toBe(403);

    const spy = jest.spyOn(storage, 'virusScan').mockResolvedValueOnce({ status: 'infected', engine: 'mock-scanner' });
    const bad = await upload(media1.token, {});
    spy.mockRestore();
    expect(bad.res.body.status).toBe('quarantined');
    expect((await patch(`/media/assets/${bad.asset._id}`, { token: media1.token, body: { title: 'x' } })).status).toBe(409);
  });

  test('assets are tagged, reviewed by a second person, cleared for releases and published', async () => {
    const tagged = expectStatus(await patch(`/media/assets/${photo._id}`, {
      token: media1.token,
      body: { seasonId: w.season._id, franchiseIds: [w.teamA._id], playerIds: [w.players.A[0].registration._id], tags: ['six', 'final over'], visibility: 'public', photographer: 'Staff', rights: { licence: 'League owned', territory: 'Worldwide', platforms: ['web', 'instagram'], expiresAt: h.daysFromNow(10).toISOString(), releasesObtained: false } },
    }), 200).body;
    expect(tagged.status).toBe('tagged');
    expect((await patch(`/media/assets/${photo._id}`, { token: fan.token, body: { title: 'x' } })).status).toBe(403);
    expect((await patch('/media/assets/missing', { token: media1.token, body: { title: 'x' } })).status).toBe(404);
    const tr = (token, to) => post(`/media/assets/${photo._id}/transition`, { token, body: { to, note: `to ${to}` } });
    expect((await tr(media1.token, 'published')).status).toBe(409);
    expectStatus(await tr(media1.token, 'in_review'), 200);
    expect((await tr(media1.token, 'approved')).status).toBe(403);
    expectStatus(await tr(media2.token, 'approved'), 200);
    expect((await tr(media2.token, 'published')).status).toBe(422);
    expectStatus(await patch(`/media/assets/${photo._id}`, { token: media1.token, body: { rights: { licence: 'League owned', territory: 'Worldwide', platforms: ['web'], expiresAt: h.daysFromNow(10).toISOString(), releasesObtained: true } } }), 200);
    const pub = expectStatus(await tr(media2.token, 'published'), 200).body;
    expect(pub.workflow.map((x) => x.to)).toEqual(['in_review', 'approved', 'published']);
    expect((await post('/media/assets/missing/transition', { token: media1.token, body: { to: 'in_edit' } })).status).toBe(404);
  });

  test('visibility, gallery, licensed downloads and the download log', async () => {
    const gallery = expectStatus(await get('/media/public', { query: { type: 'photo', seasonId: w.season._id, franchiseId: w.teamA._id } }), 200).body.items;
    expect(gallery.map((a) => a._id)).toEqual([photo._id]);
    const mine = expectStatus(await get('/media/assets', { token: fan.token }), 200).body.items.map((a) => a._id);
    expect(mine).toEqual(expect.arrayContaining([photo._id, doc.asset._id]));
    expect(expectStatus(await get('/media/assets', { token: media1.token, query: { status: 'quarantined', type: 'photo' } }), 200).body.items).toHaveLength(1);
    expect(expectStatus(await get('/media/assets', { token: fan2.token, query: { franchiseId: w.teamA._id } }), 200).body.items.map((a) => a._id)).toEqual([photo._id]);
    expect(expectStatus(await get(`/media/assets/${photo._id}`, { token: fan2.token }), 200).body.rights.licence).toBe('League owned');
    expect((await get(`/media/assets/${doc.asset._id}`, { token: fan2.token })).status).toBe(404);

    expect((await post(`/media/assets/${photo._id}/download`, { token: fan2.token, body: {} })).status).toBe(400);
    const link = expectStatus(await post(`/media/assets/${photo._id}/download`, { token: fan2.token, body: { acceptLicence: true, purpose: 'Fan page' } }), 200).body;
    expect(link.licence.territory).toBe('Worldwide');
    const file = await h.request(h.getApp()).get(link.url).buffer(true).parse((res, cb) => { const c = []; res.on('data', (d) => c.push(d)); res.on('end', () => cb(null, Buffer.concat(c))); });
    expect(file.status).toBe(200);
    expect(file.headers['content-disposition']).toBe('attachment');
    expect(file.body.toString()).toBe('fake-png-bytes');
    expect((await h.request(h.getApp()).get(link.url.replace(/expires=\d+/, 'expires=1000'))).status).toBe(403);
    expect(expectStatus(await get('/admin/media/downloads', { token: w.admin.token, query: { assetId: photo._id } }), 200).body.items).toHaveLength(1);
    expect(expectStatus(await get('/admin/media/rights-expiring', { token: media1.token, query: { days: 30 } }), 200).body.items.map((a) => a._id)).toEqual([photo._id]);
    expect(expectStatus(await get('/admin/media/rights-expiring', { token: media1.token, query: { days: 5 } }), 200).body.items).toHaveLength(0);
  });

  test('an admin can take an asset down', async () => {
    expect((await post(`/media/assets/${photo._id}/takedown`, { token: media1.token, body: { reason: 'x' } })).status).toBe(403);
    expect(expectStatus(await post(`/media/assets/${photo._id}/takedown`, { token: w.admin.token, body: { reason: 'Player withdrew consent' } }), 200).body.status).toBe('taken_down');
    expect(expectStatus(await get('/media/public'), 200).body.items).toHaveLength(0);
    expect((await post(`/media/assets/${photo._id}/download`, { token: fan2.token, body: { acceptLicence: true } })).status).toBe(404);
    expect((await post(`/media/assets/${photo._id}/transition`, { token: media1.token, body: { to: 'published' } })).status).toBe(409);
    expect((await post('/media/assets/missing/takedown', { token: w.admin.token, body: { reason: 'x' } })).status).toBe(404);
  });
});

describe('notifications, support, news and policies', () => {
  test('support tickets work for guests and signed-in users and notify on staff replies', async () => {
    const guest = expectStatus(await post('/support/tickets', { body: { category: 'payment', subject: 'Paid twice', message: 'I was charged twice', contactEmail: 'guest@example.org' } }), 201).body;
    expect(guest.ref).toMatch(/^TKT-/);
    expect((await post('/support/tickets', { body: { category: 'other', subject: 'x', message: 'x' } })).status).toBe(400);
    const t = expectStatus(await post('/support/tickets', { token: fan.token, body: { category: 'kit', subject: 'Wrong size', message: 'Got L instead of M', contactMobile: fan.mobile } }), 201).body;
    expect(expectStatus(await get('/support/tickets/me', { token: fan.token }), 200).body.items.map((x) => x._id)).toEqual([t._id]);
    expect((await post(`/support/tickets/${t._id}/messages`, { token: fan2.token, body: { body: 'hi' } })).status).toBe(404);
    expectStatus(await post(`/support/tickets/${t._id}/messages`, { token: fan.token, body: { body: 'Photo of the label attached' } }), 200);
    expect(expectStatus(await post(`/support/tickets/${t._id}/messages`, { token: w.admin.token, body: { body: 'An exchange is on its way' } }), 200).body.status).toBe('awaiting_user');
    expect(expectStatus(await get('/admin/support/tickets', { token: w.admin.token, query: { status: 'awaiting_user', category: 'kit' } }), 200).body.items.map((x) => x._id)).toEqual([t._id]);
    expectStatus(await patch(`/admin/support/tickets/${t._id}`, { token: w.admin.token, body: { status: 'closed', assigneeId: w.admin.user._id } }), 200);
    expect((await post(`/support/tickets/${t._id}/messages`, { token: fan.token, body: { body: 'thanks' } })).status).toBe(409);
    expect((await patch('/admin/support/tickets/missing', { token: w.admin.token, body: { status: 'closed' } })).status).toBe(404);
  });

  test('in-app notifications can be read and marked as read', async () => {
    const inbox = expectStatus(await get('/notifications/me', { token: fan.token, query: { unreadOnly: true } }), 200).body;
    expect(inbox.unread).toBe(1);
    expect(inbox.items[0]).toMatchObject({ subject: expect.stringMatching(/^Reply on TKT-/), body: 'An exchange is on its way' });
    expect((await post('/notifications/me/read', { token: fan.token, body: { all: true, ids: [inbox.items[0]._id] } })).status).toBe(400);
    expect(expectStatus(await post('/notifications/me/read', { token: fan.token, body: { ids: [inbox.items[0]._id] } }), 200).body.updated).toBe(1);
    expect(expectStatus(await post('/notifications/me/read', { token: fan.token, body: { all: true } }), 200).body.updated).toBe(0);
    expect(expectStatus(await get('/notifications/me', { token: fan.token }), 200).body.unread).toBe(0);
  });

  test('preferences record marketing consent and keep marketing off for minors', async () => {
    expect(expectStatus(await get('/notifications/preferences', { token: fan.token }), 200).body).toMatchObject({ marketing: false });
    expectStatus(await put('/notifications/preferences', { token: fan.token, body: { marketing: true, whatsapp: true, favouriteFranchiseIds: [w.teamA._id] } }), 200);
    expect(expectStatus(await get('/notifications/preferences', { token: fan.token }), 200).body).toMatchObject({ marketing: true, matchAlerts: true, favouriteFranchiseIds: [w.teamA._id] });
    expectStatus(await put('/notifications/preferences', { token: fan2.token, body: { marketing: false, whatsapp: false } }), 200);
    expect((await put('/notifications/preferences', { token: kid.token, body: { marketing: true, whatsapp: false } })).status).toBe(422);
    expectStatus(await put('/notifications/preferences', { token: kid.token, body: { marketing: false, whatsapp: false } }), 200);
  });

  test('templates and announcements respect opt-outs', async () => {
    expect((await post('/admin/notification-templates', { token: w.admin.token, body: { key: 'login_otp', channel: 'sms', category: 'marketing', body: 'x' } })).status).toBe(422);
    expectStatus(await post('/admin/notification-templates', { token: w.admin.token, body: { key: 'promo.kit', channel: 'in_app', category: 'marketing', subject: 'New {{item}}', body: 'The {{item}} is out at {{price}}' } }), 200);
    expectStatus(await post('/admin/notification-templates', { token: w.admin.token, body: { key: 'match.reminder', channel: 'whatsapp', category: 'match_alerts', body: 'Match {{no}} starts soon' } }), 200);
    expect(expectStatus(await get('/admin/notification-templates', { token: w.admin.token }), 200).body.items.map((t) => t.key)).toEqual(['match.reminder', 'promo.kit']);
    const send = (body) => post('/admin/announcements', { token: w.admin.token, body });
    expect((await send({ templateKey: 'nope', audience: { roles: ['fan'] } })).status).toBe(404);
    expect((await send({ templateKey: 'promo.kit', audience: {} })).status).toBe(400);
    const dry = expectStatus(await send({ templateKey: 'promo.kit', vars: { item: 'jersey', price: 999 }, audience: { roles: ['fan', 'player'] }, dryRun: true }), 200).body;
    expect(dry).toMatchObject({ recipients: 1, dryRun: true });
    expect(dry.skipped.minors).toBe(1);
    const real = expectStatus(await send({ templateKey: 'promo.kit', vars: { item: 'jersey', price: 999 }, audience: { favouriteFranchiseId: w.teamA._id } }), 200).body;
    expect(real.recipients).toBe(1);
    const msg = expectStatus(await get('/notifications/me', { token: fan.token }), 200).body.items.find((m) => m.category === 'marketing');
    expect(msg).toMatchObject({ subject: 'New jersey', body: 'The jersey is out at 999' });
    const wa = expectStatus(await send({ templateKey: 'match.reminder', vars: { no: 1 }, audience: { roles: ['fan'] } }), 200).body;
    expect(wa).toMatchObject({ recipients: 1, skipped: { optedOut: 1 } });
    expect(expectStatus(await send({ templateKey: 'match.reminder', audience: { seasonId: w.season._id, franchiseId: w.teamA._id } }), 200).body.recipients).toBe(0);
  });

  test('news needs a second editor to publish and sponsored posts must be labelled', async () => {
    const a = expectStatus(await post('/admin/news', { token: media1.token, body: { title: 'Season one launches!', summary: 'Trials open', body: 'Full story', category: 'league', franchiseIds: [w.teamA._id] } }), 201).body;
    expect(a).toMatchObject({ slug: 'season-one-launches', status: 'draft' });
    const dup = expectStatus(await post('/admin/news', { token: media1.token, body: { title: 'Season one launches!', summary: 's', body: 'b', category: 'league' } }), 201).body;
    expect(dup.slug).not.toBe(a.slug);
    expect((await post('/admin/news', { token: fan.token, body: { title: 'x', summary: 's', body: 'b', category: 'league' } })).status).toBe(403);
    const ed = (id, token, body) => patch(`/admin/news/${id}`, { token, body });
    expect((await ed(a._id, media2.token, { status: 'published' })).status).toBe(409);
    expectStatus(await ed(a._id, media1.token, { status: 'in_review', summary: 'Trials open in every district' }), 200);
    expect((await ed(a._id, media1.token, { status: 'published' })).status).toBe(403);
    expect(expectStatus(await ed(a._id, media2.token, { status: 'published' }), 200).body.publishedBy).toBe(media2.user._id);
    const sp = expectStatus(await post('/admin/news', { token: media1.token, body: { title: 'New kit unveiled', summary: 's', body: 'b', category: 'sponsor', sponsored: true } }), 201).body;
    expectStatus(await ed(sp._id, media1.token, { status: 'in_review' }), 200);
    expect((await ed(sp._id, media2.token, { status: 'published' })).status).toBe(422);
    expectStatus(await ed(sp._id, w.root.token, { status: 'published', title: 'Partner feature: new kit unveiled' }), 200);
    expect((await ed('missing', media2.token, { title: 'x' })).status).toBe(404);
    const list = expectStatus(await get('/news', { query: { category: 'league', franchiseId: w.teamA._id } }), 200).body.items;
    expect(list.map((n) => n.slug)).toEqual(['season-one-launches']);
    expect(list[0].body).toBeUndefined();
    expect(expectStatus(await get('/news/season-one-launches'), 200).body.body).toBe('Full story');
    expect((await get(`/news/${dup.slug}`)).status).toBe(404);
  });

  test('policies keep every version', async () => {
    const pol = (body) => post('/admin/policies', { token: w.admin.token, body: { key: 'terms', title: 'Terms of use', body: 'v text', effectiveFrom: h.isoDate(0), changeSummary: 'Initial', ...body } });
    expect(expectStatus(await pol({}), 201).body.version).toBe(1);
    expect(expectStatus(await pol({ body: 'Updated terms', changeSummary: 'Refund window' }), 201).body.version).toBe(2);
    expect((await pol({ key: 'cookies' })).status).toBe(400);
    expect(expectStatus(await get('/policies'), 200).body.items).toEqual([expect.objectContaining({ key: 'terms', version: 2 })]);
    expect(expectStatus(await get('/policies/terms'), 200).body.body).toBe('Updated terms');
    expect(expectStatus(await get('/policies/terms', { query: { version: 1 } }), 200).body.body).toBe('v text');
    expect((await get('/policies/privacy')).status).toBe(404);
  });
});

describe('admin dashboard, audit trail, reports and home page', () => {
  test('dashboard counts and alerts', async () => {
    const d = expectStatus(await get('/admin/dashboard', { token: w.admin.token, query: { seasonId: w.season._id } }), 200).body;
    expect(d.registrations).toMatchObject({ total: 3, minorsAwaitingGuardian: 1 });
    expect(d).toHaveProperty('commercial.openLeads', 0);
    expect(d.revenue.registrationAndKitPaise).toBe(0);
    expect(expectStatus(await get('/admin/dashboard', { token: w.admin.token }), 200).body.registrations.total).toBe(3);
    expect((await get('/admin/dashboard', { token: fan.token })).status).toBe(403);
  });

  test('audit trail search and tamper check', async () => {
    const logs = expectStatus(await get('/admin/audit-logs', { token: w.admin.token, query: { entity: 'media_asset', action: 'media.takedown' } }), 200).body.items;
    expect(logs).toHaveLength(1);
    expect(logs[0].reason).toBe('Player withdrew consent');
    expect(expectStatus(await get('/admin/audit-logs', { token: w.admin.token, query: { actorId: media2.user._id, from: h.daysFromNow(-1).toISOString(), to: h.daysFromNow(1).toISOString(), limit: 5 } }), 200).body.items.length).toBeGreaterThan(0);
    expect((await get('/admin/audit-logs/verify', { token: w.admin.token })).status).toBe(403);
    const v = expectStatus(await get('/admin/audit-logs/verify', { token: w.root.token }), 200).body;
    expect(v.valid).toBe(true);
    expect(v.checked).toBeGreaterThan(20);
  });

  test('reports download as CSV or JSON', async () => {
    const csv = expectStatus(await get('/admin/reports/registrations', { token: w.admin.token, query: { seasonId: w.season._id } }), 200);
    expect(csv.headers['content-disposition']).toBe('attachment; filename="registrations.csv"');
    expect(csv.text.split('\n')[0]).toBe('registrationNo,fullName,district,franchise,application,payment,kit,sporting,createdAt');
    expect(csv.text).toMatch(/Junior Player/);
    for (const name of ['payments', 'fixtures', 'campaigns']) {
      // eslint-disable-next-line no-await-in-loop
      expect(Array.isArray(expectStatus(await get(`/admin/reports/${name}`, { token: w.admin.token, query: { format: 'json' } }), 200).body.items)).toBe(true);
    }
    expect((await get('/admin/reports/salaries', { token: w.admin.token })).status).toBe(400);
  });

  test('home page shows the open season, teams and news', async () => {
    const home = expectStatus(await get('/public/home'), 200).body;
    expect(home).toMatchObject({ registrationOpen: true, season: { _id: w.season._id } });
    expect(home.teams.map((t) => t.name)).toEqual(['Hyderabad Hawks', 'Warangal Warriors']);
    expect(home.news.map((n) => n.slug)).toEqual(expect.arrayContaining(['season-one-launches']));
  });
});
