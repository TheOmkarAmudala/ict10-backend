'use strict';
const h = require('./helpers');
const db = require('../src/db');
const { buildWorld, registerPlayer, seedFinalisedMatch } = require('./world');

const { get, post, patch, del, expectStatus } = h;
const ZERO = '00000000-0000-4000-8000-000000000000';
const idem = () => `key-${Math.random().toString(36).slice(2, 12)}`;
let w; let fan; let finance; let finance2;

beforeAll(async () => {
  await h.start();
  w = await buildWorld({ playersPerTeam: 2 });
  fan = await h.otpUser('fan', 'Learner Fan');
  finance = await h.createStaff(w.root.token, ['finance'], { name: 'Finance One' });
  finance2 = await h.createStaff(w.root.token, ['finance'], { name: 'Finance Two' });
});
afterAll(() => h.stop('learning-finance-teamops'));

describe('learning modules', () => {
  let mod;
  test('admins publish modules; the public lists them by audience', async () => {
    const body = { title: 'Laws of T10', audience: 'player', topic: 'laws', lessons: [{ _id: 'l1', title: 'Overs and powerplay', type: 'article', body: 'Ten overs a side.' }, { _id: 'q1', title: 'Quiz', type: 'quiz' }], passMarkPercent: 70 };
    expect((await post('/admin/learning/modules', { token: fan.token, body })).status).toBe(403);
    expect((await post('/admin/learning/modules', { token: w.admin.token, body: { ...body, lessons: [] } })).status).toBe(400);
    mod = expectStatus(await post('/admin/learning/modules', { token: w.admin.token, body }), 201).body;
    expect(mod).toMatchObject({ status: 'draft', publishedAt: null, language: 'en' });
    expect((await get(`/learning/modules/${mod._id}`)).status).toBe(404);
    expectStatus(await get(`/learning/modules/${mod._id}`, { token: w.admin.token }), 200);
    const pubd = expectStatus(await patch(`/admin/learning/modules/${mod._id}`, { token: w.admin.token, body: { status: 'published' } }), 200).body;
    expect(pubd.publishedAt).toBeTruthy();
    expectStatus(await post('/admin/learning/modules', { token: w.admin.token, body: { ...body, title: 'Umpire basics', audience: 'official', status: 'published' } }), 201);
    expectStatus(await post('/admin/learning/modules', { token: w.admin.token, body: { ...body, title: 'Safeguarding', audience: 'all', status: 'published' } }), 201);
    const list = expectStatus(await get('/learning/modules', { query: { audience: 'player' } }), 200).body;
    expect(list.items.map((m) => m.title).sort()).toEqual(['Laws of T10', 'Safeguarding']);
    expect(list.items[0].lessonCount).toBe(2);
    expect(expectStatus(await get('/learning/modules', { query: { topic: 'laws' } }), 200).body.total).toBe(3);
    expect((await patch(`/admin/learning/modules/${ZERO}`, { token: w.admin.token, body: { status: 'archived' } })).status).toBe(404);
  });

  test('progress counts lessons and quiz passes and completes the module', async () => {
    const send = (b) => post(`/learning/modules/${mod._id}/progress`, { token: fan.token, body: b });
    expect((await send({ lessonId: 'nope' })).status).toBe(400);
    expect((await send({ lessonId: 'q1' })).status).toBe(400);
    let p = expectStatus(await send({ lessonId: 'l1' }), 200).body;
    expect(p).toMatchObject({ percent: 50, status: 'in_progress' });
    p = expectStatus(await send({ lessonId: 'q1', quizScorePercent: 50 }), 200).body;
    expect(p).toMatchObject({ percent: 50, quizScores: { q1: 50 } });
    p = expectStatus(await send({ lessonId: 'q1', quizScorePercent: 90 }), 200).body;
    expect(p).toMatchObject({ percent: 100, status: 'completed' });
    const firstDone = p.completedAt;
    p = expectStatus(await send({ lessonId: 'q1', quizScorePercent: 40 }), 200).body;
    expect(p.quizScores.q1).toBe(90);
    expect(p.completedAt).toBe(firstDone);
    const detail = expectStatus(await get(`/learning/modules/${mod._id}`, { token: fan.token }), 200).body;
    expect(detail.myProgress.status).toBe('completed');
    const mine = expectStatus(await get('/learning/progress/me', { token: fan.token }), 200).body;
    expect(mine).toMatchObject({ completed: 1 });
    expect(mine.items[0].moduleTitle).toBe('Laws of T10');
    expect((await post(`/learning/modules/${ZERO}/progress`, { token: fan.token, body: { lessonId: 'l1' } })).status).toBe(404);
  });
});

describe('opportunities', () => {
  let trial;
  test('admins publish trials and camps; people register interest once', async () => {
    expect((await post('/admin/opportunities', { token: w.admin.token, body: { title: 'Bad', type: 'camp', minAge: 20, maxAge: 10 } })).status).toBe(400);
    expect((await post('/admin/opportunities', { token: w.admin.token, body: { title: 'Bad', type: 'camp', startDate: h.isoDate(5), endDate: h.isoDate(1) } })).status).toBe(400);
    trial = expectStatus(await post('/admin/opportunities', { token: w.admin.token, body: { title: 'Hyderabad trials', type: 'trial', districtIds: [w.d1._id], applyBy: h.isoDate(10), capacity: 2, seasonId: w.season._id } }), 201).body;
    const anywhere = expectStatus(await post('/admin/opportunities', { token: w.admin.token, body: { title: 'Online umpiring course', type: 'umpiring_course' } }), 201).body;
    const closed = expectStatus(await post('/admin/opportunities', { token: w.admin.token, body: { title: 'Old camp', type: 'camp', applyBy: h.isoDate(-1) } }), 201).body;
    const inD1 = expectStatus(await get('/opportunities', { query: { districtId: w.d1._id } }), 200).body.items.map((o) => o.title);
    expect(inD1).toEqual(expect.arrayContaining(['Hyderabad trials', 'Online umpiring course']));
    const inD2 = expectStatus(await get('/opportunities', { query: { districtId: w.d2._id, type: 'trial' } }), 200).body.items;
    expect(inD2).toHaveLength(0);
    const p = w.players.A[0];
    expectStatus(await post(`/opportunities/${trial._id}/interest`, { token: p.token, body: { registrationId: p.registration._id } }), 201);
    expect((await post(`/opportunities/${trial._id}/interest`, { token: p.token, body: {} })).status).toBe(409);
    expect((await post(`/opportunities/${trial._id}/interest`, { token: fan.token, body: { registrationId: p.registration._id } })).status).toBe(400);
    expectStatus(await post(`/opportunities/${trial._id}/interest`, { token: fan.token, body: { note: 'Keen' } }), 201);
    expect((await post(`/opportunities/${trial._id}/interest`, { token: w.players.B[0].token, body: {} })).status).toBe(422);
    expect((await post(`/opportunities/${closed._id}/interest`, { token: fan.token, body: {} })).status).toBe(422);
    expect((await post(`/opportunities/${ZERO}/interest`, { token: fan.token, body: {} })).status).toBe(404);
    expectStatus(await post(`/opportunities/${anywhere._id}/interest`, { token: fan.token, body: {} }), 201);
    const list = expectStatus(await get(`/admin/opportunities/${trial._id}/interests`, { token: w.admin.token }), 200).body;
    expect(list.total).toBe(2);
    expect(list.items.every((x) => x.name)).toBe(true);
    expect((await get(`/admin/opportunities/${ZERO}/interests`, { token: w.admin.token })).status).toBe(404);
  });
});

async function paidOrder(name) {
  const p = await registerPlayer(w, { district: w.d1, name, kit: { productId: w.product._id, size: 'M', fulfilmentMethod: 'collection' } });
  const co = expectStatus(await post(`/registrations/${p.registration._id}/checkout`, { token: p.token, headers: { 'Idempotency-Key': idem() } }), 201).body;
  const payId = `pay_${Math.random().toString(36).slice(2, 10)}`;
  expectStatus(await post('/payments/verify', { token: p.token, body: { gatewayOrderId: co.checkout.gatewayOrderId, gatewayPaymentId: payId, signature: h.signCheckout(co.checkout.gatewayOrderId, payId) } }), 200);
  return { ...p, payId, orderId: co.order._id };
}

describe('finance operations', () => {
  let o1; let o2;
  beforeAll(async () => { o1 = await paidOrder('Settle One'); o2 = await paidOrder('Settle Two'); });

  test('settlement import matches payments and flags the rest', async () => {
    const body = {
      settlementId: 'setl_001', settledOn: h.isoDate(0), utr: 'UTR123456',
      rows: [
        { paymentId: o1.payId, grossPaise: 299900, feePaise: 5998, taxOnFeePaise: 1080 },
        { paymentId: o2.payId, grossPaise: 100, feePaise: 2 },
        { paymentId: 'pay_unknown', grossPaise: 500, feePaise: 10 },
      ],
    };
    expect((await post('/admin/finance/settlements/import', { token: fan.token, body })).status).toBe(403);
    const s = expectStatus(await post('/admin/finance/settlements/import', { token: finance.token, body }), 201).body;
    expect(s).toMatchObject({ matched: 1, exceptions: 2 });
    expect(s.lines.map((l) => l.status)).toEqual(['matched', 'amount_mismatch', 'unmatched']);
    expect(s.lines[0].netPaise).toBe(299900 - 5998 - 1080);
    expect(s.totals.grossPaise).toBe(299900 + 100 + 500);
    expect((await post('/admin/finance/settlements/import', { token: finance.token, body })).status).toBe(409);
    const list = expectStatus(await get('/admin/finance/settlements', { token: finance.token }), 200).body;
    expect(list.items[0]).toMatchObject({ settlementId: 'setl_001', lineCount: 3 });
    expect(list.items[0].lines).toBeUndefined();
    const order = expectStatus(await get(`/orders/${o1.orderId}`, { token: finance.token }), 200).body;
    expect(order.settlement).toMatchObject({ settlementId: 'setl_001', feePaise: 5998 });
    const csv = expectStatus(await get('/admin/finance/reconciliation/export', { token: finance.token, query: { status: 'open' } }), 200);
    expect(csv.headers['content-type']).toMatch(/text\/csv/);
    expect(csv.text).toMatch(/settlement_unmatched/);
    expect(csv.text).toMatch(/settlement_amount_mismatch/);
    expectStatus(await get('/admin/finance/reconciliation/export', { token: finance.token }), 200);
  });

  test('invoices are listed and a processed refund gets one credit note', async () => {
    const inv = expectStatus(await get('/admin/finance/invoices', { token: finance.token, query: { seasonId: w.season._id, from: h.isoDate(-1), to: h.isoDate(1) } }), 200).body;
    expect(inv.total).toBe(2);
    expect(inv.items[0].invoiceNo).toMatch(/^INV-/);
    expect(expectStatus(await get('/admin/finance/invoices', { token: finance.token, query: { from: h.isoDate(2) } }), 200).body.total).toBe(0);
    const rf = expectStatus(await post(`/admin/orders/${o1.orderId}/refunds`, { token: w.admin.token, body: { amountPaise: 11800, reason: 'Goodwill' } }), 201).body;
    expect(rf.status).toBe('processed');
    const cn = expectStatus(await post('/admin/finance/credit-notes', { token: finance.token, body: { refundId: rf._id, note: 'Goodwill' } }), 201).body;
    expect(cn).toMatchObject({ creditNoteNo: expect.stringMatching(/^CN-/), amountPaise: 11800, taxablePaise: 10000, gstPaise: 1800, gstRatePercent: 18 });
    expect((await post('/admin/finance/credit-notes', { token: finance.token, body: { refundId: rf._id } })).status).toBe(409);
    expect((await post('/admin/finance/credit-notes', { token: finance.token, body: { refundId: ZERO } })).status).toBe(404);
    const pending = await db.col('refunds').insertOne({ _id: require('crypto').randomUUID(), orderId: o2.orderId, amountPaise: 1000, status: 'pending_approval' }); // eslint-disable-line global-require
    expect((await post('/admin/finance/credit-notes', { token: finance.token, body: { refundId: pending._id } })).status).toBe(422);
    expect(expectStatus(await get('/admin/finance/credit-notes', { token: finance.token, query: { orderId: o1.orderId } }), 200).body.total).toBe(1);
  });

  test('disputes follow their states and mark the order', async () => {
    const body = { orderId: o1.orderId, gatewayDisputeId: 'disp_1', amountPaise: 299900, reason: 'Not recognised', respondBy: h.isoDate(7) };
    expect((await post('/admin/finance/disputes', { token: finance.token, body: { ...body, amountPaise: 999999 } })).status).toBe(400);
    expect((await post('/admin/finance/disputes', { token: finance.token, body: { ...body, orderId: ZERO } })).status).toBe(404);
    const d = expectStatus(await post('/admin/finance/disputes', { token: finance.token, body }), 201).body;
    expect(d).toMatchObject({ status: 'open', ref: expect.stringMatching(/^DSP-/) });
    expect((await post('/admin/finance/disputes', { token: finance.token, body })).status).toBe(409);
    expect((await patch(`/admin/finance/disputes/${d._id}`, { token: finance.token, body: { status: 'won' } })).status).toBe(409);
    expectStatus(await patch(`/admin/finance/disputes/${d._id}`, { token: finance.token, body: { status: 'under_review' } }), 200);
    expect((await patch(`/admin/finance/disputes/${d._id}`, { token: finance.token, body: { status: 'evidence_submitted' } })).status).toBe(400);
    expectStatus(await patch(`/admin/finance/disputes/${d._id}`, { token: finance.token, body: { status: 'evidence_submitted', evidenceAssetIds: [ZERO], note: 'Receipt and collection log' } }), 200);
    const won = expectStatus(await patch(`/admin/finance/disputes/${d._id}`, { token: finance.token, body: { status: 'won' } }), 200).body;
    expect(won.closedAt).toBeTruthy();
    expect(won.history).toHaveLength(4);
    const order = await db.col('orders').findOne({ _id: o1.orderId });
    expect(order).toMatchObject({ disputed: false, disputeOutcome: 'won' });
    expect(expectStatus(await get('/admin/finance/disputes', { token: finance.token, query: { status: 'won' } }), 200).body.total).toBe(1);
    expect((await patch(`/admin/finance/disputes/${ZERO}`, { token: finance.token, body: { status: 'won' } })).status).toBe(404);
  });

  test('payouts need a second approver before they are paid', async () => {
    const vendor = { payeeType: 'vendor', payeeId: ZERO, amountPaise: 150000, purpose: 'Ground hire', reference: 'INV-77' };
    expect((await post('/admin/finance/payouts', { token: finance.token, body: { ...vendor, payeeType: 'official' } })).status).toBe(422);
    const po = expectStatus(await post('/admin/finance/payouts', { token: finance.token, body: vendor }), 201).body;
    expect(po).toMatchObject({ status: 'pending_approval', payoutNo: expect.stringMatching(/^PO-/) });
    expect((await post(`/admin/finance/payouts/${po._id}/mark-paid`, { token: finance.token, body: { utr: 'UTR998877', paidOn: h.isoDate(0) } })).status).toBe(409);
    expect((await post(`/admin/finance/payouts/${po._id}/decision`, { token: finance.token, body: { decision: 'approve' } })).status).toBe(403);
    const ok = expectStatus(await post(`/admin/finance/payouts/${po._id}/decision`, { token: finance2.token, body: { decision: 'approve' } }), 200).body;
    expect(ok).toMatchObject({ status: 'approved', decidedBy: finance2.user._id });
    expect((await post(`/admin/finance/payouts/${po._id}/decision`, { token: finance2.token, body: { decision: 'approve' } })).status).toBe(409);
    expect((await post(`/admin/finance/payouts/${po._id}/mark-paid`, { token: finance.token, body: { utr: 'bad utr!', paidOn: h.isoDate(0) } })).status).toBe(400);
    const paid = expectStatus(await post(`/admin/finance/payouts/${po._id}/mark-paid`, { token: finance.token, body: { utr: 'UTR998877', paidOn: h.isoDate(0) } }), 200).body;
    expect(paid.status).toBe('paid');
    const po2 = expectStatus(await post('/admin/finance/payouts', { token: finance.token, body: vendor }), 201).body;
    expect(expectStatus(await post(`/admin/finance/payouts/${po2._id}/decision`, { token: w.admin.token, body: { decision: 'reject', reason: 'Duplicate' } }), 200).body.status).toBe('rejected');
    expect(expectStatus(await get('/admin/finance/payouts', { token: finance.token, query: { status: 'paid' } }), 200).body.total).toBe(1);
    expect((await post(`/admin/finance/payouts/${ZERO}/decision`, { token: finance2.token, body: { decision: 'approve' } })).status).toBe(404);
    expect((await post(`/admin/finance/payouts/${ZERO}/mark-paid`, { token: finance2.token, body: { utr: 'UTR998877', paidOn: h.isoDate(0) } })).status).toBe(404);
  });

  test('ledger adjustments need a second approver', async () => {
    expect((await post('/admin/finance/adjustments', { token: finance.token, body: { amountPaise: 0, category: 'other', reason: 'x' } })).status).toBe(400);
    expect((await post('/admin/finance/adjustments', { token: finance.token, body: { orderId: ZERO, amountPaise: -100, category: 'correction', reason: 'x' } })).status).toBe(400);
    const a = expectStatus(await post('/admin/finance/adjustments', { token: finance.token, body: { orderId: o2.orderId, amountPaise: -1080, category: 'gateway_fee', reason: 'GST on fee' } }), 201).body;
    expect((await post(`/admin/finance/adjustments/${a._id}/decision`, { token: finance.token, body: { decision: 'approve' } })).status).toBe(403);
    const ok = expectStatus(await post(`/admin/finance/adjustments/${a._id}/decision`, { token: finance2.token, body: { decision: 'approve' } }), 200).body;
    expect(ok.status).toBe('approved');
    expect(ok.postedAt).toBeTruthy();
    expect(expectStatus(await get('/admin/finance/adjustments', { token: finance.token, query: { status: 'approved' } }), 200).body.total).toBe(1);
  });
});

describe('franchise portal additions', () => {
  beforeAll(async () => {
    await seedFinalisedMatch(w, { winner: 'A', batterA: w.players.A[0].registration._id, bowlerB: w.players.B[0].registration._id, startOffsetDays: -3 });
    await seedFinalisedMatch(w, { winner: 'B', runsA: 90, runsB: 91, startOffsetDays: -1 });
    await seedFinalisedMatch(w, { type: 'tie', runsA: 80, runsB: 80, startOffsetDays: -2 });
    await seedFinalisedMatch(w, { type: 'no_result', startOffsetDays: -4 });
    await db.col('fixtures').insertOne({ _id: require('crypto').randomUUID(), seasonId: w.season._id, stage: 'league', teamAId: w.teamB._id, teamBId: w.teamA._id, startTime: h.daysFromNow(3), status: 'scheduled', officials: [], matchNo: 99 }); // eslint-disable-line global-require
  });

  test('fixtures list shows opponent, outcome and team-sheet state', async () => {
    const A = w.teamA._id;
    expect((await get(`/franchise/${A}/fixtures`, { token: w.ownerB.token, query: { seasonId: w.season._id } })).status).toBe(403);
    const all = expectStatus(await get(`/franchise/${A}/fixtures`, { token: w.ownerA.token, query: { seasonId: w.season._id } }), 200).body.items;
    expect(all).toHaveLength(5);
    expect(all.map((x) => x.outcome)).toEqual(['no_result', 'won', 'tie', 'lost', null]);
    expect(all[1]).toMatchObject({ opponentName: 'Warangal Warriors', home: true, teamSheet: 'verified' });
    const up = expectStatus(await get(`/franchise/${A}/fixtures`, { token: w.ownerA.token, query: { seasonId: w.season._id, status: 'upcoming' } }), 200).body.items;
    expect(up).toHaveLength(1);
    expect(up[0]).toMatchObject({ home: false, teamSheet: 'not_submitted' });
    expect(expectStatus(await get(`/franchise/${A}/fixtures`, { token: w.ownerA.token, query: { seasonId: w.season._id, status: 'completed' } }), 200).body.items).toHaveLength(4);
  });

  test('performance and player stats come from finalised matches', async () => {
    const perf = expectStatus(await get(`/franchise/${w.teamA._id}/performance`, { token: w.ownerA.token, query: { seasonId: w.season._id } }), 200).body;
    expect(perf).toMatchObject({ played: 4, won: 1, lost: 1, tied: 1, noResult: 1, teams: 2, form: ['N', 'W', 'T', 'L'] });
    expect(perf.runsFor).toBe(120 + 90 + 80 + 120);
    expect(perf.highestTotal).toBe(120);
    expect(perf.lowestTotal).toBe(80);
    expect(perf.position).toBeGreaterThanOrEqual(1);
    const stats = expectStatus(await get(`/franchise/${w.teamA._id}/player-stats`, { token: w.ownerA.token, query: { seasonId: w.season._id } }), 200).body.items;
    const star = stats.find((s) => s.registrationId === w.players.A[0].registration._id);
    expect(star).toMatchObject({ matches: 1, runs: 45, sixes: 3, strikeRate: 225 });
    const bStats = expectStatus(await get(`/franchise/${w.teamB._id}/player-stats`, { token: w.ownerB.token, query: { seasonId: w.season._id } }), 200).body.items;
    expect(bStats.find((s) => s.registrationId === w.players.B[0].registration._id)).toMatchObject({ wickets: 2, catches: 1, economy: 9 });
  });

  test('staff list, staff removal and documents', async () => {
    const mgr = await h.createStaff(w.admin.token, ['team_manager'], { name: 'Manager A' });
    expectStatus(await post(`/admin/franchises/${w.teamA._id}/staff`, { token: w.admin.token, body: { userId: mgr.user._id, staffRole: 'team_manager' } }), 200);
    const managerToken = await h.staffLogin(mgr.email, mgr.password);
    const staff = expectStatus(await get(`/franchise/${w.teamA._id}/staff`, { token: managerToken }), 200).body.items;
    expect(staff.map((s) => s.staffRole).sort()).toEqual(['franchise_owner', 'team_manager']);
    expect(staff.every((s) => s.accountStatus === 'active')).toBe(true);

    const up = expectStatus(await post('/media/uploads', { token: w.ownerA.token, body: { fileName: 'agreement.pdf', contentType: 'application/pdf', sizeBytes: 20, type: 'document' } }), 201).body;
    expect((await post(`/franchise/${w.teamA._id}/documents`, { token: w.ownerA.token, body: { title: 'Agreement', type: 'franchise_agreement', assetId: up.asset._id } })).status).toBe(400);
    await h.request(h.getApp()).put(up.upload.url).set('Content-Type', 'application/pdf').send(Buffer.from('%PDF-1.4 agreement'));
    expectStatus(await post(`/franchise/${w.teamA._id}/documents`, { token: w.ownerA.token, body: { title: 'Agreement', type: 'franchise_agreement', assetId: up.asset._id } }), 201);
    expectStatus(await post(`/franchise/${w.teamA._id}/documents`, { token: w.ownerA.token, body: { title: 'Insurance', type: 'insurance', assetId: up.asset._id, visibility: 'all_staff' } }), 201);
    expect((await post(`/franchise/${w.teamA._id}/documents`, { token: managerToken, body: { title: 'X', type: 'other', assetId: up.asset._id } })).status).toBe(403);
    expect(expectStatus(await get(`/franchise/${w.teamA._id}/documents`, { token: w.ownerA.token }), 200).body.items).toHaveLength(2);
    expect(expectStatus(await get(`/franchise/${w.teamA._id}/documents`, { token: w.ownerA.token, query: { type: 'insurance' } }), 200).body.items).toHaveLength(1);
    expect(expectStatus(await get(`/franchise/${w.teamA._id}/documents`, { token: managerToken }), 200).body.items.map((d) => d.title)).toEqual(['Insurance']);

    expect((await del(`/admin/franchises/${w.teamA._id}/staff/${mgr.user._id}`, { token: w.admin.token })).status).toBe(400);
    expect((await del(`/admin/franchises/${w.teamA._id}/staff/${ZERO}`, { token: w.admin.token, query: { reason: 'Left' } })).status).toBe(404);
    expect((await del(`/admin/franchises/${ZERO}/staff/${ZERO}`, { token: w.admin.token, query: { reason: 'Left' } })).status).toBe(404);
    expectStatus(await del(`/admin/franchises/${w.teamA._id}/staff/${mgr.user._id}`, { token: w.admin.token, query: { reason: 'Left the club' } }), 200);
    expect((await get(`/franchise/${w.teamA._id}/staff`, { token: managerToken })).status).toBe(401);
    const fresh = await h.staffLogin(mgr.email, mgr.password);
    expect((await get(`/franchise/${w.teamA._id}/staff`, { token: fresh })).status).toBe(403);
    expect((await get(`/franchise/${ZERO}/staff`, { token: w.admin.token })).status).toBe(404);
  });

  test('commercial view lists campaigns with my deliverables', async () => {
    await db.col('campaigns').insertOne({ _id: require('crypto').randomUUID(), ref: 'CMP-9', title: 'Kit sponsor', category: 'apparel', status: 'in_delivery', startDate: h.daysFromNow(-5), endDate: h.daysFromNow(30), preferredFranchiseIds: [], deliverables: [ // eslint-disable-line global-require
      { _id: 'd1', franchiseId: w.teamA._id, type: 'reel', status: 'draft' }, { _id: 'd2', franchiseId: w.teamA._id, type: 'post', status: 'approved' }, { _id: 'd3', franchiseId: w.teamB._id, type: 'post', status: 'draft' }] });
    const c = expectStatus(await get(`/franchise/${w.teamA._id}/commercial`, { token: w.ownerA.token }), 200).body;
    expect(c.activeCampaigns).toBe(1);
    expect(c.items[0].deliverables.map((d) => d._id)).toEqual(['d1', 'd2']);
    expect(c.items[0].deliverablesDue).toBe(1);
  });
});

describe('duplicate check', () => {
  test('finds candidates and records the outcome', async () => {
    const a = await registerPlayer(w, { district: w.d1, name: 'Twin Name', dob: '2000-01-01' });
    const b = await registerPlayer(w, { district: w.d1, name: 'Twin Name', dob: '2000-01-01' });
    const r = expectStatus(await get(`/admin/registrations/${b.registration._id}/duplicates`, { token: w.admin.token }), 200).body;
    expect(r.flags).toContain('possible_duplicate_name_dob');
    const cand = r.candidates.find((x) => x.registrationId === a.registration._id);
    expect(cand.reasons).toEqual(expect.arrayContaining(['same_name_and_dob', 'same_email']));
    expect((await post(`/admin/registrations/${b.registration._id}/duplicates/resolve`, { token: w.admin.token, body: { decision: 'duplicate', reason: 'x' } })).status).toBe(400);
    expect((await post(`/admin/registrations/${b.registration._id}/duplicates/resolve`, { token: w.admin.token, body: { decision: 'duplicate', duplicateOfId: ZERO, reason: 'x' } })).status).toBe(400);
    const notDup = expectStatus(await post(`/admin/registrations/${b.registration._id}/duplicates/resolve`, { token: w.admin.token, body: { decision: 'not_duplicate', reason: 'Different people, checked ID' } }), 200).body;
    expect(notDup.duplicateFlags).toEqual([]);
    expect(notDup.status.application).toBe('submitted');
    const dup = expectStatus(await post(`/admin/registrations/${a.registration._id}/duplicates/resolve`, { token: w.admin.token, body: { decision: 'duplicate', duplicateOfId: b.registration._id, reason: 'Same person' } }), 200).body;
    expect(dup.status.application).toBe('rejected_duplicate');
    expect((await get(`/admin/registrations/${ZERO}/duplicates`, { token: w.admin.token })).status).toBe(404);
    expect((await post(`/admin/registrations/${ZERO}/duplicates/resolve`, { token: w.admin.token, body: { decision: 'not_duplicate', reason: 'x' } })).status).toBe(404);
    const solo = expectStatus(await get(`/admin/registrations/${w.players.B[1].registration._id}/duplicates`, { token: w.admin.token }), 200).body;
    expect(solo.candidates).toEqual([]);
  });
});
