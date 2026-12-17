'use strict';
const http = require('http');
const h = require('./helpers');
const { buildWorld } = require('./world');

const { get, post, put, patch, del, expectStatus } = h;
let w;
let venue; let venue2; let umpire; let umpire2; let umpire3; let umpire4; let scorer; let fan; let fan2; let admin2;
let f1; let f2; let f3; let f4;
const A = (i) => w.players.A[i].registration._id;
const B = (i) => w.players.B[i].registration._id;

function at(days, hour) { const d = h.daysFromNow(days); d.setUTCHours(hour, 0, 0, 0); return d.toISOString(); }
const ball = (innings, batterId, nonStrikerId, bowlerId, runsOffBat = 0, more = {}) => ({ innings, batterId, nonStrikerId, bowlerId, runsOffBat, ...more });
const score = (fixtureId, body, token = scorer.token) => post(`/fixtures/${fixtureId}/balls`, { token, body });

async function teamSheets(fixtureId) {
  expectStatus(await post(`/fixtures/${fixtureId}/team-sheets`, { token: w.ownerA.token, body: { franchiseId: w.teamA._id, playingXI: [A(0), A(1), A(2)], substitutes: [A(3)], captainId: A(0), wicketKeeperId: A(1) } }), 200);
  expectStatus(await post(`/fixtures/${fixtureId}/team-sheets`, { token: w.ownerB.token, body: { franchiseId: w.teamB._id, playingXI: [B(0), B(1), B(2)], substitutes: [B(3)], captainId: B(0), wicketKeeperId: B(1) } }), 200);
}

beforeAll(async () => {
  await h.start();
  w = await buildWorld({ playersPerTeam: 4, rules: { playersPerSide: 3, oversPerInnings: 2, maxOversPerBowler: 1 } });
  venue = expectStatus(await post('/admin/venues', { token: w.admin.token, body: { name: 'Gymkhana Ground', city: 'Hyderabad', districtId: w.d1._id, capacity: 5000 } }), 201).body;
  venue2 = expectStatus(await post('/admin/venues', { token: w.admin.token, body: { name: 'Hanamkonda Stadium', city: 'Warangal', districtId: w.d2._id } }), 201).body;
  umpire = await h.createStaff(w.admin.token, ['umpire'], { name: 'Umpire One' });
  umpire2 = await h.createStaff(w.admin.token, ['umpire'], { name: 'Umpire Two' });
  umpire3 = await h.createStaff(w.admin.token, ['umpire'], { name: 'Umpire Three' });
  umpire4 = await h.createStaff(w.admin.token, ['umpire'], { name: 'Umpire Four' });
  scorer = await h.createStaff(w.admin.token, ['scorer'], { name: 'Scorer One' });
  admin2 = await h.createStaff(w.root.token, ['admin'], { name: 'Case Reviewer' });
  fan = await h.otpUser('fan', 'Fan One');
  fan2 = await h.otpUser('fan', 'Fan Two');
});
afterAll(() => h.stop('matches'));

describe('fixtures and scheduling', () => {
  test('creates fixtures and blocks venue and same-day team clashes unless overridden', async () => {
    f1 = expectStatus(await post('/admin/fixtures', { token: w.admin.token, body: { seasonId: w.season._id, teamAId: w.teamA._id, teamBId: w.teamB._id, venueId: venue._id, startTime: at(5, 10) } }), 201).body;
    expect(f1).toMatchObject({ matchNo: 1, stage: 'league', status: 'scheduled' });
    const clash = await post('/admin/fixtures', { token: w.admin.token, body: { seasonId: w.season._id, teamAId: w.teamA._id, teamBId: w.teamB._id, venueId: venue._id, startTime: at(5, 12) } });
    expect(clash.status).toBe(409);
    expect(clash.body.error.details.map((c) => c.type).sort()).toEqual(['team_rest', 'venue_busy']);
    expect((await post('/admin/fixtures', { token: w.admin.token, body: { seasonId: w.season._id, teamAId: w.teamA._id, teamBId: w.teamA._id, venueId: venue._id, startTime: at(5, 12) } })).status).toBe(400);
    expect((await post('/admin/fixtures', { token: w.admin.token, body: { seasonId: w.season._id, teamAId: w.teamA._id, teamBId: w.teamB._id, venueId: 'nope', startTime: at(9, 12) } })).status).toBe(400);
    f2 = expectStatus(await post('/admin/fixtures', { token: w.admin.token, body: { seasonId: w.season._id, teamAId: w.teamA._id, teamBId: w.teamB._id, venueId: venue._id, startTime: at(5, 12), overrideConflicts: true, overrideReason: 'Double header approved by league' } }), 201).body;
    expect(f2.conflicts).toHaveLength(2);
    f3 = expectStatus(await post('/admin/fixtures', { token: w.admin.token, body: { seasonId: w.season._id, teamAId: w.teamA._id, teamBId: w.teamB._id, venueId: venue2._id, startTime: at(20, 10), status: 'draft', stage: 'final' } }), 201).body;
    f4 = expectStatus(await post('/admin/fixtures', { token: w.admin.token, body: { seasonId: w.season._id, teamAId: w.teamB._id, teamBId: w.teamA._id, venueId: venue2._id, startTime: at(7, 10) } }), 201).body;
  });

  test('reschedules, postpones, abandons and finalises an abandoned fixture', async () => {
    expect((await get(`/fixtures/${f3._id}`)).status).toBe(404);
    expect((await patch(`/admin/fixtures/${f3._id}`, { token: w.admin.token, body: { status: 'abandoned', reason: 'x' } })).status).toBe(409);
    expect((await patch(`/admin/fixtures/${f3._id}`, { token: w.admin.token, body: { status: 'scheduled' } })).status).toBe(400);
    expectStatus(await patch(`/admin/fixtures/${f3._id}`, { token: w.admin.token, body: { status: 'scheduled', reason: 'Published' } }), 200);
    expectStatus(await patch(`/admin/fixtures/${f3._id}`, { token: w.admin.token, body: { status: 'postponed', reason: 'Rain forecast' } }), 200);
    expect((await patch(`/admin/fixtures/${f3._id}`, { token: w.admin.token, body: { startTime: at(5, 11), venueId: venue._id, reason: 'Move' } })).status).toBe(409);
    const moved = expectStatus(await patch(`/admin/fixtures/${f3._id}`, { token: w.admin.token, body: { startTime: at(21, 10), status: 'scheduled', reason: 'New date' } }), 200).body;
    expect(moved.statusHistory.length).toBe(3);
    expectStatus(await patch(`/admin/fixtures/${f2._id}`, { token: w.admin.token, body: { status: 'cancelled', reason: 'Double header dropped' } }), 200);
    const ab = expectStatus(await patch(`/admin/fixtures/${f3._id}`, { token: w.admin.token, body: { status: 'abandoned', reason: 'Ground waterlogged' } }), 200).body;
    expect(ab.result).toEqual({ type: 'abandoned', summary: 'abandoned: Ground waterlogged' });
    expect((await post(`/admin/fixtures/${f3._id}/finalise`, { token: w.admin.token, body: { decision: 'send_back' } })).status).toBe(409);
    expect(expectStatus(await post(`/admin/fixtures/${f3._id}/finalise`, { token: w.admin.token, body: { decision: 'approve' } }), 200).body).toMatchObject({ status: 'finalised', locked: true });
    expect((await patch(`/admin/fixtures/${f3._id}`, { token: w.admin.token, body: { status: 'scheduled', reason: 'Undo' } })).status).toBe(409);
    expect((await post(`/admin/fixtures/${f1._id}/finalise`, { token: w.admin.token, body: { decision: 'approve' } })).status).toBe(409);
    expectStatus(await patch(`/admin/fixtures/${f1._id}`, { token: w.admin.token, body: { broadcast: { status: 'planned', streamUrl: 'https://stream.example.com/m1' }, reason: 'Stream booked' } }), 200);
  });

  test('public schedule, CSV export and fixture details', async () => {
    const list = expectStatus(await get('/fixtures', { query: { seasonId: w.season._id } }), 200).body;
    expect(list.items.map((x) => x._id)).toEqual(expect.arrayContaining([f1._id, f4._id]));
    expect(expectStatus(await get('/fixtures', { query: { franchiseId: w.teamA._id, status: 'cancelled', from: at(0, 0), to: at(30, 0) } }), 200).body.items.map((x) => x._id)).toEqual([f2._id]);
    const csv = expectStatus(await get('/fixtures/export', { query: { seasonId: w.season._id } }), 200);
    expect(csv.headers['content-type']).toMatch(/text\/csv/);
    expect(csv.text).toMatch(/Hyderabad Hawks,Warangal Warriors,Gymkhana Ground/);
    expect(expectStatus(await get(`/fixtures/${f1._id}`), 200).body).toMatchObject({ venue: { name: 'Gymkhana Ground' }, broadcast: { status: 'planned' } });
    expect((await get('/fixtures/unknown')).status).toBe(404);
  });
});

describe('match officials', () => {
  test('assignment checks role, conflicts of interest, availability and time clashes', async () => {
    expectStatus(await post('/officials/me/conflicts', { token: umpire2.token, body: { franchiseId: w.teamA._id, relationship: 'Brother plays for the team' } }), 201);
    expect((await post('/officials/me/conflicts', { token: umpire2.token, body: { franchiseId: 'nope', relationship: 'x' } })).status).toBe(400);
    expect(expectStatus(await get('/officials/me/conflicts', { token: umpire2.token }), 200).body.items).toHaveLength(1);
    const day = at(5, 10).slice(0, 10);
    expect(expectStatus(await get('/officials/me/availability', { token: umpire3.token }), 200).body.unavailableDates).toEqual([]);
    expectStatus(await put('/officials/me/availability', { token: umpire3.token, body: { unavailableDates: [day], notes: 'Family function' } }), 200);
    expect(expectStatus(await get('/officials/me/availability', { token: umpire3.token }), 200).body.unavailableDates).toEqual([day]);
    expect((await get('/officials/me/availability', { token: fan.token })).status).toBe(403);

    const assign = (fixtureId, userId, role) => post(`/admin/fixtures/${fixtureId}/officials`, { token: w.admin.token, body: { userId, role } });
    expect((await assign(f1._id, umpire2.user._id, 'on_field_umpire')).status).toBe(409);
    expect((await assign(f1._id, umpire3.user._id, 'referee')).status).toBe(409);
    expect((await assign(f1._id, w.ownerA.user._id, 'on_field_umpire')).status).toBe(400);
    expect((await assign(f1._id, umpire.user._id, 'scorer')).status).toBe(400);
    expectStatus(await assign(f1._id, umpire.user._id, 'on_field_umpire'), 200);
    expectStatus(await assign(f1._id, scorer.user._id, 'scorer'), 200);
    expectStatus(await assign(f1._id, umpire4.user._id, 'third_umpire'), 200);
    expect((await assign(f2._id, umpire.user._id, 'on_field_umpire')).status).toBe(409);
    expect((await assign(f3._id, umpire.user._id, 'on_field_umpire')).status).toBe(409);
    expect((await del(`/admin/fixtures/${f1._id}/officials/${umpire4.user._id}`, { token: w.admin.token })).status).toBe(400);
    expect(expectStatus(await del(`/admin/fixtures/${f1._id}/officials/${umpire4.user._id}`, { token: w.admin.token, query: { reason: 'Swapped' } }), 200).body.officials).toHaveLength(2);
    expect((await del(`/admin/fixtures/${f1._id}/officials/${umpire4.user._id}`, { token: w.admin.token, query: { reason: 'Again' } })).status).toBe(404);
    expectStatus(await assign(f4._id, umpire.user._id, 'on_field_umpire'), 200);
    expectStatus(await assign(f4._id, scorer.user._id, 'scorer'), 200);
  });

  test('officials see, acknowledge and check in for their assignments', async () => {
    const mine = expectStatus(await get('/officials/assignments/me', { token: umpire.token, query: { upcoming: true } }), 200).body.items;
    expect(mine.map((x) => x._id)).toEqual([f1._id, f4._id]);
    expect(mine[0].assignment).toMatchObject({ role: 'on_field_umpire', acknowledged: false });
    expectStatus(await post(`/officials/assignments/${f1._id}/acknowledge`, { token: umpire.token }), 200);
    expect(expectStatus(await get('/officials/assignments/me', { token: umpire.token }), 200).body.items[0].assignment.acknowledged).toBe(true);
    expect((await post(`/officials/assignments/${f3._id}/acknowledge`, { token: umpire.token })).status).toBe(404);
    expect((await get('/officials/assignments/me', { token: fan.token })).status).toBe(403);
    expectStatus(await post(`/officials/assignments/${f1._id}/checklist`, { token: umpire.token, body: { groundFit: true, equipmentOk: true, teamSheetsChecked: false, weather: 'Clear' } }), 201);
    expect((await post(`/officials/assignments/${f1._id}/checklist`, { token: umpire2.token, body: { groundFit: true, equipmentOk: true, teamSheetsChecked: true } })).status).toBe(403);
    const officials = expectStatus(await get('/admin/officials', { token: w.admin.token }), 200).body.items;
    expect(officials.find((o) => o._id === umpire.user._id)).toMatchObject({ assignments: 2, roles: ['umpire'] });
    expect(officials.find((o) => o._id === umpire3.user._id).unavailableDates).toHaveLength(1);
  });
});

describe('team sheets, toss and ball-by-ball scoring', () => {
  test('team sheets are validated against the rules and the squad', async () => {
    const sheet = (token, body) => post(`/fixtures/${f1._id}/team-sheets`, { token, body: { franchiseId: w.teamA._id, playingXI: [A(0), A(1), A(2)], substitutes: [A(3)], captainId: A(0), wicketKeeperId: A(1), ...body } });
    expect((await sheet(w.ownerA.token, { playingXI: [A(0), A(1)] })).status).toBe(400);
    expect((await sheet(w.ownerB.token, {})).status).toBe(403);
    expect((await sheet(w.ownerA.token, { captainId: A(3) })).status).toBe(400);
    expect((await sheet(w.ownerA.token, { substitutes: [A(2)] })).status).toBe(400);
    expect((await sheet(w.ownerA.token, { playingXI: [A(0), A(1), B(0)] })).status).toBe(422);
    expect((await sheet(w.admin.token, { franchiseId: 'other-team' })).status).toBe(400);
    expectStatus(await sheet(w.ownerA.token, {}), 200);
    expect((await post(`/fixtures/${f1._id}/toss`, { token: umpire.token, body: { winnerId: w.teamA._id, decision: 'bat' } })).status).toBe(422);
    await teamSheets(f1._id);
    const sheets = expectStatus(await get(`/fixtures/${f1._id}/team-sheets`), 200).body.items;
    expect(sheets).toHaveLength(2);
    expect(sheets[0].playingXI[0].name).toBe('Player A1 Test');
    expect((await post(`/fixtures/${f1._id}/team-sheets/${w.teamA._id}/verify`, { token: scorer.token })).status).toBe(403);
    expect(expectStatus(await post(`/fixtures/${f1._id}/team-sheets/${w.teamA._id}/verify`, { token: umpire.token }), 200).body.status).toBe('verified');
    expect((await post(`/fixtures/${f1._id}/team-sheets/${w.d1._id}/verify`, { token: umpire.token })).status).toBe(404);
  });

  test('toss starts the match', async () => {
    expect((await post(`/fixtures/${f1._id}/toss`, { token: scorer.token, body: { winnerId: w.teamA._id, decision: 'bat' } })).status).toBe(403);
    expect((await post(`/fixtures/${f1._id}/toss`, { token: umpire.token, body: { winnerId: w.d1._id, decision: 'bat' } })).status).toBe(400);
    const live = expectStatus(await post(`/fixtures/${f1._id}/toss`, { token: umpire.token, body: { winnerId: w.teamB._id, decision: 'bowl' } }), 200).body;
    expect(live).toMatchObject({ status: 'live', currentInnings: 1 });
    expect(live.innings[0].battingTeamId).toBe(w.teamA._id);
    expect((await post(`/fixtures/${f1._id}/toss`, { token: umpire.token, body: { winnerId: w.teamA._id, decision: 'bat' } })).status).toBe(409);
    expect((await post(`/fixtures/${f1._id}/team-sheets`, { token: w.ownerA.token, body: { franchiseId: w.teamA._id, playingXI: [A(0), A(1), A(2)], captainId: A(0), wicketKeeperId: A(1) } })).status).toBe(409);
  });

  test('first innings: extras, wickets, over rules, stale views and undo', async () => {
    expect((await score(f1._id, ball(1, A(0), A(1), B(0), 1), umpire.token)).status).toBe(403);
    expect((await score(f1._id, ball(2, B(0), B(1), A(0), 1))).status).toBe(409);
    expect((await score(f1._id, ball(1, B(0), A(1), B(0), 1))).status).toBe(400);
    expect((await score(f1._id, ball(1, A(0), A(1), A(2), 1))).status).toBe(400);
    expect((await score(f1._id, ball(1, A(0), A(1), B(0), 0, { wicket: { kind: 'caught', playerOutId: A(1) } }))).status).toBe(400);
    expect((await score(f1._id, ball(1, A(0), A(1), B(0), 0, { wicket: { kind: 'caught', playerOutId: B(0), fielderId: B(2) } }))).status).toBe(400);
    expect((await score(f1._id, ball(1, A(0), A(1), B(0), 0, { wicket: { kind: 'caught', playerOutId: A(0), fielderId: A(2) } }))).status).toBe(400);
    expect((await score(f1._id, ball(1, A(0), A(1), B(0), 1, { extras: { type: 'wide' } }))).status).toBe(422);

    const first = expectStatus(await score(f1._id, ball(1, A(0), A(1), B(0), 4, { expectedSeq: 1, commentary: 'Driven through cover for four' })), 201).body;
    expect(first).toMatchObject({ ball: { seq: 1, over: '0.1' }, innings: { runs: 4, wickets: 0 }, fixtureStatus: 'live' });
    const stale = await score(f1._id, ball(1, A(0), A(1), B(0), 0, { expectedSeq: 5 }));
    expect(stale.status).toBe(409);
    expect(stale.body.error.details).toEqual({ nextSeq: 2 });
    expectStatus(await score(f1._id, ball(1, A(0), A(1), B(0), 0, { extras: { type: 'wide', runs: 0 } })), 201);
    expectStatus(await score(f1._id, ball(1, A(0), A(1), B(0), 1)), 201);
    expectStatus(await score(f1._id, ball(1, A(1), A(0), B(0), 0, { wicket: { kind: 'caught', playerOutId: A(1), fielderId: B(3) } })), 201);
    expect((await score(f1._id, ball(1, A(1), A(0), B(0), 0))).status).toBe(422);
    expectStatus(await score(f1._id, ball(1, A(2), A(0), B(0), 2, { extras: { type: 'no_ball' } })), 201);
    expect((await score(f1._id, ball(1, A(2), A(0), B(1), 0))).status).toBe(422);
    expectStatus(await score(f1._id, ball(1, A(2), A(0), B(0), 1)), 201);
    expectStatus(await score(f1._id, ball(1, A(0), A(2), B(0), 2)), 201);
    expect(expectStatus(await score(f1._id, ball(1, A(0), A(2), B(0), 0)), 201).body.innings).toMatchObject({ runs: 12, wickets: 1, overs: '1.0' });
    expect((await score(f1._id, ball(1, A(0), A(2), B(0), 0))).status).toBe(422);
    for (const [bat, non, r] of [[A(2), A(0), 4], [A(0), A(2), 1], [A(2), A(0), 1], [A(0), A(2), 0], [A(0), A(2), 0]]) {
      // eslint-disable-next-line no-await-in-loop
      expectStatus(await score(f1._id, ball(1, bat, non, B(1), r)), 201);
    }
    const end = expectStatus(await score(f1._id, ball(1, A(0), A(2), B(1), 0)), 201).body;
    expect(end).toMatchObject({ innings: { runs: 18, wickets: 1, complete: true }, fixtureStatus: 'innings_break' });
    expect(expectStatus(await post(`/fixtures/${f1._id}/balls/undo`, { token: scorer.token, body: { reason: 'Wrong batter recorded' } }), 200).body.voided).toBe(end.ball.seq);
    expect(expectStatus(await get(`/fixtures/${f1._id}`), 200).body).toMatchObject({ status: 'live', currentInnings: 1 });
    expect(expectStatus(await score(f1._id, ball(1, A(2), A(0), B(1), 0)), 201).body.fixtureStatus).toBe('innings_break');
  });

  test('second innings chase completes the match with a provisional result', async () => {
    const overOne = [[B(0), B(1), 6], [B(0), B(1), 6], [B(0), B(1), 4], [B(0), B(1), 0, { wicket: { kind: 'bowled' } }], [B(2), B(1), 1], [B(1), B(2), 1]];
    for (const [bat, non, r, more] of overOne) {
      // eslint-disable-next-line no-await-in-loop
      expectStatus(await score(f1._id, ball(2, bat, non, A(0), r, more)), 201);
    }
    const chase = expectStatus(await score(f1._id, ball(2, B(1), B(2), A(1), 1)), 201).body;
    expect(chase).toMatchObject({ innings: { runs: 19, target: 19, complete: true }, fixtureStatus: 'completed' });
    expect((await score(f1._id, ball(2, B(1), B(2), A(1), 1))).status).toBe(409);
    const f = expectStatus(await get(`/fixtures/${f1._id}`), 200).body;
    expect(f.provisionalResult).toMatchObject({ type: 'win', winnerId: w.teamB._id, margin: { wickets: 1 } });
  });

  test('scorecard, CSV, ball log and live stream', async () => {
    const sc = expectStatus(await get(`/fixtures/${f1._id}/scorecard`), 200).body;
    expect(sc.innings.map((i) => [i.runs, i.wickets, i.overs])).toEqual([[18, 1, '2.0'], [19, 1, '1.1']]);
    expect(sc.innings[0].extras).toMatchObject({ wides: 1, noBalls: 1 });
    expect(sc.innings[0].fallOfWickets[0]).toMatchObject({ wicket: 1, runs: 6 });
    const csv = expectStatus(await get(`/fixtures/${f1._id}/scorecard/export`), 200).text;
    expect(csv.split('\n')[0]).toBe('innings,team,type,player,runs,balls,fours,sixes,wickets,overs,dismissal');
    expect(csv).toMatch(/,caught/);
    const all = expectStatus(await get(`/fixtures/${f1._id}/balls`, { query: { includeVoided: true } }), 200).body.items;
    const active = expectStatus(await get(`/fixtures/${f1._id}/balls`, { query: { innings: 1 } }), 200).body.items;
    expect(all.length).toBe(22);
    expect(active.length).toBe(14);
    expect(active[0].commentary).toMatch(/cover/);

    const server = h.getApp().listen(0);
    try {
      const first = await new Promise((resolve, reject) => {
        const req = http.get(`http://127.0.0.1:${server.address().port}${h.api(`/fixtures/${f1._id}/live`)}`, (res) => {
          expect(res.headers['content-type']).toMatch(/text\/event-stream/);
          let buf = '';
          res.on('data', (c) => { buf += c; if (buf.includes('\n\n')) { req.destroy(); resolve(buf); } });
        });
        req.on('error', (e) => { if (e.code !== 'ECONNRESET') reject(e); });
      });
      expect(first).toMatch(/^event: scoreboard\ndata: /);
      expect(JSON.parse(first.split('data: ')[1]).status).toBe('completed');
    } finally {
      await new Promise((r) => server.close(r));
    }
  });
});

describe('results, approval, table and corrections', () => {
  test('result is submitted, sent back, resubmitted and finalised', async () => {
    expect((await post(`/fixtures/${f1._id}/corrections`, { token: scorer.token, body: { seq: 1, reason: 'Too early', changes: { runsOffBat: 6 } } })).status).toBe(409);
    expect((await post(`/fixtures/${f1._id}/result`, { token: fan.token, body: {} })).status).toBe(403);
    expect((await post(`/fixtures/${f1._id}/result`, { token: scorer.token, body: { superOverWinnerId: w.teamA._id } })).status).toBe(400);
    expect((await post(`/fixtures/${f1._id}/result`, { token: scorer.token, body: { superOverWinnerId: 'nope' } })).status).toBe(400);
    const sub = expectStatus(await post(`/fixtures/${f1._id}/result`, { token: scorer.token, body: { playerOfMatchId: B(0), notes: 'Clean match' } }), 200).body;
    expect(sub).toMatchObject({ status: 'result_pending_approval', result: { winnerId: w.teamB._id, playerOfMatchId: B(0) } });
    expect(expectStatus(await get(`/seasons/${w.season._id}/points-table`), 200).body.rows.every((r) => r.played === 0)).toBe(true);
    expect(expectStatus(await post(`/admin/fixtures/${f1._id}/finalise`, { token: w.admin.token, body: { decision: 'send_back', reason: 'Check player of match' } }), 200).body.status).toBe('completed');
    expectStatus(await post(`/fixtures/${f1._id}/result`, { token: umpire.token, body: { playerOfMatchId: B(0) } }), 200);
    const fin = expectStatus(await post(`/admin/fixtures/${f1._id}/finalise`, { token: w.admin.token, body: { decision: 'approve' } }), 200).body;
    expect(fin).toMatchObject({ status: 'finalised', locked: true });
    expect(fin.finalInnings).toHaveLength(2);
    expect((await score(f1._id, ball(2, B(1), B(2), A(1), 1))).status).toBe(409);
    expect((await post(`/fixtures/${f1._id}/balls/undo`, { token: scorer.token, body: { reason: 'late' } })).status).toBe(409);
    expect((await post(`/admin/fixtures/${f1._id}/officials`, { token: w.admin.token, body: { userId: umpire4.user._id, role: 'referee' } })).status).toBe(409);
  });

  test('points table, history and leaderboards', async () => {
    const t = expectStatus(await get(`/seasons/${w.season._id}/points-table`), 200).body;
    expect(t.rows[0]).toMatchObject({ franchiseId: w.teamB._id, played: 1, won: 1, points: 2, position: 1 });
    expect(t.rows[1]).toMatchObject({ franchiseId: w.teamA._id, lost: 1, points: 0 });
    expect(t.rulesVersion).toBe(1);
    const hist = expectStatus(await get(`/seasons/${w.season._id}/points-table/history`), 200).body.items;
    expect(hist.length).toBe(2);
    const lb = expectStatus(await get(`/seasons/${w.season._id}/leaderboards`, { query: { limit: 3 } }), 200).body;
    expect(lb.mostRuns[0]).toMatchObject({ playerId: B(0), runs: 16, name: 'Player B1 Test' });
    expect(lb.mostSixes[0]).toMatchObject({ playerId: B(0), sixes: 2 });
    expect(lb.mostWickets.map((x) => x.playerId)).toEqual(expect.arrayContaining([A(0), B(0)]));
  });

  test('a locked scorecard is corrected only through an approved request', async () => {
    expect((await post(`/fixtures/${f1._id}/corrections`, { token: umpire.token, body: { seq: 1, reason: 'x', changes: { runsOffBat: 6 } } })).status).toBe(403);
    expect((await post(`/fixtures/${f1._id}/corrections`, { token: scorer.token, body: { seq: 999, reason: 'x', changes: { runsOffBat: 6 } } })).status).toBe(404);
    const c1 = expectStatus(await post(`/fixtures/${f1._id}/corrections`, { token: scorer.token, body: { seq: 1, reason: 'Video shows it cleared the rope', changes: { runsOffBat: 6 } } }), 201).body;
    expect(c1).toMatchObject({ status: 'pending', previous: { runsOffBat: 4 } });
    const c2 = expectStatus(await post(`/fixtures/${f1._id}/corrections`, { token: scorer.token, body: { seq: 2, reason: 'Batter hit the wide', changes: { runsOffBat: 3 } } }), 201).body;
    const c3 = expectStatus(await post(`/fixtures/${f1._id}/corrections`, { token: w.admin.token, body: { seq: 3, reason: 'Admin noticed', changes: { runsOffBat: 2 } } }), 201).body;
    expect(expectStatus(await get('/admin/score-corrections', { token: w.admin.token, query: { status: 'pending', fixtureId: f1._id } }), 200).body.items).toHaveLength(3);
    expect((await post(`/admin/score-corrections/${c1._id}/decision`, { token: scorer.token, body: { decision: 'approve', reason: 'x' } })).status).toBe(403);
    expect((await post(`/admin/score-corrections/${c3._id}/decision`, { token: w.admin.token, body: { decision: 'approve', reason: 'mine' } })).status).toBe(403);
    expect((await post(`/admin/score-corrections/${c2._id}/decision`, { token: w.admin.token, body: { decision: 'approve', reason: 'ok' } })).status).toBe(422);
    expect(expectStatus(await post(`/admin/score-corrections/${c2._id}/decision`, { token: w.admin.token, body: { decision: 'reject', reason: 'Not a legal change' } }), 200).body.status).toBe('rejected');
    expectStatus(await post(`/admin/score-corrections/${c3._id}/decision`, { token: w.root.token, body: { decision: 'reject', reason: 'No evidence' } }), 200);
    const ok = expectStatus(await post(`/admin/score-corrections/${c1._id}/decision`, { token: w.admin.token, body: { decision: 'approve', reason: 'Replay confirms six' } }), 200).body;
    expect(ok.status).toBe('approved');
    expect(ok.resultChange.after).toMatchObject({ winnerId: w.teamA._id, margin: { runs: 1 } });
    expect((await post(`/admin/score-corrections/${c1._id}/decision`, { token: w.admin.token, body: { decision: 'approve', reason: 'again' } })).status).toBe(409);
    expect((await post('/admin/score-corrections/missing/decision', { token: w.admin.token, body: { decision: 'approve', reason: 'x' } })).status).toBe(404);
    const t = expectStatus(await get(`/seasons/${w.season._id}/points-table`), 200).body;
    expect(t.rows[0]).toMatchObject({ franchiseId: w.teamA._id, won: 1, points: 2 });
    expect(expectStatus(await get(`/fixtures/${f1._id}/scorecard`), 200).body.innings[0].runs).toBe(20);
  });

  test('a match stopped early is declared no result and shares the points', async () => {
    await teamSheets(f4._id);
    expectStatus(await post(`/fixtures/${f4._id}/toss`, { token: umpire.token, body: { winnerId: w.teamA._id, decision: 'bat' } }), 200);
    expectStatus(await score(f4._id, ball(1, A(0), A(1), B(0), 2)), 201);
    expect((await post(`/fixtures/${f4._id}/result`, { token: scorer.token, body: {} })).status).toBe(409);
    expect(expectStatus(await post(`/fixtures/${f4._id}/result`, { token: umpire.token, body: { type: 'no_result', notes: 'Rain' } }), 200).body.result.type).toBe('no_result');
    expect((await post(`/fixtures/${f4._id}/result`, { token: umpire.token, body: { type: 'no_result' } })).status).toBe(409);
    expectStatus(await post(`/admin/fixtures/${f4._id}/finalise`, { token: w.admin.token, body: { decision: 'approve' } }), 200);
    const rows = expectStatus(await get(`/seasons/${w.season._id}/points-table`), 200).body.rows;
    expect(rows.find((r) => r.franchiseId === w.teamA._id)).toMatchObject({ played: 2, noResult: 1, points: 3 });
    expect(rows.find((r) => r.franchiseId === w.teamB._id)).toMatchObject({ played: 2, noResult: 1, points: 1 });
  });
});

describe('incidents and evaluations', () => {
  test('officials file incidents and admins review them', async () => {
    const inc = expectStatus(await post(`/fixtures/${f1._id}/incidents`, { token: umpire.token, body: { type: 'code_of_conduct', severity: 'high', involvedFranchiseId: w.teamA._id, involvedPlayerIds: [A(0)], description: 'Dissent at umpire decision', over: '1.3' } }), 201).body;
    expect(inc).toMatchObject({ status: 'open', ref: expect.stringMatching(/^INC-/) });
    expect((await post(`/fixtures/${f1._id}/incidents`, { token: fan.token, body: { type: 'other', description: 'x' } })).status).toBe(403);
    expect(expectStatus(await get('/admin/incidents', { token: w.admin.token, query: { fixtureId: f1._id, status: 'open' } }), 200).body.items).toHaveLength(1);
  });

  test('evaluations are recorded and only shared ones reach the official', async () => {
    const ev = (userId, body) => post(`/admin/officials/${userId}/evaluations`, { token: w.admin.token, body: { fixtureId: f1._id, scores: { decisionAccuracy: 4, communication: 5 }, ...body } });
    expectStatus(await ev(umpire.user._id, { summary: 'Calm and accurate' }), 201);
    expectStatus(await ev(umpire.user._id, { summary: 'Internal note', sharedWithOfficial: false }), 201);
    expect((await ev(umpire2.user._id, {})).status).toBe(400);
    expect((await ev(umpire.user._id, { scores: {} })).status).toBe(400);
    const mine = expectStatus(await get('/officials/me/evaluations', { token: umpire.token }), 200).body.items;
    expect(mine).toHaveLength(1);
    expect(mine[0].summary).toBe('Calm and accurate');
    expect(expectStatus(await get(`/admin/officials/${umpire.user._id}/evaluations`, { token: w.admin.token }), 200).body.items).toHaveLength(2);
  });
});

describe('appeals, petitions and complaints', () => {
  let grievance; let scoreCase; let secret;

  test('anyone signed in can file a case and follow it', async () => {
    expect((await post('/cases', { token: fan.token, body: { type: 'general_grievance', title: 'x', description: 'x', requestedRemedy: 'x', evidenceAssetIds: ['not-mine'] } })).status).toBe(400);
    grievance = expectStatus(await post('/cases', { token: fan.token, body: { type: 'general_grievance', seasonId: w.season._id, title: 'Seating at Gymkhana', description: 'Stand C had no shade', requestedRemedy: 'Add covers' } }), 201).body;
    expect(grievance).toMatchObject({ status: 'submitted', caseNo: expect.stringMatching(/^CASE-/) });
    scoreCase = expectStatus(await post('/cases', { token: w.ownerB.token, body: { type: 'score_correction', fixtureId: f1._id, franchiseId: w.teamB._id, title: 'Six awarded wrongly', description: 'Ball 1 was a four', requestedRemedy: 'Restore the original result' } }), 201).body;
    expect(scoreCase.filingDeadline).toBeTruthy();
    expect((await post('/cases', { token: fan.token, body: { type: 'score_correction', fixtureId: 'missing', title: 'x', description: 'x', requestedRemedy: 'x' } })).status).toBe(400);
    secret = expectStatus(await post('/cases', { token: fan2.token, body: { type: 'umpire_complaint', title: 'Umpire remark', description: 'Private complaint', requestedRemedy: 'Review', confidential: true, againstUserId: umpire.user._id } }), 201).body;
    expect(expectStatus(await get('/cases/me', { token: fan.token }), 200).body.items.map((c) => c._id)).toEqual([grievance._id]);
    expect((await get(`/cases/${grievance._id}`, { token: fan2.token })).status).toBe(404);
    expect((await get(`/cases/${secret._id}`, { token: w.admin.token })).status).toBe(404);
    expect(expectStatus(await get(`/cases/${secret._id}`, { token: w.root.token }), 200).body.confidential).toBe(true);
    expectStatus(await post(`/cases/${grievance._id}/comments`, { token: fan.token, body: { body: 'Photo attached later' } }), 201);
    expect((await post(`/cases/${grievance._id}/comments`, { token: fan.token, body: { body: 'x', internal: true } })).status).toBe(403);
    expectStatus(await post(`/cases/${grievance._id}/comments`, { token: w.admin.token, body: { body: 'Check with venue team', internal: true } }), 201);
    expect(expectStatus(await get(`/cases/${grievance._id}`, { token: fan.token }), 200).body.comments).toHaveLength(1);
    const inbox = expectStatus(await get("/notifications/me", { token: fan.token }), 200).body.items;
    expect(inbox.some((m) => m.subject === `Case ${grievance.caseNo} received`)).toBe(true);
  });

  test('reviewers work a case through to a published decision and an appeal', async () => {
    const queue = expectStatus(await get('/admin/cases', { token: w.admin.token, query: { status: 'submitted' } }), 200).body.items;
    expect(queue.map((c) => c._id)).not.toContain(secret._id);
    expect(expectStatus(await get('/admin/cases', { token: w.root.token, query: { type: 'umpire_complaint', overdue: false } }), 200).body.items.map((c) => c._id)).toEqual([secret._id]);
    const tr = (id, token, body) => post(`/admin/cases/${id}/transition`, { token, body });
    expect((await tr(grievance._id, w.admin.token, { to: 'under_review' })).status).toBe(409);
    expectStatus(await tr(grievance._id, w.admin.token, { to: 'acknowledged', note: 'Received' }), 200);
    expect((await tr(grievance._id, w.admin.token, { to: 'assigned', assigneeId: fan.user._id })).status).toBe(409);
    const conflict = await tr(scoreCase._id, w.admin.token, { to: 'acknowledged' });
    expectStatus(conflict, 200);
    const officiated = await tr(scoreCase._id, w.admin.token, { to: 'assigned', assigneeId: umpire.user._id });
    expect(officiated.status).toBe(409);
    expect(officiated.body.error.details).toEqual(expect.arrayContaining(['assignee officiated the match concerned', 'assignee must be an active admin']));
    expectStatus(await tr(grievance._id, w.admin.token, { to: 'assigned', assigneeId: admin2.user._id }), 200);
    expect((await tr(grievance._id, w.admin.token, { to: 'evidence_requested' })).status).toBe(403);
    expectStatus(await tr(grievance._id, admin2.token, { to: 'evidence_requested', note: 'Please send a photo of Stand C' }), 200);
    expectStatus(await post(`/cases/${grievance._id}/comments`, { token: fan.token, body: { body: 'Photo of Stand C' } }), 201);
    expect(expectStatus(await get(`/cases/${grievance._id}`, { token: fan.token }), 200).body.status).toBe('under_review');

    const draft = (token, body) => post(`/admin/cases/${grievance._id}/decision`, { token, body: { outcome: 'upheld', reasons: 'Shade is required at every stand', publicSummary: 'Covers will be added to Stand C', ...body } });
    expect((await draft(w.admin.token, {})).status).toBe(403);
    expectStatus(await draft(admin2.token, {}), 200);
    expect((await draft(admin2.token, {})).status).toBe(409);
    const approve = (token, body) => post(`/admin/cases/${grievance._id}/decision/approve`, { token, body });
    expect((await approve(admin2.token, { decision: 'approve' })).status).toBe(403);
    expect(expectStatus(await approve(w.admin.token, { decision: 'send_back', note: 'Name a date' }), 200).body.status).toBe('under_review');
    expect((await approve(w.admin.token, { decision: 'approve' })).status).toBe(409);
    expectStatus(await draft(admin2.token, { reasons: 'Shade is required; covers by next match' }), 200);
    const done = expectStatus(await approve(w.admin.token, { decision: 'approve', publishPublicly: true }), 200).body;
    expect(done).toMatchObject({ status: 'communicated', publicDecision: { published: true, outcome: 'upheld' } });
    const pub = expectStatus(await get('/decisions', { query: { seasonId: w.season._id } }), 200).body.items;
    expect(pub).toEqual([expect.objectContaining({ caseNo: grievance.caseNo, summary: 'Covers will be added to Stand C' })]);

    expect((await post(`/cases/${grievance._id}/appeal`, { token: fan2.token, body: { grounds: 'x', requestedRemedy: 'x' } })).status).toBe(404);
    const appeal = expectStatus(await post(`/cases/${grievance._id}/appeal`, { token: fan.token, body: { grounds: 'Covers are not enough', requestedRemedy: 'Move seating' } }), 201).body;
    expect(appeal).toMatchObject({ type: 'disciplinary_appeal', parentCaseId: grievance._id, status: 'submitted' });
    expect(expectStatus(await get(`/cases/${grievance._id}`, { token: fan.token }), 200).body.status).toBe('escalated');
    expect((await post(`/cases/${grievance._id}/appeal`, { token: fan.token, body: { grounds: 'again', requestedRemedy: 'x' } })).status).toBe(409);
  });

  test('confidential cases are closed with a reason and never published', async () => {
    expect((await post(`/admin/cases/${secret._id}/transition`, { token: w.root.token, body: { to: 'closed' } })).status).toBe(400);
    expectStatus(await post(`/admin/cases/${secret._id}/transition`, { token: w.root.token, body: { to: 'closed', note: 'Resolved informally with the umpire panel' } }), 200);
    expect((await post(`/cases/${secret._id}/comments`, { token: fan2.token, body: { body: 'one more thing' } })).status).toBe(409);
    expect(expectStatus(await get('/decisions'), 200).body.items).toHaveLength(1);
  });
});
