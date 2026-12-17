'use strict';
const h = require('./helpers');
const db = require('../src/db');
const { buildWorld } = require('./world');
const { reserved } = require('../src/modules/brandops');

const { get, post, patch, del, expectStatus } = h;
const ZERO = '00000000-0000-4000-8000-000000000000';
let w; let owner; let colleague; let outsider; let fan; let creatorUser; let brand; let agency; let creator;

async function upload(token, name = 'doc.pdf') {
  const r = expectStatus(await post('/media/uploads', { token, body: { fileName: name, contentType: 'application/pdf', sizeBytes: 8, type: 'document' } }), 201).body;
  expectStatus(await h.request(h.getApp()).put(r.upload.url).set('Content-Type', 'application/pdf').send(Buffer.from('%PDF-1.4')), 200);
  return r.asset._id;
}
const handle = (platform, followers) => ({ platform, handle: `@${platform}${followers}`, followers, asOf: h.isoDate(-2), source: 'Insights screenshot' });

beforeAll(async () => {
  await h.start();
  w = await buildWorld({ playersPerTeam: 0 });
  owner = await h.createStaff(w.root.token, ['brand'], { name: 'Brand Owner' });
  colleague = await h.createStaff(w.root.token, ['brand'], { name: 'Brand Colleague' });
  outsider = await h.createStaff(w.root.token, ['brand'], { name: 'Outsider Brand' });
  fan = await h.otpUser('fan', 'Plain Fan');
  creatorUser = await h.otpUser('player', 'Creator Kiran');
  const body = { legalName: 'Deccan Beverages Pvt Ltd', displayName: 'Deccan Cola', businessEmail: 'brand@example.org', category: 'soft_drinks', authorityConfirmed: true };
  brand = expectStatus(await post('/brands', { token: owner.token, body }), 201).body;
  agency = expectStatus(await post('/brands', { token: owner.token, body: { ...body, legalName: 'Spin Media LLP', type: 'agency', clientBrandNames: ['Deccan Cola'] } }), 201).body;
  expectStatus(await post(`/brands/${brand._id}/documents`, { token: owner.token, body: { type: 'gst_certificate', assetId: await upload(owner.token) } }), 201);
  expectStatus(await post(`/admin/brands/${brand._id}/verify`, { token: w.admin.token, body: { decision: 'verified' } }), 200);
  creator = expectStatus(await post('/admin/creators', { token: w.admin.token, body: { name: 'Kiran', franchiseId: w.teamA._id, seasonId: w.season._id, role: 'core_creator', userId: creatorUser.user._id, handles: [handle('instagram', 52000)], consentToListing: true } }), 201).body;
});
afterAll(() => h.stop('brandops'));

describe('brand team', () => {
  test('the owner adds and removes colleagues; others cannot', async () => {
    expect((await post(`/brands/${brand._id}/members`, { token: owner.token, body: { email: fan.user.email || 'nobody@example.org' } })).status).toBe(422);
    expect((await post(`/brands/${brand._id}/members`, { token: outsider.token, body: { email: colleague.email } })).status).toBe(403);
    expectStatus(await post(`/brands/${brand._id}/members`, { token: owner.token, body: { email: colleague.email.toUpperCase() } }), 201);
    expect((await post(`/brands/${brand._id}/members`, { token: owner.token, body: { email: colleague.email } })).status).toBe(409);
    const m = expectStatus(await get(`/brands/${brand._id}/members`, { token: colleague.token }), 200).body;
    expect(m.items.map((x) => [x.name, x.owner]).sort()).toEqual([['Brand Colleague', false], ['Brand Owner', true]]);
    expect((await post(`/brands/${brand._id}/members`, { token: colleague.token, body: { email: outsider.email } })).status).toBe(403);
    expect((await del(`/brands/${brand._id}/members/${colleague.user._id}`, { token: colleague.token })).status).toBe(403);
    expect((await del(`/brands/${brand._id}/members/${owner.user._id}`, { token: owner.token })).status).toBe(422);
    expect((await del(`/brands/${brand._id}/members/${ZERO}`, { token: owner.token })).status).toBe(404);
    expect((await del(`/brands/${brand._id}/members/${colleague.user._id}`, { token: owner.token })).status).toBe(204);
    expect((await get(`/brands/${brand._id}/members`, { token: colleague.token })).status).toBe(403);
    expectStatus(await post(`/brands/${brand._id}/members`, { token: w.admin.token, body: { email: colleague.email } }), 201);
    expect((await get(`/brands/${ZERO}/members`, { token: w.admin.token })).status).toBe(404);
  });
});

describe('agency clients', () => {
  test('agencies register clients with a mandate that admins review', async () => {
    const mandate = await upload(owner.token, 'mandate.pdf');
    const body = { clientLegalName: 'Hyderabad Biryani House', category: 'food', mandateAssetId: mandate, mandateValidUntil: h.isoDate(200) };
    expect((await post(`/brands/${brand._id}/clients`, { token: owner.token, body })).status).toBe(422);
    expect((await post(`/brands/${agency._id}/clients`, { token: owner.token, body: { ...body, mandateAssetId: ZERO } })).status).toBe(400);
    expect((await post(`/brands/${agency._id}/clients`, { token: owner.token, body: { ...body, mandateValidUntil: h.isoDate(-1) } })).status).toBe(400);
    const c = expectStatus(await post(`/brands/${agency._id}/clients`, { token: owner.token, body }), 201).body;
    expect(c.status).toBe('pending_review');
    expect((await post(`/admin/agency-clients/${c._id}/review`, { token: w.admin.token, body: { decision: 'rejected' } })).status).toBe(400);
    expectStatus(await post(`/admin/agency-clients/${c._id}/review`, { token: w.admin.token, body: { decision: 'approved' } }), 200);
    expect((await post(`/admin/agency-clients/${c._id}/review`, { token: w.admin.token, body: { decision: 'approved' } })).status).toBe(409);
    expect((await post(`/admin/agency-clients/${ZERO}/review`, { token: w.admin.token, body: { decision: 'approved' } })).status).toBe(404);
    await db.col('agency_clients').insertOne({ _id: '44444444-4444-4444-8444-444444444444', agencyId: agency._id, clientLegalName: 'Old', mandateValidUntil: h.daysFromNow(-3), status: 'approved', createdAt: new Date(0) });
    const list = expectStatus(await get(`/brands/${agency._id}/clients`, { token: owner.token }), 200).body;
    expect(list.items.map((x) => [x.clientLegalName, x.status, x.mandateExpired])).toEqual([['Hyderabad Biryani House', 'approved', false], ['Old', 'approved', true]]);
    expect((await get(`/brands/${agency._id}/clients`, { token: outsider.token })).status).toBe(403);
  });
});

describe('questions and discovery calls', () => {
  let q;
  test('verified brands ask about creators; admins answer; public answers are shared without the asker', async () => {
    const out = expectStatus(await post('/brands', { token: outsider.token, body: { legalName: 'Unverified Co', businessEmail: 'u@example.org', category: 'snacks', authorityConfirmed: true } }), 201).body;
    expect((await post(`/marketplace/creators/${creator._id}/questions`, { token: outsider.token, body: { brandId: out._id, question: 'Does Kiran post in Telugu?' } })).status).toBe(403);
    expect((await post(`/marketplace/creators/${creator._id}/questions`, { token: owner.token, body: { brandId: brand._id, question: 'short' } })).status).toBe(400);
    expect((await post(`/marketplace/creators/${ZERO}/questions`, { token: owner.token, body: { brandId: brand._id, question: 'Does Kiran post in Telugu?' } })).status).toBe(404);
    q = expectStatus(await post(`/marketplace/creators/${creator._id}/questions`, { token: owner.token, body: { brandId: brand._id, question: 'Does Kiran post in Telugu?', private: false } }), 201).body;
    expectStatus(await post(`/marketplace/creators/${creator._id}/questions`, { token: owner.token, body: { brandId: brand._id, question: 'What is the rate for a reel?' } }), 201);
    expect(expectStatus(await get(`/marketplace/creators/${creator._id}/questions`, { token: outsider.token }), 200).body.items).toHaveLength(0);
    expect((await post(`/admin/creator-questions/${ZERO}/answer`, { token: w.admin.token, body: { answer: 'Yes' } })).status).toBe(404);
    expectStatus(await post(`/admin/creator-questions/${q._id}/answer`, { token: w.admin.token, body: { answer: 'Yes, about half of the posts.' } }), 200);
    const seen = expectStatus(await get(`/marketplace/creators/${creator._id}/questions`, { token: outsider.token }), 200).body.items;
    expect(seen).toEqual([expect.objectContaining({ question: 'Does Kiran post in Telugu?', answer: 'Yes, about half of the posts.' })]);
    expect(seen[0].brandId).toBeUndefined();
    expect(expectStatus(await get(`/marketplace/creators/${creator._id}/questions`, { token: owner.token }), 200).body.items).toHaveLength(2);
    expect(expectStatus(await get(`/marketplace/creators/${creator._id}/questions`, { token: w.admin.token }), 200).body.items).toHaveLength(2);
    const hidden = expectStatus(await post(`/admin/creator-questions/${q._id}/answer`, { token: w.admin.token, body: { answer: 'Updated', private: true } }), 200).body;
    expect(hidden.private).toBe(true);
    expect(await db.col('messages').countDocuments({ userId: owner.user._id, subject: 'Your question was answered' })).toBe(2);
  });

  test('discovery calls move from requested to scheduled to completed', async () => {
    const body = { brandId: brand._id, topic: 'creator', creatorId: creator._id, preferredSlots: [h.daysFromNow(3).toISOString()] };
    expect((await post('/marketplace/discovery-calls', { token: owner.token, body: { ...body, preferredSlots: [h.daysFromNow(-1).toISOString()] } })).status).toBe(400);
    expect((await post('/marketplace/discovery-calls', { token: owner.token, body: { ...body, franchiseId: ZERO } })).status).toBe(400);
    const c = expectStatus(await post('/marketplace/discovery-calls', { token: owner.token, body }), 201).body;
    expect(c.ref).toMatch(/^DC/);
    expect((await patch(`/admin/discovery-calls/${c._id}`, { token: w.admin.token, body: { status: 'completed' } })).status).toBe(422);
    expect((await patch(`/admin/discovery-calls/${c._id}`, { token: w.admin.token, body: { status: 'scheduled' } })).status).toBe(400);
    const s = expectStatus(await patch(`/admin/discovery-calls/${c._id}`, { token: w.admin.token, body: { status: 'scheduled', scheduledAt: h.daysFromNow(3).toISOString(), meetingLink: 'https://meet.example.org/abc' } }), 200).body;
    expect(s.history.map((x) => x.status)).toEqual(['requested', 'scheduled']);
    expect(await db.col('messages').findOne({ userId: owner.user._id, subject: 'Discovery call scheduled' })).toBeTruthy();
    expectStatus(await patch(`/admin/discovery-calls/${c._id}`, { token: w.admin.token, body: { status: 'completed', notes: 'Sent rate card' } }), 200);
    expect((await patch(`/admin/discovery-calls/${c._id}`, { token: w.admin.token, body: { status: 'cancelled', reason: 'x' } })).status).toBe(422);
    expect((await patch(`/admin/discovery-calls/${ZERO}`, { token: w.admin.token, body: { status: 'cancelled', reason: 'x' } })).status).toBe(404);
    const mine = expectStatus(await get('/marketplace/discovery-calls', { token: colleague.token }), 200).body;
    expect(mine.total).toBe(1);
    expect(expectStatus(await get('/marketplace/discovery-calls', { token: outsider.token }), 200).body.total).toBe(0);
    expect((await get('/marketplace/discovery-calls', { token: outsider.token, query: { brandId: brand._id } })).status).toBe(403);
    expect(expectStatus(await get('/marketplace/discovery-calls', { token: w.admin.token, query: { status: 'completed' } }), 200).body.total).toBe(1);
    expect(expectStatus(await get('/marketplace/discovery-calls', { token: owner.token, query: { brandId: brand._id } }), 200).body.total).toBe(1);
    for (let i = 0; i < 5; i++) expectStatus(await post('/marketplace/discovery-calls', { token: owner.token, body: { ...body, topic: 'general', creatorId: undefined } }), 201); // eslint-disable-line no-await-in-loop
    expect((await post('/marketplace/discovery-calls', { token: owner.token, body })).status).toBe(429);
  });
});

describe('creator portfolio', () => {
  test('creators submit work that shows only once approved', async () => {
    expect((await get('/creators/me', { token: fan.token })).status).toBe(404);
    const body = { title: 'Diwali reel', url: 'https://instagram.example.org/p/1', brand: 'Deccan Cola', year: 2025, permissionConfirmed: true };
    expect((await post('/creators/me/portfolio', { token: creatorUser.token, body: { ...body, permissionConfirmed: false } })).status).toBe(400);
    expect((await post('/creators/me/portfolio', { token: creatorUser.token, body: { ...body, url: 'http://insecure.example.org' } })).status).toBe(400);
    const item = expectStatus(await post('/creators/me/portfolio', { token: creatorUser.token, body }), 201).body;
    const bad = expectStatus(await post('/creators/me/portfolio', { token: creatorUser.token, body: { ...body, title: 'Unlicensed' } }), 201).body;
    const me = expectStatus(await get('/creators/me', { token: creatorUser.token }), 200).body;
    expect(me.profile.pendingPortfolio).toHaveLength(2);
    expect(me.audienceHistory).toHaveLength(1);
    expect(me.interest).toMatchObject({ questions: 2 });
    expect(expectStatus(await get(`/marketplace/creators/${creator._id}`, { token: owner.token }), 200).body.portfolio).toEqual([]);
    expect((await post(`/admin/creators/${creator._id}/portfolio/${ZERO}/review`, { token: w.admin.token, body: { decision: 'approve' } })).status).toBe(404);
    expect((await post(`/admin/creators/${ZERO}/portfolio/${item._id}/review`, { token: w.admin.token, body: { decision: 'approve' } })).status).toBe(404);
    const r = expectStatus(await post(`/admin/creators/${creator._id}/portfolio/${item._id}/review`, { token: w.admin.token, body: { decision: 'approve' } }), 200).body;
    expect(r.portfolio.map((p) => p.title)).toEqual(['Diwali reel']);
    const r2 = expectStatus(await post(`/admin/creators/${creator._id}/portfolio/${bad._id}/review`, { token: w.admin.token, body: { decision: 'reject', reason: 'No permission letter' } }), 200).body;
    expect(r2).toMatchObject({ pendingPortfolio: [] });
    expect(r2.portfolio).toHaveLength(1);
    expect(expectStatus(await get(`/marketplace/creators/${creator._id}`, { token: owner.token }), 200).body.portfolio[0].title).toBe('Diwali reel');
    expect(await db.col('messages').findOne({ userId: creatorUser.user._id, subject: 'Portfolio item not approved', body: 'No permission letter' })).toBeTruthy();
    await db.col('creator_profiles').updateOne({ _id: creator._id }, { $set: { pendingPortfolio: Array.from({ length: 29 }, (_, i) => ({ _id: `p${i}` })) } });
    expect((await post('/creators/me/portfolio', { token: creatorUser.token, body })).status).toBe(422);
  });
});

describe('sponsorship benefits and holds', () => {
  let boards; let hold;
  test('admins publish benefits; everyone sees availability', async () => {
    const body = { seasonId: w.season._id, name: 'Boundary board, Gymkhana', category: 'ground_branding', unit: 'board', quantity: 10, indicativePricePaise: 5000000 };
    expect((await post('/admin/sponsorship-benefits', { token: owner.token, body })).status).toBe(403);
    expect((await post('/admin/sponsorship-benefits', { token: w.admin.token, body: { ...body, seasonId: ZERO } })).status).toBe(400);
    expect((await post('/admin/sponsorship-benefits', { token: w.admin.token, body: { ...body, franchiseId: ZERO } })).status).toBe(400);
    boards = expectStatus(await post('/admin/sponsorship-benefits', { token: w.admin.token, body }), 201).body;
    expectStatus(await post('/admin/sponsorship-benefits', { token: w.admin.token, body: { ...body, name: 'Sleeve logo', category: 'jersey', franchiseId: w.teamA._id, quantity: 1 } }), 201);
    expectStatus(await post('/admin/sponsorship-benefits', { token: w.admin.token, body: { ...body, name: 'Old offer', active: false } }), 201);
    const list = expectStatus(await get('/sponsorship-benefits', { query: { seasonId: w.season._id } }), 200).body;
    expect(list.items.map((b) => [b.name, b.available])).toEqual([['Boundary board, Gymkhana', 10], ['Sleeve logo', 1]]);
    expect(expectStatus(await get('/sponsorship-benefits', { query: { category: 'jersey', franchiseId: w.teamA._id } }), 200).body.items).toHaveLength(1);
  });

  test('verified brands hold inventory; holds block others until released, declined or expired', async () => {
    const unverified = (await db.col('brand_accounts').findOne({ legalName: 'Unverified Co' }))._id;
    expect((await post(`/brands/${unverified}/benefit-holds`, { token: outsider.token, body: { benefitId: boards._id, quantity: 1 } })).status).toBe(403);
    expect((await post(`/brands/${brand._id}/benefit-holds`, { token: owner.token, body: { benefitId: ZERO, quantity: 1 } })).status).toBe(404);
    hold = expectStatus(await post(`/brands/${brand._id}/benefit-holds`, { token: owner.token, body: { benefitId: boards._id, quantity: 6 } }), 201).body;
    expect(hold).toMatchObject({ status: 'held', indicativeTotalPaise: 30000000 });
    const tooMany = await post(`/brands/${brand._id}/benefit-holds`, { token: owner.token, body: { benefitId: boards._id, quantity: 5 } });
    expect(tooMany.status).toBe(409);
    expect(tooMany.body.error.details).toEqual({ available: 4 });
    const small = expectStatus(await post(`/brands/${brand._id}/benefit-holds`, { token: colleague.token, body: { benefitId: boards._id, quantity: 4 } }), 201).body;
    expect(await reserved(boards._id)).toBe(10);
    expect((await patch(`/admin/sponsorship-benefits/${boards._id}`, { token: w.admin.token, body: { quantity: 9 } })).status).toBe(422);
    expectStatus(await post(`/brands/${brand._id}/benefit-holds/${small._id}/release`, { token: owner.token }), 200);
    expect((await post(`/brands/${brand._id}/benefit-holds/${small._id}/release`, { token: owner.token })).status).toBe(409);
    expect((await post(`/brands/${brand._id}/benefit-holds/${ZERO}/release`, { token: owner.token })).status).toBe(404);
    expect(await reserved(boards._id)).toBe(6);
    expect(await reserved(boards._id, h.daysFromNow(8))).toBe(0);
    expectStatus(await patch(`/admin/sponsorship-benefits/${boards._id}`, { token: w.admin.token, body: { quantity: 8, indicativePricePaise: 4500000 } }), 200);
    expect((await patch(`/admin/sponsorship-benefits/${ZERO}`, { token: w.admin.token, body: { active: false } })).status).toBe(404);
    expect(expectStatus(await get('/sponsorship-benefits', { query: { category: 'ground_branding' } }), 200).body.items[0].available).toBe(2);
  });

  test('admins confirm with a contract or decline; expired holds cannot be confirmed', async () => {
    expect((await post(`/admin/benefit-holds/${hold._id}/decision`, { token: w.admin.token, body: { decision: 'confirm' } })).status).toBe(400);
    const c = expectStatus(await post(`/admin/benefit-holds/${hold._id}/decision`, { token: w.admin.token, body: { decision: 'confirm', contractRef: 'SP-2027-001' } }), 200).body;
    expect(c).toMatchObject({ status: 'confirmed', contractRef: 'SP-2027-001' });
    expect((await post(`/admin/benefit-holds/${hold._id}/decision`, { token: w.admin.token, body: { decision: 'decline' } })).status).toBe(409);
    expect((await post(`/admin/benefit-holds/${ZERO}/decision`, { token: w.admin.token, body: { decision: 'decline' } })).status).toBe(404);
    const old = expectStatus(await post(`/brands/${brand._id}/benefit-holds`, { token: owner.token, body: { benefitId: boards._id, quantity: 1 } }), 201).body;
    await db.col('benefit_holds').updateOne({ _id: old._id }, { $set: { holdUntil: h.daysFromNow(-1) } });
    expect((await post(`/admin/benefit-holds/${old._id}/decision`, { token: w.admin.token, body: { decision: 'confirm', contractRef: 'X' } })).status).toBe(422);
    const dec = expectStatus(await post(`/brands/${brand._id}/benefit-holds`, { token: owner.token, body: { benefitId: boards._id, quantity: 1 } }), 201).body;
    expect(expectStatus(await post(`/admin/benefit-holds/${dec._id}/decision`, { token: w.admin.token, body: { decision: 'decline', reason: 'Category exclusivity' } }), 200).body.declineReason).toBe('Category exclusivity');
    const list = expectStatus(await get(`/brands/${brand._id}/benefit-holds`, { token: owner.token }), 200).body;
    expect(list.items.map((x) => x.status).sort()).toEqual(['confirmed', 'declined', 'expired', 'released']);
    expect((await get(`/brands/${brand._id}/benefit-holds`, { token: outsider.token })).status).toBe(403);
  });
});
