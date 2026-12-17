'use strict';
const h = require('./helpers');
const db = require('../src/db');
const { buildWorld } = require('./world');
const { activeBars } = require('../src/modules/discipline');

const { get, post, expectStatus } = h;
const ZERO = '00000000-0000-4000-8000-000000000000';
let w; let reviewer; let fan; let other; let ump; let kase;

beforeAll(async () => {
  await h.start();
  w = await buildWorld({ playersPerTeam: 1 });
  reviewer = await h.createStaff(w.root.token, ['admin'], { name: 'Panel Reviewer' });
  fan = await h.otpUser('fan', 'Complaining Fan');
  other = await h.otpUser('fan', 'Witness Fan');
  ump = await h.createStaff(w.root.token, ['umpire'], { name: 'Umpire Sanctioned' });
  kase = expectStatus(await post('/cases', { token: fan.token, body: { type: 'general_grievance', title: 'Abuse at the ground', description: 'A player abused spectators after the match.', requestedRemedy: 'Action under the code of conduct' } }), 201).body;
  expectStatus(await post(`/admin/cases/${kase._id}/transition`, { token: w.admin.token, body: { to: 'acknowledged' } }), 200);
  expectStatus(await post(`/admin/cases/${kase._id}/transition`, { token: w.admin.token, body: { to: 'assigned', assigneeId: reviewer.user._id } }), 200);
});
afterAll(() => h.stop('discipline'));

describe('hearings', () => {
  let hearing;
  test('only the assigned reviewer schedules hearings; parties are told', async () => {
    const body = { scheduledAt: h.daysFromNow(2).toISOString(), mode: 'video', meetingLink: 'https://meet.example.org/case', participantIds: [other.user._id] };
    expect((await post(`/admin/cases/${kase._id}/hearings`, { token: w.admin.token, body })).status).toBe(403);
    expect((await post(`/admin/cases/${kase._id}/hearings`, { token: reviewer.token, body: { ...body, meetingLink: undefined } })).status).toBe(400);
    expect((await post(`/admin/cases/${kase._id}/hearings`, { token: reviewer.token, body: { ...body, mode: 'in_person', meetingLink: undefined } })).status).toBe(400);
    expect((await post(`/admin/cases/${kase._id}/hearings`, { token: reviewer.token, body: { ...body, scheduledAt: h.daysFromNow(-1).toISOString() } })).status).toBe(400);
    expect((await post(`/admin/cases/${kase._id}/hearings`, { token: reviewer.token, body: { ...body, participantIds: [ZERO] } })).status).toBe(400);
    expect((await post(`/admin/cases/${ZERO}/hearings`, { token: reviewer.token, body })).status).toBe(404);
    hearing = expectStatus(await post(`/admin/cases/${kase._id}/hearings`, { token: reviewer.token, body }), 201).body;
    expect(hearing).toMatchObject({ status: 'scheduled', caseNo: kase.caseNo, durationMinutes: 30 });
    const clash = await post(`/admin/cases/${kase._id}/hearings`, { token: reviewer.token, body: { ...body, scheduledAt: new Date(h.daysFromNow(2).getTime() + 10 * 60000).toISOString() } });
    expect(clash.status).toBe(409);
    expect(await db.col('messages').countDocuments({ subject: `Hearing for case ${kase.caseNo}` })).toBe(2);
    expect((await db.col('cases').findOne({ _id: kase._id })).hearingAt).toBeTruthy();
  });

  test('the filer sees the hearing without internal notes; strangers see nothing', async () => {
    const mine = expectStatus(await get(`/cases/${kase._id}/hearings`, { token: fan.token }), 200).body.items;
    expect(mine).toHaveLength(1);
    expect(mine[0].meetingLink).toBe('https://meet.example.org/case');
    expect(mine[0].convenorId).toBeUndefined();
    expect(expectStatus(await get(`/cases/${kase._id}/hearings`, { token: reviewer.token }), 200).body.items[0].convenorId).toBe(reviewer.user._id);
    expect((await get(`/cases/${kase._id}/hearings`, { token: other.token })).status).toBe(404);
  });

  test('hearings are recorded once, and only after they start when held', async () => {
    const path = `/admin/cases/${kase._id}/hearings/${hearing._id}/record`;
    expect((await post(path, { token: reviewer.token, body: { status: 'held', minutes: 'Heard both sides.' } })).status).toBe(422);
    expect((await post(path, { token: reviewer.token, body: { status: 'adjourned' } })).status).toBe(400);
    expect((await post(path, { token: w.admin.token, body: { status: 'adjourned', reason: 'Witness unwell' } })).status).toBe(403);
    expect((await post(`/admin/cases/${kase._id}/hearings/${ZERO}/record`, { token: reviewer.token, body: { status: 'adjourned', reason: 'x' } })).status).toBe(404);
    expectStatus(await post(path, { token: reviewer.token, body: { status: 'adjourned', reason: 'Witness unwell' } }), 200);
    expect((await post(path, { token: reviewer.token, body: { status: 'cancelled', reason: 'x' } })).status).toBe(409);
    await db.col('case_hearings').updateOne({ _id: hearing._id }, { $set: { status: 'scheduled', scheduledAt: h.daysFromNow(-0.01) } });
    expect(expectStatus(await post(path, { token: reviewer.token, body: { status: 'held', minutes: 'Heard both sides.', outcomeSummary: 'Decision to follow', attendeeIds: [fan.user._id] } }), 200).body.status).toBe('held');
    await db.col('cases').updateOne({ _id: kase._id }, { $set: { status: 'closed' } });
    expect((await post(`/admin/cases/${kase._id}/hearings`, { token: reviewer.token, body: { scheduledAt: h.daysFromNow(5).toISOString(), mode: 'in_person', location: 'League office' } })).status).toBe(409);
  });
});

describe('disciplinary actions', () => {
  let susp; let fine; let pts;
  const player = () => w.players.A[0].registration._id;
  test('admins propose sanctions with the right fields for each kind', async () => {
    const base = { subjectType: 'player', subjectId: player(), seasonId: w.season._id, reason: 'Abusive language towards spectators', caseId: kase._id };
    expect((await post('/admin/disciplinary-actions', { token: reviewer.token, body: { ...base, action: 'fine' } })).status).toBe(400);
    expect((await post('/admin/disciplinary-actions', { token: reviewer.token, body: { ...base, action: 'warning', finePaise: 100 } })).status).toBe(400);
    expect((await post('/admin/disciplinary-actions', { token: reviewer.token, body: { ...base, action: 'points_deduction', points: 2 } })).status).toBe(400);
    expect((await post('/admin/disciplinary-actions', { token: reviewer.token, body: { ...base, action: 'suspension', from: h.isoDate(-1) } })).status).toBe(400);
    expect((await post('/admin/disciplinary-actions', { token: reviewer.token, body: { ...base, subjectId: ZERO, action: 'warning' } })).status).toBe(400);
    expect((await post('/admin/disciplinary-actions', { token: reviewer.token, body: { ...base, caseId: ZERO, action: 'warning' } })).status).toBe(400);
    expect((await post('/admin/disciplinary-actions', { token: fan.token, body: { ...base, action: 'warning' } })).status).toBe(403);
    susp = expectStatus(await post('/admin/disciplinary-actions', { token: reviewer.token, body: { ...base, action: 'suspension', from: h.isoDate(-1), matches: 2, publicSummary: 'Two-match suspension for abusive language' } }), 201).body;
    expect(susp).toMatchObject({ status: 'pending_approval' });
    expect(susp.ref).toMatch(/^DA/);
    fine = expectStatus(await post('/admin/disciplinary-actions', { token: reviewer.token, body: { subjectType: 'official', subjectId: ump.user._id, seasonId: w.season._id, action: 'fine', finePaise: 200000, reason: 'Late for two assignments', confidential: true } }), 201).body;
    pts = expectStatus(await post('/admin/disciplinary-actions', { token: reviewer.token, body: { subjectType: 'franchise', subjectId: w.teamB._id, seasonId: w.season._id, action: 'points_deduction', points: 2, reason: 'Fielded an ineligible player in match 3' } }), 201).body;
  });

  test('a different admin approves; the subject is told', async () => {
    expect((await post(`/admin/disciplinary-actions/${susp._id}/decision`, { token: reviewer.token, body: { decision: 'approve' } })).status).toBe(403);
    expect((await post(`/admin/disciplinary-actions/${ZERO}/decision`, { token: w.admin.token, body: { decision: 'approve' } })).status).toBe(404);
    const a = expectStatus(await post(`/admin/disciplinary-actions/${susp._id}/decision`, { token: w.admin.token, body: { decision: 'approve' } }), 200).body;
    expect(a).toMatchObject({ status: 'active', matchesRemaining: 2 });
    expect((await post(`/admin/disciplinary-actions/${susp._id}/decision`, { token: w.admin.token, body: { decision: 'approve' } })).status).toBe(409);
    expect(await db.col('messages').findOne({ userId: w.players.A[0].user._id, subject: `Disciplinary notice ${susp.ref}` })).toBeTruthy();
    expectStatus(await post(`/admin/disciplinary-actions/${fine._id}/decision`, { token: w.admin.token, body: { decision: 'approve' } }), 200);
    expect(await db.col('messages').findOne({ userId: ump.user._id, subject: `Disciplinary notice ${fine.ref}` })).toBeTruthy();
    expectStatus(await post(`/admin/disciplinary-actions/${pts._id}/decision`, { token: w.root.token, body: { decision: 'approve' } }), 200);
    expect(await db.col('messages').findOne({ userId: w.ownerB.user._id, subject: `Disciplinary notice ${pts.ref}` })).toBeTruthy();
    const rej = expectStatus(await post('/admin/disciplinary-actions', { token: reviewer.token, body: { subjectType: 'player', subjectId: player(), seasonId: w.season._id, action: 'reprimand', reason: 'Dissent shown at the umpire' } }), 201).body;
    expect(expectStatus(await post(`/admin/disciplinary-actions/${rej._id}/decision`, { token: w.admin.token, body: { decision: 'reject', reason: 'Not enough evidence' } }), 200).body.status).toBe('rejected');
  });

  test('eligibility checks honour dates and remaining matches', async () => {
    const pid = player();
    expect(expectStatus(await get(`/admin/eligibility/player/${pid}`, { token: w.admin.token }), 200).body).toMatchObject({ eligible: false, sanctions: [expect.objectContaining({ action: 'suspension', matchesRemaining: 2 })] });
    expect(expectStatus(await get(`/admin/eligibility/player/${pid}`, { token: w.ownerA.token, query: { at: h.daysFromNow(-5).toISOString() } }), 200).body.eligible).toBe(true);
    expect((await get(`/admin/eligibility/player/${pid}`, { token: w.admin.token, query: { fixtureId: ZERO } })).status).toBe(404);
    expect(expectStatus(await get(`/admin/eligibility/official/${ump.user._id}`, { token: w.admin.token }), 200).body.eligible).toBe(true);
    expect((await get(`/admin/eligibility/player/${pid}`, { token: fan.token })).status).toBe(403);
    await db.col('disciplinary_actions').updateOne({ _id: susp._id }, { $set: { matchesRemaining: 0 } });
    expect(await activeBars('player', pid, new Date())).toHaveLength(0);
    await db.col('disciplinary_actions').updateOne({ _id: susp._id }, { $set: { matchesRemaining: 2 } });
    await db.col('disciplinary_actions').insertMany([
      { _id: '55555555-5555-4555-8555-555555555555', subjectType: 'player', subjectId: 'p-x', status: 'active', action: 'ban', from: h.daysFromNow(-10), until: h.daysFromNow(10) },
      { _id: '66666666-6666-4666-8666-666666666666', subjectType: 'player', subjectId: 'p-x', status: 'active', action: 'ban', from: h.daysFromNow(-10), until: h.daysFromNow(-1) },
      { _id: '77777777-7777-4777-8777-777777777777', subjectType: 'player', subjectId: 'p-y', status: 'active', action: 'ban' },
    ]);
    expect((await activeBars('player', 'p-x', new Date())).map((d) => d._id)).toEqual(['55555555-5555-4555-8555-555555555555']);
    expect(await activeBars('player', 'p-x', h.daysFromNow(11))).toHaveLength(0);
    expect(await activeBars('player', 'p-y', new Date())).toHaveLength(1);
    const fx = '88888888-8888-4888-8888-888888888888';
    await db.col('fixtures').insertOne({ _id: fx, seasonId: w.season._id, startTime: h.daysFromNow(3), status: 'scheduled' });
    expect(expectStatus(await get(`/admin/eligibility/player/${pid}`, { token: w.admin.token, query: { fixtureId: fx } }), 200).body.eligible).toBe(false);
  });

  test('the register filters, the public sees non-confidential sanctions, and revocation works once', async () => {
    expect(expectStatus(await get('/admin/disciplinary-actions', { token: w.admin.token, query: { status: 'active' } }), 200).body.total).toBe(6);
    expect(expectStatus(await get('/admin/disciplinary-actions', { token: w.admin.token, query: { status: 'expired' } }), 200).body.total).toBe(1);
    expect(expectStatus(await get('/admin/disciplinary-actions', { token: w.admin.token, query: { subjectType: 'franchise', seasonId: w.season._id } }), 200).body.total).toBe(1);
    expect(expectStatus(await get('/admin/disciplinary-actions', { token: w.admin.token, query: { subjectId: player() } }), 200).body.total).toBe(2);
    await db.col('disciplinary_actions').deleteMany({ subjectId: { $in: ['p-x', 'p-y'] } });
    const pub = expectStatus(await get('/decisions/sanctions', { query: { seasonId: w.season._id } }), 200).body;
    expect(pub.items.map((x) => x.subject).sort()).toEqual(['Player A1 Test', 'Warangal Warriors']);
    expect(pub.items.find((x) => x.action === 'points_deduction')).toMatchObject({ points: 2 });
    expect(JSON.stringify(pub)).not.toContain('Late for two assignments');
    expect((await post(`/admin/disciplinary-actions/${susp._id}/revoke`, { token: w.admin.token, body: {} })).status).toBe(400);
    expectStatus(await post(`/admin/disciplinary-actions/${susp._id}/revoke`, { token: w.admin.token, body: { reason: 'Appeal upheld', appealCaseId: kase._id } }), 200);
    expect((await post(`/admin/disciplinary-actions/${susp._id}/revoke`, { token: w.admin.token, body: { reason: 'Again please' } })).status).toBe(409);
    expect((await post(`/admin/disciplinary-actions/${ZERO}/revoke`, { token: w.admin.token, body: { reason: 'Nothing here' } })).status).toBe(404);
    expect(expectStatus(await get(`/admin/eligibility/player/${player()}`, { token: w.admin.token }), 200).body.eligible).toBe(true);
    expect(expectStatus(await get('/decisions/sanctions'), 200).body.items.find((x) => x.action === 'suspension').status).toBe('revoked');
  });
});
