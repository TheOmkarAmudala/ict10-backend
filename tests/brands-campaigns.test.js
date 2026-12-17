'use strict';
const h = require('./helpers');
const { buildWorld } = require('./world');

const { get, post, patch, del, expectStatus } = h;
let w; let brandUser; let otherBrandUser; let brand; let agency; let unverified; let fan;
let c1; let c2; let c3; let pkg;

async function uploadDoc(token) {
  const r = expectStatus(await post('/media/uploads', { token, body: { fileName: 'gst.pdf', contentType: 'application/pdf', sizeBytes: 8, type: 'document' } }), 201).body;
  expectStatus(await h.request(h.getApp()).put(r.upload.url).set('Content-Type', 'application/pdf').send(Buffer.from('%PDF-1.4')), 200);
  return r.asset._id;
}

const handle = (platform, followers, extra = {}) => ({ platform, handle: `@${platform}${followers}`, followers, asOf: h.isoDate(-2), source: 'Platform insights screenshot', ...extra });

beforeAll(async () => {
  await h.start();
  w = await buildWorld({ playersPerTeam: 1 });
  brandUser = await h.otpUser('brand', 'Brand Manager');
  otherBrandUser = await h.otpUser('brand', 'Other Brand');
  fan = await h.otpUser('fan', 'Fan');
});
afterAll(() => h.stop('brands-campaigns'));

describe('brand accounts', () => {
  test('brand users create accounts and upload verification documents', async () => {
    const body = { legalName: 'Deccan Beverages Pvt Ltd', displayName: 'Deccan Cola', businessEmail: 'brand@example.org', gstin: '36ABCDE1234F1Z5', website: 'https://deccan.example.org', category: 'soft_drinks', authorityConfirmed: true };
    expect((await post('/brands', { token: brandUser.token, body: { ...body, authorityConfirmed: false } })).status).toBe(400);
    expect((await post('/brands', { token: brandUser.token, body: { ...body, clientBrandNames: ['x'] } })).status).toBe(400);
    expect((await post('/brands', { token: fan.token, body })).status).toBe(403);
    brand = expectStatus(await post('/brands', { token: brandUser.token, body }), 201).body;
    expect(brand.verification.status).toBe('pending_documents');
    agency = expectStatus(await post('/brands', { token: brandUser.token, body: { ...body, legalName: 'Spin Media LLP', type: 'agency', gstin: undefined, clientBrandNames: ['Deccan Cola'] } }), 201).body;
    unverified = expectStatus(await post('/brands', { token: otherBrandUser.token, body: { ...body, legalName: 'Other Foods Ltd', category: 'snacks' } }), 201).body;
    expect(expectStatus(await get('/brands/me', { token: brandUser.token }), 200).body.items.map((b) => b._id).sort()).toEqual([brand._id, agency._id].sort());

    const assetId = await uploadDoc(brandUser.token);
    const otherAsset = await uploadDoc(otherBrandUser.token);
    expect((await post(`/brands/${brand._id}/documents`, { token: brandUser.token, body: { type: 'gst_certificate', assetId: otherAsset } })).status).toBe(400);
    expect((await post(`/brands/${brand._id}/documents`, { token: otherBrandUser.token, body: { type: 'gst_certificate', assetId: otherAsset } })).status).toBe(403);
    const withDoc = expectStatus(await post(`/brands/${brand._id}/documents`, { token: brandUser.token, body: { type: 'gst_certificate', assetId } }), 201).body;
    expect(withDoc.verification).toMatchObject({ status: 'under_review', documents: [expect.objectContaining({ type: 'gst_certificate' })] });
  });

  test('admins verify brands with documents on file', async () => {
    expect((await post(`/admin/brands/${unverified._id}/verify`, { token: w.admin.token, body: { decision: 'verified' } })).status).toBe(422);
    expectStatus(await post(`/admin/brands/${unverified._id}/verify`, { token: w.admin.token, body: { decision: 'needs_more_info', reason: 'Upload GST certificate' } }), 200);
    expect(expectStatus(await post(`/admin/brands/${brand._id}/verify`, { token: w.admin.token, body: { decision: 'verified' } }), 200).body.verification.status).toBe('verified');
    expect((await post('/admin/brands/missing/verify', { token: w.admin.token, body: { decision: 'verified' } })).status).toBe(404);
    expect(expectStatus(await get('/admin/brands', { token: w.admin.token, query: { status: 'verified' } }), 200).body.items.map((b) => b._id)).toEqual([brand._id]);
  });
});

describe('creator marketplace', () => {
  test('admins list creators with dated audience snapshots', async () => {
    const base = { seasonId: w.season._id, role: 'core_creator', languages: ['te', 'en'], categories: ['cricket', 'comedy'], region: 'Telangana', consentToListing: true };
    expect((await post('/admin/creators', { token: w.admin.token, body: { ...base, name: 'x', franchiseId: 'nope', handles: [handle('instagram', 10)] } })).status).toBe(400);
    expect((await post('/admin/creators', { token: w.admin.token, body: { ...base, name: 'x', franchiseId: w.teamA._id, registrationId: 'nope', handles: [handle('instagram', 10)] } })).status).toBe(400);
    expect((await post('/admin/creators', { token: w.admin.token, body: { ...base, name: 'x', franchiseId: w.teamA._id, consentToListing: false, handles: [handle('instagram', 10)] } })).status).toBe(400);
    c1 = expectStatus(await post('/admin/creators', { token: w.admin.token, body: { ...base, name: 'Asha Rao', role: 'female_brand_icon', franchiseId: w.teamA._id, registrationId: w.players.A[0].registration._id, handles: [handle('instagram', 120000, { engagementRate: 4.2 }), handle('youtube', 30000)], portfolio: [{ title: 'Diwali reel', url: 'https://example.org/reel', brand: 'Local sweets', permissionConfirmed: true }] } }), 201).body;
    c2 = expectStatus(await post('/admin/creators', { token: w.admin.token, body: { ...base, name: 'Bharath K', franchiseId: w.teamA._id, languages: ['te'], handles: [handle('instagram', 40000)] } }), 201).body;
    c3 = expectStatus(await post('/admin/creators', { token: w.admin.token, body: { ...base, name: 'Chaitanya V', franchiseId: w.teamB._id, handles: [handle('sharechat', 90000)] } }), 201).body;
    const upd = expectStatus(await patch(`/admin/creators/${c2._id}`, { token: w.admin.token, body: { handles: [handle('instagram', 45000)], region: 'Hyderabad' } }), 200).body;
    expect(upd.handles[0].followers).toBe(45000);
    expect((await patch('/admin/creators/missing', { token: w.admin.token, body: { available: false } })).status).toBe(404);
  });

  test('brands discover, compare and shortlist creators', async () => {
    expect((await get('/marketplace/creators', { token: fan.token })).status).toBe(403);
    const all = expectStatus(await get('/marketplace/creators', { token: brandUser.token }), 200).body;
    expect(all.items.map((c) => c.name)).toEqual(['Asha Rao', 'Bharath K', 'Chaitanya V']);
    expect(all.disclaimer).toMatch(/not unique reach/);
    expect(all.items[0].totalFollowers).toBe(150000);
    const q = (query) => get('/marketplace/creators', { token: brandUser.token, query }).then((r) => expectStatus(r, 200).body.items.map((c) => c.name));
    expect(await q({ platform: 'instagram', minFollowers: 100000 })).toEqual(['Asha Rao']);
    expect(await q({ language: 'en', franchiseId: w.teamB._id })).toEqual(['Chaitanya V']);
    expect(await q({ maxFollowers: 50000, region: 'Hyderabad', category: 'cricket', role: 'core_creator', available: true, seasonId: w.season._id, page: 1, limit: 5 })).toEqual(['Bharath K']);
    const prof = expectStatus(await get(`/marketplace/creators/${c2._id}`, { token: brandUser.token }), 200).body;
    expect(prof.audienceHistory.map((s) => s.followers).sort()).toEqual([40000, 45000]);
    expect((await get('/marketplace/creators/missing', { token: brandUser.token })).status).toBe(404);
    const team = expectStatus(await get(`/marketplace/teams/${w.teamA._id}`, { token: brandUser.token, query: { seasonId: w.season._id } }), 200).body;
    expect(team.aggregate).toMatchObject({ creatorCount: 2, summedFollowers: 195000, byPlatform: { instagram: 165000, youtube: 30000 } });
    expect((await get('/marketplace/teams/missing', { token: brandUser.token })).status).toBe(404);
    expect(expectStatus(await get('/marketplace/compare', { token: brandUser.token, query: { ids: `${c1._id},${c3._id}` } }), 200).body.items).toHaveLength(2);
    expect((await get('/marketplace/compare', { token: brandUser.token, query: { ids: c1._id } })).status).toBe(400);
    expect((await get('/marketplace/compare', { token: brandUser.token, query: { ids: `${c1._id},missing` } })).status).toBe(404);
    const s = expectStatus(await post('/marketplace/shortlists', { token: brandUser.token, body: { creatorId: c1._id, note: 'Festive campaign' } }), 201).body;
    expect((await post('/marketplace/shortlists', { token: brandUser.token, body: { creatorId: 'missing' } })).status).toBe(404);
    expect(expectStatus(await get('/marketplace/shortlists', { token: brandUser.token }), 200).body.items[0].creator.name).toBe('Asha Rao');
    expect((await del(`/marketplace/shortlists/${s._id}`, { token: otherBrandUser.token })).status).toBe(404);
    expect((await del(`/marketplace/shortlists/${s._id}`, { token: brandUser.token })).status).toBe(204);
    expect(expectStatus(await get('/marketplace/shortlists', { token: brandUser.token }), 200).body.items).toHaveLength(0);
  });
});

describe('packages and the sales pipeline', () => {
  test('packages are listed with indicative pricing', async () => {
    pkg = expectStatus(await post('/admin/sponsorship-packages', { token: w.admin.token, body: { seasonId: w.season._id, code: 'GOLD', name: 'Gold Partner', pricePaise: 1000000, gstRatePct: 18, summary: 'Jersey logo and reels', inventory: [{ item: 'Sponsored reel', quantity: 2, platform: 'instagram' }, { item: 'Jersey sleeve logo', quantity: 1 }] } }), 201).body;
    expectStatus(await post('/admin/sponsorship-packages', { token: w.admin.token, body: { seasonId: w.season._id, code: 'SILVER', name: 'Silver', pricePaise: 500000, gstRatePct: 18, summary: 'Reels', inventory: [{ item: 'Reel', quantity: 1 }], status: 'inactive' } }), 201);
    expectStatus(await patch(`/admin/sponsorship-packages/${pkg._id}`, { token: w.admin.token, body: { maxSold: 1 } }), 200);
    expect((await patch('/admin/sponsorship-packages/missing', { token: w.admin.token, body: { maxSold: 1 } })).status).toBe(404);
    const list = expectStatus(await get('/sponsorship-packages', { query: { seasonId: w.season._id } }), 200).body;
    expect(list.items.map((p) => p.code)).toEqual(['GOLD']);
    expect(list.note).toMatch(/indicative/);
  });

  test('public enquiries flow into the leads pipeline', async () => {
    const body = { name: 'Ravi', company: 'Ravi Motors', email: 'ravi@example.org', interest: 'package', packageId: pkg._id, message: 'Interested in Gold', consentToContact: true };
    expect((await post('/enquiries', { body: { ...body, consentToContact: false } })).status).toBe(400);
    const e = expectStatus(await post('/enquiries', { body }), 201).body;
    expect(e).toMatchObject({ stage: 'new', ref: expect.stringMatching(/^ENQ-/) });
    expectStatus(await post('/enquiries', { token: brandUser.token, body: { ...body, interest: 'custom' } }), 201);
    expect(expectStatus(await get('/admin/enquiries', { token: w.admin.token, query: { stage: 'new' } }), 200).body.items).toHaveLength(2);
    const moved = expectStatus(await patch(`/admin/enquiries/${e._id}`, { token: w.admin.token, body: { stage: 'contacted', note: 'Called on Monday', ownerUserId: w.admin.user._id } }), 200).body;
    expect(moved.history).toEqual([expect.objectContaining({ from: 'new', to: 'contacted' })]);
    expect((await patch('/admin/enquiries/missing', { token: w.admin.token, body: { stage: 'won' } })).status).toBe(404);
  });
});

describe('campaigns', () => {
  let camp; let camp2; let reel; let logo; let gst;
  const brief = (brandId, extra = {}) => ({
    brandId, packageId: pkg._id, title: 'Festive refresh', objective: 'Awareness in Telangana', category: 'soft_drinks', targetGeography: ['Hyderabad'], budgetPaise: 1500000,
    startDate: h.isoDate(5), endDate: h.isoDate(40), deliverablesWanted: 'Two reels and a jersey logo', preferredFranchiseIds: [w.teamA._id], preferredCreatorIds: [c1._id],
    approvalContacts: [{ name: 'Brand Lead', email: 'lead@example.org' }], ...extra,
  });
  const proposal = (extra = {}) => ({
    pricePaise: 1000000, gstRatePct: 18,
    deliverables: [
      { type: 'reel', platform: 'instagram', creatorId: c1._id, franchiseId: w.teamA._id, dueDate: h.isoDate(20), description: 'Festive reel' },
      { type: 'logo_placement', franchiseId: w.teamA._id, dueDate: h.isoDate(10), requiresCreatorApproval: false },
    ],
    milestones: [{ label: 'Advance', amountPaise: 590000, dueDate: h.isoDate(3), requiredForConfirmation: true }, { label: 'Balance', amountPaise: 590000, dueDate: h.isoDate(45) }],
    usageLicence: { platforms: ['instagram'], territory: 'India', expiresAt: h.isoDate(200) }, cancellationTerms: '50% after confirmation', termsVersion: 'v1', validUntil: h.isoDate(10), ...extra,
  });

  test('verified brands submit briefs and see only their own campaigns', async () => {
    expect((await post('/campaigns/briefs', { token: otherBrandUser.token, body: brief(unverified._id) })).status).toBe(422);
    expect((await post('/campaigns/briefs', { token: otherBrandUser.token, body: brief(brand._id) })).status).toBe(403);
    expect((await post('/campaigns/briefs', { token: brandUser.token, body: brief(brand._id, { packageId: 'missing' }) })).status).toBe(400);
    expect((await post('/campaigns/briefs', { token: brandUser.token, body: brief(brand._id, { endDate: h.isoDate(1) }) })).status).toBe(400);
    camp = expectStatus(await post('/campaigns/briefs', { token: brandUser.token, body: brief(brand._id) }), 201).body;
    expect(camp).toMatchObject({ status: 'brief_submitted', ref: expect.stringMatching(/^CMP-/) });
    camp2 = expectStatus(await post('/campaigns/briefs', { token: brandUser.token, body: brief(brand._id, { title: 'Second wave', packageId: undefined }) }), 201).body;
    expect(expectStatus(await get('/campaigns', { token: brandUser.token, query: { status: 'brief_submitted' } }), 200).body.items).toHaveLength(2);
    expect(expectStatus(await get('/campaigns', { token: otherBrandUser.token }), 200).body.items).toHaveLength(0);
    expect((await get('/campaigns', { token: otherBrandUser.token, query: { brandId: brand._id } })).status).toBe(403);
    expect(expectStatus(await get('/campaigns', { token: w.admin.token, query: { brandId: brand._id } }), 200).body.items).toHaveLength(2);
    expect((await get(`/campaigns/${camp._id}`, { token: otherBrandUser.token })).status).toBe(403);
    expect((await get('/campaigns/missing', { token: brandUser.token })).status).toBe(404);
  });

  test('the league sends a checked proposal and the brand accepts it', async () => {
    const send = (id, body) => post(`/admin/campaigns/${id}/proposal`, { token: w.admin.token, body });
    expect((await send(camp._id, proposal({ milestones: [{ label: 'All', amountPaise: 1000000, dueDate: h.isoDate(3) }] }))).status).toBe(422);
    expectStatus(await patch(`/admin/creators/${c3._id}`, { token: w.admin.token, body: { available: false } }), 200);
    const busy = await send(camp._id, proposal({ deliverables: [{ type: 'post', creatorId: c3._id, dueDate: h.isoDate(9) }] }));
    expect(busy.status).toBe(409);
    expect(busy.body.error.details).toEqual([{ type: 'creator_unavailable', creatorId: c3._id }]);
    expect((await send(camp._id, proposal({ deliverables: [{ type: 'post', creatorId: 'missing', dueDate: h.isoDate(9) }] }))).status).toBe(400);
    const sent = expectStatus(await send(camp._id, proposal()), 200).body;
    expect(sent.proposal).toMatchObject({ gstPaise: 180000, totalPaise: 1180000 });
    [reel, logo] = sent.deliverables;
    expect([reel.creatorApproval, logo.creatorApproval]).toEqual(['pending', 'not_required']);
    expect((await get('/notifications/me', { token: brandUser.token })).body.items[0].subject).toBe('Proposal ready: Festive refresh');

    const respond = (body, token = brandUser.token) => post(`/campaigns/${camp._id}/respond`, { token, body });
    expect((await respond({ decision: 'accept' })).status).toBe(400);
    expect((await respond({ decision: 'accept', signatoryName: 'A', signatoryTitle: 'CMO', termsVersionAccepted: 'v0' })).status).toBe(409);
    const acc = expectStatus(await respond({ decision: 'accept', signatoryName: 'Anita Rao', signatoryTitle: 'CMO', termsVersionAccepted: 'v1' }), 200).body;
    expect(acc).toMatchObject({ status: 'accepted', agreement: { signatoryName: 'Anita Rao', termsVersion: 'v1' } });
    expect(acc.milestones.map((m) => m.invoiceNo)).toEqual([expect.stringMatching(/^SINV-/), expect.stringMatching(/^SINV-/)]);
    gst = acc.milestones;
    expect((await respond({ decision: 'decline' })).status).toBe(409);
    expect((await send(camp._id, proposal())).status).toBe(409);
  });

  test('overlapping campaigns are blocked by exclusivity, creator bookings and sold-out packages', async () => {
    expectStatus(await post(`/brands/${agency._id}/documents`, { token: brandUser.token, body: { type: 'agency_mandate', assetId: await uploadDoc(brandUser.token) } }), 201);
    expectStatus(await post(`/admin/brands/${agency._id}/verify`, { token: w.admin.token, body: { decision: 'verified' } }), 200);
    const third = expectStatus(await post('/campaigns/briefs', { token: brandUser.token, body: brief(agency._id, { title: 'Agency push' }) }), 201).body;
    const conflict = await post(`/admin/campaigns/${third._id}/proposal`, { token: w.admin.token, body: proposal() });
    expect(conflict.status).toBe(409);
    expect(conflict.body.error.details.map((c) => c.type).sort()).toEqual(['category_exclusivity', 'creator_booked', 'package_sold_out']);
    expect((await post(`/admin/campaigns/${third._id}/proposal`, { token: w.admin.token, body: proposal({ overrideConflicts: true }) })).status).toBe(400);
    const forced = expectStatus(await post(`/admin/campaigns/${third._id}/proposal`, { token: w.admin.token, body: proposal({ overrideConflicts: true, overrideReason: 'Brand owns both; exclusivity waived in writing' }) }), 200).body;
    expect(forced.conflictsOverridden).toHaveLength(3);
    expect((await post(`/campaigns/${third._id}/respond`, { token: brandUser.token, body: { decision: 'accept', signatoryName: 'A', signatoryTitle: 'B', termsVersionAccepted: 'v1' } })).status).toBe(409);
    expect(expectStatus(await post(`/campaigns/${third._id}/respond`, { token: brandUser.token, body: { decision: 'decline', reason: 'Budget moved' } }), 200).body.status).toBe('declined');
    expectStatus(await post(`/admin/campaigns/${camp2._id}/proposal`, { token: w.admin.token, body: proposal({ deliverables: [{ type: 'mention', dueDate: h.isoDate(9), requiresCreatorApproval: false }], validUntil: h.daysFromNow(-1).toISOString(), overrideConflicts: true, overrideReason: 'Test' }) }), 200);
    expect((await post(`/campaigns/${camp2._id}/respond`, { token: brandUser.token, body: { decision: 'decline' } })).status).toBe(409);
  });

  test('creator approval and the first payment confirm the campaign', async () => {
    const approve = (body) => post(`/admin/campaigns/${camp._id}/creator-approvals`, { token: w.admin.token, body });
    expect((await approve({ deliverableId: logo._id, decision: 'approved', evidence: 'n/a' })).status).toBe(409);
    expect((await approve({ deliverableId: 'missing', decision: 'approved', evidence: 'n/a' })).status).toBe(404);
    expect(expectStatus(await approve({ deliverableId: reel._id, decision: 'approved', evidence: 'WhatsApp confirmation from Asha, 12 Dec' }), 200).body.status).toBe('accepted');
    const pay = (mid, body) => post(`/admin/campaigns/${camp._id}/milestones/${mid}/mark-paid`, { token: w.admin.token, body: { paymentReference: 'UTR123', receivedAt: h.daysFromNow(0).toISOString(), ...body } });
    expect((await pay(gst[0]._id, { amountPaise: 1 })).status).toBe(422);
    expect((await pay('missing', { amountPaise: 590000 })).status).toBe(404);
    expect((await post(`/admin/campaigns/${camp._id}/deliverables/${reel._id}/drafts`, { token: w.admin.token, body: { previewUrl: 'https://example.org/draft' } })).status).toBe(409);
    expect(expectStatus(await pay(gst[0]._id, { amountPaise: 590000 }), 200).body.status).toBe('confirmed');
    expect((await pay(gst[0]._id, { amountPaise: 590000 })).status).toBe(409);
  });

  test('drafts are approved by both sides, published with disclosure and measured', async () => {
    const draft = (did, body = { previewUrl: 'https://example.org/draft-1', caption: 'Festive vibes #ad' }) => post(`/admin/campaigns/${camp._id}/deliverables/${did}/drafts`, { token: w.admin.token, body });
    expect((await draft(reel._id, { caption: 'x' })).status).toBe(400);
    expect(expectStatus(await draft(reel._id), 200).body.status).toBe('draft_submitted');
    expect((await draft(reel._id)).status).toBe(409);
    const review = (token, decision) => post(`/campaigns/${camp._id}/deliverables/${reel._id}/review`, { token, body: { decision, comment: `${decision} comment` } });
    expect(expectStatus(await review(brandUser.token, 'request_changes'), 200).body.status).toBe('changes_requested');
    expect((await review(brandUser.token, 'approve')).status).toBe(409);
    expectStatus(await draft(reel._id, { previewUrl: 'https://example.org/draft-2' }), 200);
    expect(expectStatus(await review(brandUser.token, 'approve'), 200).body.status).toBe('draft_submitted');
    const both = expectStatus(await review(w.admin.token, 'approve'), 200).body;
    expect(both.status).toBe('approved');
    expect(Object.keys(both.approvals).sort()).toEqual(['brand', 'league']);
    const publish = (did, body) => post(`/admin/campaigns/${camp._id}/deliverables/${did}/publish`, { token: w.admin.token, body: { liveUrl: 'https://instagram.example.org/p/1', disclosure: 'paid_partnership_label', publishedAt: h.daysFromNow(0).toISOString(), ...body } });
    expect((await publish(logo._id, {})).status).toBe(409);
    expect((await publish(reel._id, { disclosure: 'none' })).status).toBe(400);
    expect(expectStatus(await publish(reel._id, {}), 200).body.status).toBe('published');
    const metrics = (did) => post(`/admin/campaigns/${camp._id}/deliverables/${did}/metrics`, { token: w.admin.token, body: { views: 50000, reach: 30000, engagements: 2400, asOf: h.daysFromNow(0).toISOString(), source: 'Instagram insights' } });
    expect((await metrics(logo._id)).status).toBe(409);
    expect(expectStatus(await metrics(reel._id), 200).body.metrics.views).toBe(50000);
  });

  test('campaigns close with make-goods, then report and feedback', async () => {
    expect((await post(`/campaigns/${camp._id}/feedback`, { token: brandUser.token, body: { rating: 5 } })).status).toBe(409);
    const close = (body) => post(`/admin/campaigns/${camp._id}/close`, { token: w.admin.token, body });
    const open = await close({ summary: 'Done' });
    expect(open.status).toBe(422);
    expect(open.body.error.details).toEqual([logo._id]);
    expect(expectStatus(await close({ summary: 'Reel delivered; logo moved to next season as make-good', makeGoods: [{ deliverableId: logo._id, resolution: 'make_good', note: 'Jersey print missed the deadline' }] }), 200).body.status).toBe('completed');
    expect((await close({ summary: 'again' })).status).toBe(409);
    const rep = expectStatus(await get(`/campaigns/${camp._id}/report`, { token: brandUser.token }), 200).body;
    expect(rep).toMatchObject({ totals: { views: 50000, reach: 30000, engagements: 2400 }, deliverableCounts: { published: 1, planned: 1 } });
    expect(rep.milestones.map((m) => m.status)).toEqual(['paid', 'due']);
    expect(expectStatus(await post(`/campaigns/${camp._id}/feedback`, { token: brandUser.token, body: { rating: 4, comment: 'Smooth' } }), 200).body.rating).toBe(4);
    const csv = expectStatus(await get('/admin/reports/campaigns', { token: w.admin.token }), 200).text;
    expect(csv).toMatch(/Festive refresh,completed,1180000,590000,2,1/);
  });
});
