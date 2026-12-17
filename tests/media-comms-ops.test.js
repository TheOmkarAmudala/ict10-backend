'use strict';
const h = require('./helpers');
const db = require('../src/db');
const { buildWorld } = require('./world');
const { runDue, unsubSig } = require('../src/modules/commsops');

const { get, post, put, patch, del, expectStatus } = h;
const ZERO = '00000000-0000-4000-8000-000000000000';
let w; let media1; let media2; let fan;

async function upload(token, { fileName = 'p.png', contentType = 'image/png', bytes = Buffer.from('PNGDATA1'), type = 'photo' } = {}) {
  const r = expectStatus(await post('/media/uploads', { token, body: { fileName, contentType, sizeBytes: bytes.length, type } }), 201).body;
  expectStatus(await h.request(h.getApp()).put(r.upload.url).set('Content-Type', contentType).send(bytes), 200);
  return r.asset._id;
}
const rights = (extra = {}) => ({ licence: 'League editorial', territory: 'India', platforms: ['instagram', 'youtube'], expiresAt: h.daysFromNow(30).toISOString(), releasesObtained: true, ...extra });
async function publish(id, extra = {}) {
  expectStatus(await patch(`/media/assets/${id}`, { token: media1.token, body: { visibility: 'public', rights: rights(), ...extra } }), 200);
  for (const [to, tok] of [['in_review', media1], ['approved', media2], ['published', media1]]) expectStatus(await post(`/media/assets/${id}/transition`, { token: tok.token, body: { to } }), 200);
}

beforeAll(async () => {
  await h.start();
  w = await buildWorld({ playersPerTeam: 0 });
  media1 = await h.createStaff(w.admin.token, ['media'], { name: 'Media One' });
  media2 = await h.createStaff(w.admin.token, ['media'], { name: 'Media Two' });
  fan = await h.otpUser('fan', 'Gallery Fan');
});
afterAll(() => h.stop('media-comms-ops'));

describe('media versions and renditions', () => {
  let asset;
  test('a new file version replaces the current one and the old one is kept', async () => {
    asset = await upload(media1.token, { bytes: Buffer.from('VERSION-1') });
    const v2 = await upload(media1.token, { bytes: Buffer.from('VERSION-2') });
    const dup = await upload(media1.token, { bytes: Buffer.from('VERSION-1') });
    expect((await post(`/media/assets/${asset}/versions`, { token: fan.token, body: { fileAssetId: v2 } })).status).toBe(403);
    expect((await post(`/media/assets/${asset}/versions`, { token: media1.token, body: { fileAssetId: asset } })).status).toBe(400);
    expect((await post(`/media/assets/${asset}/versions`, { token: media1.token, body: { fileAssetId: ZERO } })).status).toBe(400);
    expect((await post(`/media/assets/${ZERO}/versions`, { token: media1.token, body: { fileAssetId: v2 } })).status).toBe(404);
    expect((await post(`/media/assets/${asset}/versions`, { token: media1.token, body: { fileAssetId: dup } })).status).toBe(409);
    const pending = expectStatus(await post('/media/uploads', { token: media1.token, body: { fileName: 'x.png', contentType: 'image/png', sizeBytes: 5, type: 'photo' } }), 201).body.asset._id;
    expect((await post(`/media/assets/${asset}/versions`, { token: media1.token, body: { fileAssetId: pending } })).status).toBe(422);
    const r = expectStatus(await post(`/media/assets/${asset}/versions`, { token: media1.token, body: { fileAssetId: v2, note: 'Colour corrected' } }), 201).body;
    expect(r.version).toBe(2);
    expect((await post(`/media/assets/${asset}/versions`, { token: media1.token, body: { fileAssetId: v2 } })).status).toBe(422);
    const list = expectStatus(await get(`/media/assets/${asset}/versions`, { token: media2.token }), 200).body;
    expect(list.current.version).toBe(2);
    expect(list.previous.map((v) => v.version)).toEqual([1]);
    expect((await db.col('media_assets').findOne({ _id: v2 })).status).toBe('merged');
  });

  test('an earlier version can be restored, only while editable', async () => {
    expect((await post(`/media/assets/${asset}/versions/9/restore`, { token: media1.token })).status).toBe(404);
    const r = expectStatus(await post(`/media/assets/${asset}/versions/1/restore`, { token: media1.token }), 200).body;
    expect(r).toMatchObject({ version: 3, restoredFrom: 1 });
    const list = expectStatus(await get(`/media/assets/${asset}/versions`, { token: media1.token }), 200).body;
    expect(list.previous.map((v) => v.version).sort()).toEqual([2]);
    await publish(asset);
    expect((await post(`/media/assets/${asset}/versions/2/restore`, { token: media1.token })).status).toBe(409);
    const v4 = await upload(media1.token, { bytes: Buffer.from('VERSION-4') });
    expect((await post(`/media/assets/${asset}/versions`, { token: media1.token, body: { fileAssetId: v4 } })).status).toBe(409);
  });

  test('renditions attach, replace, list with links and delete', async () => {
    const thumb = await upload(media1.token, { bytes: Buffer.from('THUMB-1') });
    const pdf = await upload(media1.token, { fileName: 'a.pdf', contentType: 'application/pdf', bytes: Buffer.from('%PDF-1.4'), type: 'document' });
    expect((await put(`/media/assets/${asset}/renditions/thumbnail`, { token: media1.token, body: { fileAssetId: pdf } })).status).toBe(422);
    expect((await put(`/media/assets/${asset}/renditions/poster`, { token: media1.token, body: { fileAssetId: thumb } })).status).toBe(400);
    const r = expectStatus(await put(`/media/assets/${asset}/renditions/thumbnail`, { token: media1.token, body: { fileAssetId: thumb, width: 320, height: 180 } }), 200).body;
    expect(r.renditions).toEqual([expect.objectContaining({ kind: 'thumbnail', width: 320 })]);
    const thumb2 = await upload(media1.token, { bytes: Buffer.from('THUMB-2') });
    expectStatus(await put(`/media/assets/${asset}/renditions/thumbnail`, { token: media1.token, body: { fileAssetId: thumb2 } }), 200);
    expectStatus(await put(`/media/assets/${asset}/renditions/social_square`, { token: media1.token, body: { fileAssetId: pdf } }), 200);
    const pub = expectStatus(await get(`/media/assets/${asset}/renditions`), 200).body;
    expect(pub.items.map((x) => x.kind).sort()).toEqual(['social_square', 'thumbnail']);
    expect(pub.items[0].url).toContain('action=get');
    const file = await h.request(h.getApp()).get(pub.items.find((x) => x.kind === 'thumbnail').url);
    expect(file.status).toBe(200);
    expect(Buffer.from(file.body).toString()).toBe('THUMB-2');
    expectStatus(await del(`/media/assets/${asset}/renditions/social_square`, { token: media1.token }), 204);
    expect((await del(`/media/assets/${asset}/renditions/social_square`, { token: media1.token })).status).toBe(404);
    const priv = await upload(media1.token, { bytes: Buffer.from('PRIVATE') });
    expect((await get(`/media/assets/${priv}/renditions`, { token: fan.token })).status).toBe(404);
    expect(expectStatus(await get(`/media/assets/${priv}/renditions`, { token: media2.token }), 200).body.items).toEqual([]);
    await db.col('media_assets').updateOne({ _id: priv }, { $set: { status: 'taken_down' } });
    expect((await put(`/media/assets/${priv}/renditions/web`, { token: media1.token, body: { fileAssetId: thumb } })).status).toBe(409);
  });

  test('collections publish only public assets and log usage against the licence', async () => {
    const draftAsset = await upload(media1.token, { bytes: Buffer.from('DRAFT') });
    expect((await post('/admin/media/collections', { token: media1.token, body: { title: '!!!' } })).status).toBe(400);
    expect((await post('/admin/media/collections', { token: media1.token, body: { title: 'Bad', assetIds: [ZERO] } })).status).toBe(400);
    const c = expectStatus(await post('/admin/media/collections', { token: media1.token, body: { title: 'Final Night Gallery', seasonId: w.season._id, assetIds: [asset, draftAsset] } }), 201).body;
    expect(c.slug).toBe('final-night-gallery');
    expect((await post('/admin/media/collections', { token: media1.token, body: { title: 'Final night gallery' } })).status).toBe(409);
    expect((await patch(`/admin/media/collections/${c._id}`, { token: media1.token, body: { status: 'published' } })).status).toBe(422);
    expect((await patch(`/admin/media/collections/${c._id}`, { token: media1.token, body: { add: [ZERO] } })).status).toBe(400);
    expect((await patch(`/admin/media/collections/${ZERO}`, { token: media1.token, body: { title: 'x' } })).status).toBe(404);
    expect((await patch(`/admin/media/collections/${c._id}`, { token: media1.token, body: { remove: [asset, draftAsset], status: 'published' } })).status).toBe(422);
    const pubd = expectStatus(await patch(`/admin/media/collections/${c._id}`, { token: media1.token, body: { remove: [draftAsset], add: [asset], status: 'published', coverAssetId: asset } }), 200).body;
    expect(pubd.publishedAt).toBeTruthy();
    expect(expectStatus(await get('/media/collections', { query: { seasonId: w.season._id } }), 200).body.items).toEqual([expect.objectContaining({ slug: 'final-night-gallery', assetCount: 1 })]);
    expect(expectStatus(await get('/admin/media/collections', { token: media1.token, query: { status: 'published' } }), 200).body.total).toBe(1);
    expect(expectStatus(await get('/media/collections/final-night-gallery'), 200).body.items.map((x) => x._id)).toEqual([asset]);
    await db.col('media_assets').updateOne({ _id: asset }, { $set: { visibility: 'internal' } });
    expect(expectStatus(await get('/media/collections/final-night-gallery'), 200).body.items).toEqual([]);
    await db.col('media_assets').updateOne({ _id: asset }, { $set: { visibility: 'public' } });
    expect((await get('/media/collections/no-such'))).toHaveProperty('status', 404);

    const ok = expectStatus(await post(`/media/assets/${asset}/usages`, { token: fan.token, body: { platform: 'Instagram', usedOn: h.isoDate(1), url: 'https://instagram.com/p/x' } }), 201).body;
    expect(ok.flags).toEqual([]);
    const late = expectStatus(await post(`/media/assets/${asset}/usages`, { token: media1.token, body: { platform: 'TV', usedOn: h.isoDate(40) } }), 201).body;
    expect(late.flags.sort()).toEqual(['after_expiry', 'platform_not_licensed']);
    expect((await post(`/media/assets/${asset}/usages`, { token: fan.token, body: { platform: 'x', usedOn: h.isoDate(1), brandId: ZERO } })).status).toBe(403);
    expect((await post(`/media/assets/${draftAsset}/usages`, { token: fan.token, body: { platform: 'x', usedOn: h.isoDate(1) } })).status).toBe(404);
    expect(expectStatus(await post(`/media/assets/${draftAsset}/usages`, { token: media1.token, body: { platform: 'x', usedOn: h.isoDate(1) } }), 201).body.flags).toEqual(['no_licence']);
    expect(expectStatus(await get('/admin/media/usages', { token: media1.token, query: { flagged: true } }), 200).body.total).toBe(2);
    expect(expectStatus(await get('/admin/media/usages', { token: media1.token, query: { flagged: false, assetId: asset } }), 200).body.total).toBe(1);
  });
});

describe('communication operations', () => {
  test('push devices register, move between accounts, cap at ten and unregister', async () => {
    const tok = 'x'.repeat(30);
    const d = expectStatus(await post('/notifications/devices', { token: fan.token, body: { token: tok, platform: 'android', appVersion: '1.0.0' } }), 201).body;
    expect(d.token).toBeUndefined();
    expectStatus(await post('/notifications/devices', { token: fan.token, body: { token: tok, platform: 'android', appVersion: '1.0.1' } }), 201);
    expect(expectStatus(await get('/notifications/devices', { token: fan.token }), 200).body.items).toEqual([expect.objectContaining({ appVersion: '1.0.1' })]);
    expectStatus(await post('/notifications/devices', { token: media1.token, body: { token: tok, platform: 'android' } }), 201);
    expect(expectStatus(await get('/notifications/devices', { token: fan.token }), 200).body.items).toHaveLength(0);
    for (let i = 0; i < 11; i++) expectStatus(await post('/notifications/devices', { token: fan.token, body: { token: `device-token-number-${String(i).padStart(3, '0')}`, platform: 'ios' } }), 201);
    const mine = expectStatus(await get('/notifications/devices', { token: fan.token }), 200).body.items;
    expect(mine).toHaveLength(10);
    expect((await del(`/notifications/devices/${mine[0]._id}`, { token: media1.token })).status).toBe(404);
    expectStatus(await del(`/notifications/devices/${mine[0]._id}`, { token: fan.token }), 204);
    expect((await post('/notifications/devices', { token: fan.token, body: { token: 'short', platform: 'ios' } })).status).toBe(400);
  });

  test('signed unsubscribe links work without signing in and only for their own topic', async () => {
    expectStatus(await put('/notifications/preferences', { token: fan.token, body: { marketing: true, whatsapp: true, matchAlerts: true } }), 200);
    const link = expectStatus(await get('/notifications/unsubscribe-link', { token: fan.token, query: { topic: 'marketing' } }), 200).body;
    expect(link.url).toContain(`uid=${fan.user._id}`);
    expect((await post('/notifications/unsubscribe', { body: { uid: fan.user._id, topic: 'whatsapp', sig: link.sig } })).status).toBe(403);
    expect((await post('/notifications/unsubscribe', { body: { uid: ZERO, topic: 'marketing', sig: unsubSig(ZERO, 'marketing') } })).status).toBe(404);
    expectStatus(await post('/notifications/unsubscribe', { body: { uid: link.uid, topic: 'marketing', sig: link.sig } }), 200);
    expectStatus(await post('/notifications/unsubscribe', { body: { uid: fan.user._id, topic: 'match_alerts', sig: unsubSig(fan.user._id, 'match_alerts') } }), 200);
    const prefs = expectStatus(await get('/notifications/preferences', { token: fan.token }), 200).body;
    expect(prefs).toMatchObject({ marketing: false, matchAlerts: false, whatsapp: true });
    expect(await db.col('consent_records').countDocuments({ userId: fan.user._id, grantedBy: 'unsubscribe_link' })).toBe(2);
  });

  test('the delivery log filters, summarises and retries failed messages', async () => {
    await db.col('messages').insertOne({ _id: '11111111-1111-4111-8111-111111111111', userId: fan.user._id, channel: 'sms', subject: 'Kit', body: 'Your kit shipped', category: 'kit', status: 'failed', meta: { templateKey: 'kit.shipped' }, read: false, createdAt: new Date() });
    expect(expectStatus(await get('/admin/messages', { token: w.admin.token, query: { status: 'failed', channel: 'sms' } }), 200).body.total).toBe(1);
    expect(expectStatus(await get('/admin/messages', { token: w.admin.token, query: { templateKey: 'kit.shipped', userId: fan.user._id, from: h.daysFromNow(-1).toISOString(), to: h.daysFromNow(1).toISOString() } }), 200).body.total).toBe(1);
    expect((await get('/admin/messages', { token: fan.token })).status).toBe(403);
    const sum = expectStatus(await get('/admin/messages/summary', { token: w.admin.token, query: { from: h.daysFromNow(-1).toISOString(), to: h.daysFromNow(1).toISOString() } }), 200).body;
    expect(sum.byChannel.sms).toMatchObject({ failed: 1 });
    expect(sum.total).toBeGreaterThan(0);
    const ok = await db.col('messages').insertOne({ _id: '12121212-1212-4212-8212-121212121212', userId: fan.user._id, channel: 'in_app', status: 'delivered', read: false, createdAt: new Date() });
    expect((await post(`/admin/messages/${ok._id}/retry`, { token: w.admin.token })).status).toBe(409);
    expect((await post(`/admin/messages/${ZERO}/retry`, { token: w.admin.token })).status).toBe(404);
    const r = expectStatus(await post('/admin/messages/11111111-1111-4111-8111-111111111111/retry', { token: w.admin.token }), 200).body;
    expect(r).toMatchObject({ status: 'sent', attempts: 2 });
    await db.col('messages').updateOne({ _id: r._id }, { $set: { status: 'failed', attempts: 5 } });
    expect((await post(`/admin/messages/${r._id}/retry`, { token: w.admin.token })).status).toBe(422);
  });

  test('closed tickets can be rated once and the support report adds up', async () => {
    const t = expectStatus(await post('/support/tickets', { token: fan.token, body: { category: 'kit', subject: 'Size', message: 'Wrong size', contactEmail: 'fan@example.com' } }), 201).body;
    expect((await post(`/support/tickets/${t._id}/rating`, { token: fan.token, body: { score: 4 } })).status).toBe(409);
    expectStatus(await post(`/support/tickets/${t._id}/messages`, { token: w.admin.token, body: { body: 'Sending a new one' } }), 200);
    expectStatus(await patch(`/admin/support/tickets/${t._id}`, { token: w.admin.token, body: { status: 'closed' } }), 200);
    expect((await post(`/support/tickets/${t._id}/rating`, { token: media1.token, body: { score: 4 } })).status).toBe(404);
    expect((await post(`/support/tickets/${t._id}/rating`, { token: fan.token, body: { score: 6 } })).status).toBe(400);
    expect(expectStatus(await post(`/support/tickets/${t._id}/rating`, { token: fan.token, body: { score: 4, comment: 'Quick' } }), 200).body.rating.score).toBe(4);
    expect((await post(`/support/tickets/${t._id}/rating`, { token: fan.token, body: { score: 5 } })).status).toBe(409);
    await db.col('support_tickets').insertMany([
      { _id: '22222222-2222-4222-8222-222222222222', ref: 'TKT-OLD', category: 'payment', status: 'open', messages: [], createdAt: h.daysFromNow(-3) },
      { _id: '33333333-3333-4333-8333-333333333333', ref: 'TKT-SLOW', category: 'payment', status: 'closed', messages: [{ staff: true, at: h.daysFromNow(-1) }], createdAt: h.daysFromNow(-3), rating: { score: 2 } },
    ]);
    const rep = expectStatus(await get('/admin/support/report', { token: w.admin.token }), 200).body;
    expect(rep).toMatchObject({ total: 3, open: 1, byCategory: { kit: 1, payment: 2 }, slaHours: 24, slaBreached: 2, avgRating: 3, ratedCount: 2 });
    expect(rep.avgFirstResponseMinutes).toBeGreaterThan(0);
    const empty = expectStatus(await get('/admin/support/report', { token: w.admin.token, query: { from: h.daysFromNow(5).toISOString() } }), 200).body;
    expect(empty).toMatchObject({ total: 0, avgFirstResponseMinutes: null, avgRating: null });
  });

  test('segments preview reach, scheduled sends respect quiet hours, cancel and send once', async () => {
    expectStatus(await post('/admin/notification-templates', { token: w.admin.token, body: { key: 'promo.kit', channel: 'in_app', category: 'marketing', subject: 'Kit sale', body: 'Hi {{name}}, kits are {{off}}% off' } }), 200);
    expectStatus(await post('/admin/notification-templates', { token: w.admin.token, body: { key: 'info.gates', channel: 'in_app', category: 'transactional', subject: 'Gates', body: 'Gates open at {{time}}' } }), 200);
    const seg = expectStatus(await post('/admin/segments', { token: w.admin.token, body: { name: 'All fans', audience: { roles: ['fan'] } } }), 201).body;
    expect((await post('/admin/segments', { token: w.admin.token, body: { name: 'All fans', audience: { roles: ['fan'] } } })).status).toBe(409);
    expect((await post('/admin/segments', { token: w.admin.token, body: { name: 'Empty', audience: {} } })).status).toBe(400);
    expect(expectStatus(await get('/admin/segments', { token: w.admin.token }), 200).body.items).toHaveLength(1);
    const pv = expectStatus(await get(`/admin/segments/${seg._id}/preview`, { token: w.admin.token, query: { templateKey: 'promo.kit' } }), 200).body;
    expect(pv.recipients).toBe(0);
    expect(pv.skipped.optedOut).toBeGreaterThan(0);
    expect(expectStatus(await get(`/admin/segments/${seg._id}/preview`, { token: w.admin.token, query: { templateKey: 'info.gates' } }), 200).body.recipients).toBeGreaterThan(0);
    expect((await get(`/admin/segments/${ZERO}/preview`, { token: w.admin.token, query: { templateKey: 'info.gates' } })).status).toBe(404);
    expect((await get(`/admin/segments/${seg._id}/preview`, { token: w.admin.token, query: { templateKey: 'nope' } })).status).toBe(404);

    const day = new Date(Date.now() + 2 * 86400000); day.setUTCHours(0, 0, 0, 0);
    const istNoon = new Date(day.getTime() + 6.5 * 3600000); // 12:00 IST
    const istMidnight = new Date(day.getTime() + 18.5 * 3600000); // 00:00 IST next day
    expect((await post('/admin/scheduled-announcements', { token: w.admin.token, body: { templateKey: 'promo.kit', segmentId: seg._id, sendAt: istMidnight.toISOString() } })).status).toBe(422);
    expect((await post('/admin/scheduled-announcements', { token: w.admin.token, body: { templateKey: 'promo.kit', segmentId: seg._id, sendAt: new Date().toISOString() } })).status).toBe(400);
    expect((await post('/admin/scheduled-announcements', { token: w.admin.token, body: { templateKey: 'promo.kit', segmentId: ZERO, sendAt: istNoon.toISOString() } })).status).toBe(400);
    expect((await post('/admin/scheduled-announcements', { token: w.admin.token, body: { templateKey: 'none', segmentId: seg._id, sendAt: istNoon.toISOString() } })).status).toBe(404);
    expectStatus(await post('/admin/scheduled-announcements', { token: w.admin.token, body: { templateKey: 'promo.kit', segmentId: seg._id, sendAt: istNoon.toISOString() } }), 201);
    const night = expectStatus(await post('/admin/scheduled-announcements', { token: w.admin.token, body: { templateKey: 'info.gates', segmentId: seg._id, sendAt: istMidnight.toISOString(), vars: { time: '6 PM' } } }), 201).body;
    const toCancel = expectStatus(await post('/admin/scheduled-announcements', { token: w.admin.token, body: { templateKey: 'info.gates', segmentId: seg._id, sendAt: istNoon.toISOString() } }), 201).body;
    expect((await del(`/admin/segments/${seg._id}`, { token: w.admin.token })).status).toBe(409);
    expectStatus(await post(`/admin/scheduled-announcements/${toCancel._id}/cancel`, { token: w.admin.token }), 200);
    expect((await post(`/admin/scheduled-announcements/${toCancel._id}/cancel`, { token: w.admin.token })).status).toBe(409);
    expect((await post(`/admin/scheduled-announcements/${ZERO}/cancel`, { token: w.admin.token })).status).toBe(404);

    expect(expectStatus(await post('/admin/scheduled-announcements/run-due', { token: w.admin.token }), 200).body.processed).toEqual([]);
    const later = await runDue(new Date(Date.now() + 3 * 86400000));
    expect(later.map((x) => x.status)).toEqual(['sent', 'sent']);
    const sent = await db.col('scheduled_announcements').findOne({ _id: night._id });
    expect(sent.recipients).toBeGreaterThan(0);
    expect(await db.col('messages').findOne({ 'meta.scheduledId': night._id, body: 'Gates open at 6 PM' })).toBeTruthy();
    expect(await runDue(new Date(Date.now() + 3 * 86400000))).toEqual([]);
    expect(expectStatus(await get('/admin/scheduled-announcements', { token: w.admin.token, query: { status: 'sent' } }), 200).body.total).toBe(2);
    expect(expectStatus(await get('/admin/scheduled-announcements', { token: w.admin.token }), 200).body.total).toBe(3);

    await db.col('scheduled_announcements').insertOne({ _id: '44444444-4444-4444-8444-444444444444', templateKey: 'gone', segmentId: seg._id, sendAt: h.daysFromNow(-1), status: 'scheduled', vars: {} });
    expect(await runDue()).toEqual([{ _id: '44444444-4444-4444-8444-444444444444', status: 'failed' }]);
    await db.col('scheduled_announcements').insertOne({ _id: '99999999-9999-4999-8999-999999999999', templateKey: 'info.gates', segmentId: ZERO, sendAt: h.daysFromNow(-1), status: 'scheduled', vars: {} });
    await runDue();
    expect((await db.col('scheduled_announcements').findOne({ _id: '99999999-9999-4999-8999-999999999999' })).error).toBe('Segment no longer exists');
    await db.col('scheduled_announcements').updateMany({}, { $set: { status: 'sent' } });
    expectStatus(await del(`/admin/segments/${seg._id}`, { token: w.admin.token }), 204);
    expect((await del(`/admin/segments/${seg._id}`, { token: w.admin.token })).status).toBe(404);
  });
});
