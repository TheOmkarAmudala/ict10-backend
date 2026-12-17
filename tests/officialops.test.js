'use strict';
const h = require('./helpers');
const db = require('../src/db');
const { buildWorld } = require('./world');
const { decrypt, encrypt, mask } = require('../src/lib/crypto');
const { feeFor, trainingStatus } = require('../src/modules/officialops');

const { get, post, put, expectStatus } = h;
const ZERO = '00000000-0000-4000-8000-000000000000';
let w; let ump; let scorer; let finance; let fan;
const fixtures = {};

async function seedFixture(name, { status, stage = 'league', days, officials }) {
  const id = require('crypto').randomUUID(); // eslint-disable-line global-require
  await db.col('fixtures').insertOne({ _id: id, seasonId: w.season._id, matchNo: Object.keys(fixtures).length + 1, stage, teamAId: w.teamA._id, teamBId: w.teamB._id, startTime: h.daysFromNow(days), status, officials });
  fixtures[name] = id;
  return id;
}

beforeAll(async () => {
  await h.start();
  w = await buildWorld();
  ump = await h.createStaff(w.root.token, ['umpire'], { name: 'Umpire Ravi' });
  scorer = await h.createStaff(w.root.token, ['scorer'], { name: 'Scorer Asha' });
  finance = await h.createStaff(w.root.token, ['finance'], { name: 'Finance Desk' });
  fan = await h.otpUser('fan', 'Curious Fan');
  await seedFixture('done', { status: 'finalised', days: -10, officials: [{ userId: ump.user._id, role: 'on_field_umpire', acknowledged: true }, { userId: scorer.user._id, role: 'scorer' }] });
  await seedFixture('final', { status: 'completed', stage: 'final', days: -3, officials: [{ userId: ump.user._id, role: 'third_umpire' }] });
  await seedFixture('next', { status: 'scheduled', days: 4, officials: [{ userId: ump.user._id, role: 'on_field_umpire' }] });
  await seedFixture('later', { status: 'confirmed', days: 9, officials: [{ userId: ump.user._id, role: 'referee', acknowledged: true }] });
});
afterAll(() => h.stop('officialops'));

describe('field encryption', () => {
  test('round trips, is randomised and rejects tampering', () => {
    const a = encrypt('123456789012'); const b = encrypt('123456789012');
    expect(a).not.toBe(b);
    expect(a.startsWith('v1:')).toBe(true);
    expect(decrypt(a)).toBe('123456789012');
    const parts = a.split(':'); parts[3] = Buffer.from('999999999999').toString('base64url');
    expect(() => decrypt(parts.join(':'))).toThrow();
    expect(() => decrypt('v2:a:b:c')).toThrow('Unknown ciphertext format');
    expect(() => decrypt('v1:a')).toThrow('Unknown ciphertext format');
    expect(mask('123456789012')).toBe('XXXXXXXX9012');
    expect(mask('12', 4)).toBe('12');
    expect(mask(null)).toBeNull();
  });
});

describe('official profile', () => {
  test('officials keep a profile; others cannot', async () => {
    expect(expectStatus(await get('/officials/me/profile', { token: ump.token }), 200).body).toMatchObject({ languages: [], certifications: [] });
    expect((await get('/officials/me/profile', { token: fan.token })).status).toBe(403);
    expect((await put('/officials/me/profile', { token: ump.token, body: {} })).status).toBe(400);
    expect((await put('/officials/me/profile', { token: ump.token, body: { homeDistrictId: ZERO } })).status).toBe(400);
    const p = expectStatus(await put('/officials/me/profile', { token: ump.token, body: { bio: 'BCCI level 1', languages: ['Telugu', 'Hindi'], experienceYears: 6, homeDistrictId: w.d1._id, certifications: [{ name: 'Level 1 umpire', validUntil: '2028-03-31' }] } }), 200).body;
    expect(p).toMatchObject({ userId: ump.user._id, experienceYears: 6 });
    const p2 = expectStatus(await put('/officials/me/profile', { token: ump.token, body: { travelRadiusKm: 150 } }), 200).body;
    expect(p2).toMatchObject({ bio: 'BCCI level 1', travelRadiusKm: 150, _id: p._id });
    expect(expectStatus(await get('/officials/me/profile', { token: ump.token }), 200).body.languages).toEqual(['Telugu', 'Hindi']);
  });
});

describe('bank details with finance approval', () => {
  let first; let second;
  test('officials submit details that stay masked and wait for approval', async () => {
    expect((await put('/officials/me/bank-details', { token: ump.token, body: { accountName: 'Ravi K', accountNumber: '12AB', ifsc: 'SBIN0001234' } })).status).toBe(400);
    expect((await put('/officials/me/bank-details', { token: ump.token, body: { accountName: 'Ravi K', accountNumber: '123456789012', ifsc: 'BAD' } })).status).toBe(400);
    first = expectStatus(await put('/officials/me/bank-details', { token: ump.token, body: { accountName: 'Ravi K', accountNumber: '123456789012', ifsc: 'sbin0001234', upiId: 'ravi@okhdfc' } }), 202).body;
    expect(first).toMatchObject({ accountNumber: 'XXXXXXXX9012', ifsc: 'SBIN0001234', status: 'pending_approval' });
    const stored = await db.col('official_bank_details').findOne({ _id: first._id });
    expect(JSON.stringify(stored)).not.toContain('123456789012');
    expect(decrypt(stored.accountNumberEnc)).toBe('123456789012');
    const mine = expectStatus(await get('/officials/me/bank-details', { token: ump.token }), 200).body;
    expect(mine.current).toBeNull();
    expect(mine.latestRequest.status).toBe('pending_approval');
  });

  test('finance approves; the officer cannot approve their own and rejections need a reason', async () => {
    expect((await get('/admin/officials/bank-changes', { token: ump.token })).status).toBe(403);
    const q = expectStatus(await get('/admin/officials/bank-changes', { token: finance.token }), 200).body;
    expect(q.items).toHaveLength(1);
    expect(q.items[0]).toMatchObject({ officialName: 'Umpire Ravi', accountNumber: 'XXXXXXXX9012' });
    expect(q.items[0].accountNumberEnc).toBeUndefined();
    expect((await post(`/admin/officials/bank-changes/${first._id}/decision`, { token: finance.token, body: { decision: 'reject' } })).status).toBe(400);
    expect((await post(`/admin/officials/bank-changes/${ZERO}/decision`, { token: finance.token, body: { decision: 'approve' } })).status).toBe(404);
    const ok = expectStatus(await post(`/admin/officials/bank-changes/${first._id}/decision`, { token: finance.token, body: { decision: 'approve' } }), 200).body;
    expect(ok.status).toBe('approved');
    expect((await post(`/admin/officials/bank-changes/${first._id}/decision`, { token: finance.token, body: { decision: 'approve' } })).status).toBe(409);
    const note = await db.col('messages').findOne({ userId: ump.user._id, subject: 'Bank details approved' });
    expect(note).toBeTruthy();
    await db.col('official_bank_details').insertOne({ _id: '33333333-3333-4333-8333-333333333333', userId: finance.user._id, status: 'pending_approval', requestedBy: finance.user._id, accountNumberMasked: 'X1', createdAt: new Date() });
    expect((await post('/admin/officials/bank-changes/33333333-3333-4333-8333-333333333333/decision', { token: finance.token, body: { decision: 'approve' } })).status).toBe(403);
  });

  test('a later change replaces the approved one only once approved, and a resubmission withdraws the older request', async () => {
    second = expectStatus(await put('/officials/me/bank-details', { token: ump.token, body: { accountName: 'Ravi K', accountNumber: '998877665544', ifsc: 'HDFC0000001' } }), 202).body;
    const third = expectStatus(await put('/officials/me/bank-details', { token: ump.token, body: { accountName: 'Ravi K', accountNumber: '111122223333', ifsc: 'HDFC0000001' } }), 202).body;
    expect((await db.col('official_bank_details').findOne({ _id: second._id })).status).toBe('withdrawn');
    let mine = expectStatus(await get('/officials/me/bank-details', { token: ump.token }), 200).body;
    expect(mine.current.accountNumber).toBe('XXXXXXXX9012');
    expectStatus(await post(`/admin/officials/bank-changes/${third._id}/decision`, { token: w.admin.token, body: { decision: 'approve' } }), 200);
    mine = expectStatus(await get('/officials/me/bank-details', { token: ump.token }), 200).body;
    expect(mine.current.accountNumber).toBe('XXXXXXXX3333');
    expect((await db.col('official_bank_details').findOne({ _id: first._id })).status).toBe('superseded');
    expect(expectStatus(await get('/admin/officials/bank-changes', { token: finance.token, query: { status: 'superseded', userId: ump.user._id } }), 200).body.total).toBe(1);
    const rej = expectStatus(await put('/officials/me/bank-details', { token: scorer.token, body: { accountName: 'Asha', accountNumber: '555566667777', ifsc: 'ICIC0000002' } }), 202).body;
    expect(expectStatus(await post(`/admin/officials/bank-changes/${rej._id}/decision`, { token: finance.token, body: { decision: 'reject', reason: 'Name does not match PAN' } }), 200).body.decisionReason).toBe('Name does not match PAN');
    expect(expectStatus(await get('/officials/me/bank-details', { token: scorer.token }), 200).body.latestRequest.status).toBe('rejected');
  });
});

describe('fees and payments', () => {
  test('finance sets fees by duty with stage overrides', async () => {
    expect((await put('/admin/officials/fees', { token: ump.token, body: { seasonId: w.season._id, role: 'scorer', amountPaise: 1 } })).status).toBe(403);
    expect((await put('/admin/officials/fees', { token: finance.token, body: { seasonId: ZERO, role: 'scorer', amountPaise: 1 } })).status).toBe(400);
    expectStatus(await put('/admin/officials/fees', { token: finance.token, body: { seasonId: w.season._id, role: 'on_field_umpire', amountPaise: 300000, travelAllowancePaise: 50000 } }), 200);
    expectStatus(await put('/admin/officials/fees', { token: finance.token, body: { seasonId: w.season._id, role: 'third_umpire', amountPaise: 200000 } }), 200);
    expectStatus(await put('/admin/officials/fees', { token: finance.token, body: { seasonId: w.season._id, role: 'third_umpire', stage: 'final', amountPaise: 500000 } }), 200);
    const upd = expectStatus(await put('/admin/officials/fees', { token: finance.token, body: { seasonId: w.season._id, role: 'scorer', amountPaise: 150000 } }), 200).body;
    expectStatus(await put('/admin/officials/fees', { token: finance.token, body: { seasonId: w.season._id, role: 'scorer', amountPaise: 160000 } }), 200);
    const list = expectStatus(await get('/admin/officials/fees', { token: w.admin.token, query: { seasonId: w.season._id } }), 200).body;
    expect(list.items).toHaveLength(4);
    expect(list.items.find((f) => f._id === upd._id).amountPaise).toBe(160000);
    expect((await get('/admin/officials/fees', { token: finance.token })).status).toBe(400);
  });

  test('feeFor prefers the stage fee and falls back to the season default', () => {
    const fees = [{ seasonId: 's', role: 'scorer', stage: null, amountPaise: 100, travelAllowancePaise: 5 }, { seasonId: 's', role: 'scorer', stage: 'final', amountPaise: 300 }];
    expect(feeFor(fees, { seasonId: 's', stage: 'final' }, 'scorer')).toBe(300);
    expect(feeFor(fees, { seasonId: 's', stage: 'league' }, 'scorer')).toBe(105);
    expect(feeFor(fees, { seasonId: 's' }, 'scorer')).toBe(105);
    expect(feeFor(fees, { seasonId: 'x' }, 'scorer')).toBeNull();
    expect(feeFor(fees, { seasonId: 's' }, 'referee')).toBeNull();
  });

  test('officials see what they earned, what is paid and what is outstanding', async () => {
    const po = expectStatus(await post('/admin/finance/payouts', { token: finance.token, body: { payeeType: 'official', payeeId: ump.user._id, amountPaise: 350000, purpose: 'Match fee', fixtureIds: [fixtures.done] } }), 201).body;
    expectStatus(await post(`/admin/finance/payouts/${po._id}/decision`, { token: w.admin.token, body: { decision: 'approve' } }), 200);
    expectStatus(await post(`/admin/finance/payouts/${po._id}/mark-paid`, { token: finance.token, body: { utr: 'UTR123456', paidOn: h.isoDate(0) } }), 200);
    expectStatus(await post('/admin/finance/payouts', { token: finance.token, body: { payeeType: 'official', payeeId: ump.user._id, amountPaise: 100000, purpose: 'Final fee part' } }), 201);
    const r = expectStatus(await get('/officials/me/payments', { token: ump.token }), 200).body;
    expect(r.duties).toHaveLength(2);
    expect(r.duties.find((d) => d.fixtureId === fixtures.final)).toMatchObject({ role: 'third_umpire', stage: 'final', feePaise: 500000 });
    expect(r.duties.find((d) => d.fixtureId === fixtures.done).feePaise).toBe(350000);
    expect(r.totals).toMatchObject({ earnedPaise: 850000, paidPaise: 350000, inProgressPaise: 100000, outstandingPaise: 400000, earned: 8500, paid: 3500, feesMissing: 0 });
    expect(r.payouts[r.payouts.length - 1]).toMatchObject({ status: 'paid', utr: 'UTR123456' });
    const s = expectStatus(await get('/officials/me/payments', { token: scorer.token, query: { seasonId: w.season._id } }), 200).body;
    expect(s.totals).toMatchObject({ earnedPaise: 160000, outstandingPaise: 160000 });
    expect(expectStatus(await get('/officials/me/payments', { token: scorer.token, query: { seasonId: ZERO } }), 200).body.duties).toHaveLength(0);
  });
});

describe('training and dashboard', () => {
  test('admins record training; officials see expiry status', async () => {
    expect((await post('/admin/officials/training', { token: w.admin.token, body: { userId: fan.user._id, course: 'Laws', completedAt: h.isoDate(-10) } })).status).toBe(400);
    expect((await post('/admin/officials/training', { token: w.admin.token, body: { userId: ump.user._id, course: 'Laws', completedAt: h.isoDate(-10), certificateAssetId: ZERO } })).status).toBe(400);
    expect((await post('/admin/officials/training', { token: w.admin.token, body: { userId: ump.user._id, course: 'Laws', completedAt: h.isoDate(5) } })).status).toBe(400);
    expectStatus(await post('/admin/officials/training', { token: w.admin.token, body: { userId: ump.user._id, course: 'DRS protocol', completedAt: h.isoDate(-300), validUntil: h.isoDate(-1) } }), 201);
    expectStatus(await post('/admin/officials/training', { token: w.admin.token, body: { userId: ump.user._id, course: 'First aid', completedAt: h.isoDate(-20), validUntil: h.isoDate(10), score: 88 } }), 201);
    expectStatus(await post('/admin/officials/training', { token: w.admin.token, body: { userId: ump.user._id, course: 'Laws of T10', completedAt: h.isoDate(-5) } }), 201);
    const t = expectStatus(await get('/officials/me/training', { token: ump.token }), 200).body;
    expect(Object.fromEntries(t.items.map((x) => [x.course, x.status]))).toEqual({ 'DRS protocol': 'expired', 'First aid': 'expiring_soon', 'Laws of T10': 'valid' });
    const at = new Date('2027-01-01T00:00:00Z');
    expect(trainingStatus({ validUntil: '2027-01-31T00:00:01Z' }, at)).toBe('valid');
    expect(trainingStatus({ validUntil: '2027-01-30T23:59:59Z' }, at)).toBe('expiring_soon');
    expect(trainingStatus({ validUntil: '2026-12-31T23:59:59Z' }, at)).toBe('expired');
  });

  test('the dashboard shows the next match, things to do and money in progress', async () => {
    await db.col('official_evaluations').insertMany([
      { _id: require('crypto').randomUUID(), officialId: ump.user._id, sharedWithOfficial: true, scores: { decisionAccuracy: 4, communication: 5 } }, // eslint-disable-line global-require
      { _id: require('crypto').randomUUID(), officialId: ump.user._id, sharedWithOfficial: false, scores: { decisionAccuracy: 1 } }, // eslint-disable-line global-require
    ]);
    const d = expectStatus(await get('/officials/me/dashboard', { token: ump.token }), 200).body;
    expect(d.nextAssignment).toMatchObject({ _id: fixtures.next, role: 'on_field_umpire' });
    expect(d.upcomingCount).toBe(2);
    expect(d.todo.map((x) => x.type).sort()).toEqual(['acknowledge_assignment', 'certification_expiring', 'renew_certification']);
    expect(d.ratings).toEqual({ evaluations: 1, average: 4.5 });
    expect(d).toMatchObject({ bankDetailsApproved: true, payoutsInProgressPaise: 100000, activeConflicts: 0 });
    const s = expectStatus(await get('/officials/me/dashboard', { token: scorer.token }), 200).body;
    expect(s).toMatchObject({ nextAssignment: null, upcomingCount: 0, bankDetailsApproved: false, ratings: { evaluations: 0, average: null } });
    expect(s.todo).toEqual([{ type: 'add_bank_details' }]);
    expect((await get('/officials/me/dashboard', { token: fan.token })).status).toBe(403);
  });
});
