'use strict';
const h = require('./helpers');
const db = require('../src/db');
const { buildWorld, seedFinalisedMatch } = require('./world');
const { roundRobin } = require('../src/modules/stats');
const { textPdf, esc } = require('../src/services/pdf');

const { get, post, put, patch, expectStatus } = h;
const ZERO = '00000000-0000-4000-8000-000000000000';
let w; let fan; let media; let fid; let fid2;

beforeAll(async () => {
  await h.start();
  w = await buildWorld({ playersPerTeam: 2 });
  fan = await h.otpUser('fan', 'Stats Fan');
  media = await h.createStaff(w.root.token, ['media'], { name: 'Media Desk' });
  const batter = w.players.A[0].registration._id; const bowler = w.players.B[0].registration._id;
  fid = await seedFinalisedMatch(w, { winner: 'A', runsA: 130, runsB: 95, batterA: batter, bowlerB: bowler, startOffsetDays: -5 });
  fid2 = await seedFinalisedMatch(w, { winner: 'B', runsA: 88, runsB: 140, batterA: batter, bowlerB: bowler, startOffsetDays: -2 });
});
afterAll(() => h.stop('stats-partner'));

describe('team and player stats', () => {
  test('team stats total every finalised match per team', async () => {
    const r = expectStatus(await get(`/seasons/${w.season._id}/team-stats`), 200).body;
    const a = r.items.find((x) => x.franchiseId === w.teamA._id);
    const b = r.items.find((x) => x.franchiseId === w.teamB._id);
    expect(a).toMatchObject({ name: 'Hyderabad Hawks', played: 2, won: 1, lost: 1, runsFor: 218, runsAgainst: 235, highestTotal: 130, lowestTotal: 88, form: ['W', 'L'] });
    expect(b).toMatchObject({ played: 2, won: 1, lost: 1, runsFor: 235, runsAgainst: 218, wicketsTaken: 8, wicketsLost: 14 });
    expect((await get(`/seasons/${ZERO}/team-stats`)).status).toBe(404);
  });

  test('player stats sort, filter by team and hide small samples', async () => {
    const batter = w.players.A[0].registration._id; const bowler = w.players.B[0].registration._id;
    const all = expectStatus(await get(`/seasons/${w.season._id}/player-stats`), 200).body;
    expect(all.total).toBe(2);
    expect(all.items[0]).toMatchObject({ playerId: batter, franchiseId: w.teamA._id, matches: 2, runs: 90, innings: 2, average: 45, strikeRate: 225, highest: 45 });
    expect(all.items[0].name).toBe('Player A1 Test');
    const wk = expectStatus(await get(`/seasons/${w.season._id}/player-stats`, { query: { sort: 'wickets' } }), 200).body;
    expect(wk.items[0]).toMatchObject({ playerId: bowler, wickets: 4, economy: 9, bestFigures: '2/18', catches: 2 });
    const teamB = expectStatus(await get(`/seasons/${w.season._id}/player-stats`, { query: { franchiseId: w.teamB._id } }), 200).body;
    expect(teamB.items.map((x) => x.playerId)).toEqual([bowler]);
    const eco = expectStatus(await get(`/seasons/${w.season._id}/player-stats`, { query: { sort: 'economy' } }), 200).body;
    expect(eco.items.map((x) => x.playerId)).toEqual([bowler]);
    expect(expectStatus(await get(`/seasons/${w.season._id}/player-stats`, { query: { sort: 'economy', minBalls: 25 } }), 200).body.total).toBe(0);
    expect(expectStatus(await get(`/seasons/${w.season._id}/player-stats`, { query: { sort: 'strikeRate', minBalls: 40 } }), 200).body.total).toBe(1);
    const p2 = expectStatus(await get(`/seasons/${w.season._id}/player-stats`, { query: { limit: 1, page: 2 } }), 200).body;
    expect(p2.items).toHaveLength(1);
    expect((await get(`/seasons/${w.season._id}/player-stats`, { query: { sort: 'bogus' } })).status).toBe(400);
  });
});

describe('scorecard PDF', () => {
  test('returns a valid PDF file with the teams in the title', async () => {
    const r = await get(`/fixtures/${fid}/scorecard/pdf`).buffer(true).parse((res, cb) => { const c = []; res.on('data', (d) => c.push(d)); res.on('end', () => cb(null, Buffer.concat(c))); });
    expect(r.status).toBe(200);
    expect(r.headers['content-type']).toMatch(/application\/pdf/);
    expect(r.headers['content-disposition']).toMatch(/scorecard-match-/);
    const text = r.body.toString('latin1');
    expect(text.startsWith('%PDF-1.4')).toBe(true);
    expect(text).toContain('Hyderabad Hawks v Warangal Warriors');
    expect(text.trim().endsWith('%%EOF')).toBe(true);
    expect((await get(`/fixtures/${ZERO}/scorecard/pdf`)).status).toBe(404);
  });

  test('draft fixtures have no public PDF', async () => {
    await db.col('fixtures').insertOne({ _id: '11111111-1111-4111-8111-111111111111', seasonId: w.season._id, status: 'draft', teamAId: w.teamA._id, teamBId: w.teamB._id, startTime: new Date() });
    expect((await get('/fixtures/11111111-1111-4111-8111-111111111111/scorecard/pdf')).status).toBe(404);
  });

  test('the PDF writer escapes text, flows pages and keeps the xref table exact', () => {
    expect(esc('a(b)c\\d₹')).toBe('a\\(b\\)c\\\\d?');
    const lines = Array.from({ length: 120 }, (_, i) => `Line ${i}`);
    const pdf = textPdf('Long', lines).toString('latin1');
    expect(pdf).toContain('/Count 3');
    expect(pdf).toContain('Page 3 of 3');
    const xref = Number(pdf.match(/startxref\n(\d+)/)[1]);
    expect(pdf.slice(xref, xref + 4)).toBe('xref');
    const offsets = [...pdf.matchAll(/^(\d{10}) 00000 n $/gm)].map((m) => Number(m[1]));
    offsets.forEach((o, i) => expect(pdf.slice(o, o + `${i + 1} 0 obj`.length)).toBe(`${i + 1} 0 obj`));
    expect(textPdf('Empty', []).toString('latin1')).toContain('/Count 1');
  });
});

describe('match reports', () => {
  const body = { headline: 'Hawks fly past Warriors', body: 'A blistering 45 off 20 balls set up a 35-run win at the Gymkhana.', highlights: ['45 off 20'] };
  test('media write drafts, publish them, and the public sees only published reports', async () => {
    expect((await put(`/admin/fixtures/${fid}/report`, { token: fan.token, body })).status).toBe(403);
    expect((await put(`/admin/fixtures/${fid}/report`, { token: media.token, body: { ...body, headline: 'x' } })).status).toBe(400);
    const d = expectStatus(await put(`/admin/fixtures/${fid}/report`, { token: media.token, body }), 201).body;
    expect(d).toMatchObject({ status: 'draft', version: 1, fixtureId: fid });
    expect((await get(`/fixtures/${fid}/report`)).status).toBe(404);
    expect(expectStatus(await get(`/fixtures/${fid}/report`, { token: media.token }), 200).body.status).toBe('draft');
    const p = expectStatus(await put(`/admin/fixtures/${fid}/report`, { token: media.token, body: { ...body, status: 'published' } }), 200).body;
    expect(p).toMatchObject({ status: 'published', version: 2 });
    expect(p.publishedAt).toBeTruthy();
    const pub = expectStatus(await get(`/fixtures/${fid}/report`), 200).body;
    expect(pub).toMatchObject({ headline: body.headline, highlights: ['45 off 20'] });
    expect(pub.updatedBy).toBeUndefined();
    const again = expectStatus(await put(`/admin/fixtures/${fid}/report`, { token: w.admin.token, body: { ...body, status: 'published', headline: 'Hawks fly past the Warriors' } }), 200).body;
    expect(new Date(again.publishedAt).getTime()).toBe(new Date(p.publishedAt).getTime());
    const list = expectStatus(await get(`/seasons/${w.season._id}/reports`), 200).body;
    expect(list.items).toHaveLength(1);
    expect(list.items[0].body).toBeUndefined();
  });

  test('reports wait until the match is over and need a clean hero image', async () => {
    const up = expectStatus(await post('/admin/fixtures', { token: w.admin.token, body: { seasonId: w.season._id, teamAId: w.teamA._id, teamBId: w.teamB._id, venueId: (await db.col('venues').insertOne({ _id: '22222222-2222-4222-8222-222222222222', name: 'Gymkhana', city: 'Hyderabad', active: true }))._id, startTime: h.daysFromNow(20) } }), 201).body;
    expect((await put(`/admin/fixtures/${up._id}/report`, { token: media.token, body: { ...body, status: 'published' } })).status).toBe(422);
    expectStatus(await put(`/admin/fixtures/${up._id}/report`, { token: media.token, body }), 201);
    expect((await put(`/admin/fixtures/${fid2}/report`, { token: media.token, body: { ...body, heroAssetId: ZERO } })).status).toBe(400);
    expect((await put(`/admin/fixtures/${ZERO}/report`, { token: media.token, body })).status).toBe(404);
    expect((await get(`/fixtures/${fid2}/report`)).status).toBe(404);
  });
});

describe('season format and schedule generation', () => {
  let s2; let teams; let venues;
  beforeAll(async () => {
    s2 = expectStatus(await post('/admin/seasons', { token: w.admin.token, body: { name: 'Generator Season', code: `G${Math.floor(Math.random() * 1e5)}`, startDate: h.isoDate(10), endDate: h.isoDate(120), teamCount: 4, squadMin: 11, squadMax: 18 } }), 201).body;
    teams = [];
    for (const n of ['Alpha', 'Bravo', 'Charlie', 'Delta']) {
      // eslint-disable-next-line no-await-in-loop
      teams.push(expectStatus(await post('/admin/franchises', { token: w.admin.token, body: { name: `${n} XI`, code: `${n.slice(0, 2).toUpperCase()}${Math.floor(Math.random() * 1e4)}`, region: 'South', seasonIds: [s2._id], status: 'active' } }), 201).body);
    }
    venues = [];
    for (const n of ['Ground One', 'Ground Two']) venues.push(expectStatus(await post('/admin/venues', { token: w.admin.token, body: { name: n, city: 'Hyderabad' } }), 201).body); // eslint-disable-line no-await-in-loop
  });

  test('admins set the format; it locks once the season is under way', async () => {
    expect((await get(`/seasons/${s2._id}/format`)).status).toBe(404);
    expect((await put(`/admin/seasons/${s2._id}/format`, { token: w.admin.token, body: { type: 'league_then_playoffs' } })).status).toBe(400);
    expect((await put(`/admin/seasons/${s2._id}/format`, { token: fan.token, body: { type: 'league' } })).status).toBe(403);
    const f = expectStatus(await put(`/admin/seasons/${s2._id}/format`, { token: w.admin.token, body: { type: 'league_then_playoffs', playoffTeams: 4, legs: 2 } }), 200).body;
    expect(f.format).toMatchObject({ type: 'league_then_playoffs', playoffTeams: 4, legs: 2, pointsForWin: 2, playoffStyle: 'semi_finals' });
    const pub = expectStatus(await get(`/seasons/${s2._id}/format`), 200).body;
    expect(pub.format.updatedBy).toBeUndefined();
    expect((await put(`/admin/seasons/${ZERO}/format`, { token: w.admin.token, body: { type: 'league' } })).status).toBe(404);
    await db.col('seasons').updateOne({ _id: w.season._id }, { $set: { status: 'in_progress' } });
    expect((await put(`/admin/seasons/${w.season._id}/format`, { token: w.admin.token, body: { type: 'league' } })).status).toBe(422);
    await db.col('seasons').updateOne({ _id: w.season._id }, { $set: { status: 'registration_open' } });
  });

  test('round robin pairs everyone once per leg and never twice in a round', () => {
    for (const n of [2, 3, 4, 5, 8]) {
      const ids = Array.from({ length: n }, (_, i) => `t${i}`);
      const rounds = roundRobin(ids, 1);
      const pairs = rounds.flat().map(([a, b]) => [a, b].sort().join('-'));
      expect(new Set(pairs).size).toBe((n * (n - 1)) / 2);
      expect(pairs).toHaveLength((n * (n - 1)) / 2);
      for (const r of rounds) { const seen = r.flat(); expect(new Set(seen).size).toBe(seen.length); }
      const two = roundRobin(ids, 2).flat();
      expect(two).toHaveLength(n * (n - 1));
      const homes = two.map(([a, b]) => `${a}>${b}`);
      expect(new Set(homes).size).toBe(n * (n - 1));
    }
    const home = {}; roundRobin(['a', 'b', 'c', 'd'], 1).flat().forEach(([a]) => { home[a] = (home[a] || 0) + 1; });
    expect(Math.max(...Object.values(home)) - Math.min(...Object.values(home))).toBeLessThanOrEqual(2);
  });

  test('dry run previews the schedule in IST without saving', async () => {
    const body = { startDate: '2027-01-10', venueIds: venues.map((v) => v._id), slotTimes: ['16:00', '19:30'], restDays: 1 };
    const r = expectStatus(await post(`/admin/seasons/${s2._id}/fixtures/generate`, { token: w.admin.token, body }), 200).body;
    expect(r).toMatchObject({ dryRun: true, teams: 4, legs: 2, rounds: 6, matches: 12, firstDate: '2027-01-10' });
    expect(r.fixtures[0]).toMatchObject({ localDate: '2027-01-10', localTime: '16:00', venueId: venues[0]._id });
    expect(new Date(r.fixtures[0].startTime).toISOString()).toBe('2027-01-10T10:30:00.000Z');
    expect(r.fixtures[1]).toMatchObject({ localDate: '2027-01-10', localTime: '19:30', venueId: venues[1]._id });
    expect(r.fixtures[2].localDate).toBe('2027-01-12');
    expect(r.lastDate).toBe('2027-01-20');
    const byDay = {};
    for (const f of r.fixtures) { byDay[f.localDate] = byDay[f.localDate] || []; byDay[f.localDate].push(f.teamAId, f.teamBId); }
    for (const ids of Object.values(byDay)) expect(new Set(ids).size).toBe(ids.length);
    expect(await db.col('fixtures').countDocuments({ seasonId: s2._id })).toBe(0);
    const one = expectStatus(await post(`/admin/seasons/${s2._id}/fixtures/generate`, { token: w.admin.token, body: { ...body, legs: 1, slotTimes: ['18:00'], teamIds: teams.slice(0, 3).map((t) => t._id) } }), 200).body;
    expect(one).toMatchObject({ teams: 3, rounds: 3, matches: 3, lastDate: '2027-01-14' });
  });

  test('saving creates draft fixtures; reruns need replaceDrafts and stop once any are published', async () => {
    const body = { startDate: '2027-01-10', venueIds: [venues[0]._id], legs: 1, dryRun: false };
    const r = expectStatus(await post(`/admin/seasons/${s2._id}/fixtures/generate`, { token: w.admin.token, body }), 201).body;
    expect(r).toMatchObject({ matches: 6, replaced: 0 });
    expect(r.fixtures.every((f) => f.status === 'draft' && f.generated)).toBe(true);
    expect(r.fixtures.map((f) => f.matchNo)).toEqual([1, 2, 3, 4, 5, 6]);
    expect((await post(`/admin/seasons/${s2._id}/fixtures/generate`, { token: w.admin.token, body })).status).toBe(409);
    const again = expectStatus(await post(`/admin/seasons/${s2._id}/fixtures/generate`, { token: w.admin.token, body: { ...body, replaceDrafts: true } }), 201).body;
    expect(again.replaced).toBe(6);
    expect(await db.col('fixtures').countDocuments({ seasonId: s2._id })).toBe(6);
    expectStatus(await patch(`/admin/fixtures/${again.fixtures[0]._id}`, { token: w.admin.token, body: { status: 'scheduled', reason: 'Publishing' } }), 200);
    expect((await post(`/admin/seasons/${s2._id}/fixtures/generate`, { token: w.admin.token, body: { ...body, replaceDrafts: true } })).status).toBe(409);
  });

  test('bad inputs are refused', async () => {
    const body = { startDate: '2027-01-10', venueIds: [venues[0]._id] };
    expect((await post(`/admin/seasons/${s2._id}/fixtures/generate`, { token: w.admin.token, body: { ...body, venueIds: [ZERO] } })).status).toBe(400);
    expect((await post(`/admin/seasons/${s2._id}/fixtures/generate`, { token: w.admin.token, body: { ...body, teamIds: [w.teamA._id, teams[0]._id] } })).status).toBe(400);
    expect((await post(`/admin/seasons/${s2._id}/fixtures/generate`, { token: w.admin.token, body: { ...body, slotTimes: ['25:00'] } })).status).toBe(400);
    expect((await post(`/admin/seasons/${s2._id}/fixtures/generate`, { token: w.admin.token, body: { ...body, startDate: '10-01-2027' } })).status).toBe(400);
    expect((await post(`/admin/seasons/${ZERO}/fixtures/generate`, { token: w.admin.token, body })).status).toBe(404);
    const lonely = expectStatus(await post('/admin/seasons', { token: w.admin.token, body: { name: 'Empty', code: `E${Math.floor(Math.random() * 1e5)}`, startDate: h.isoDate(10), endDate: h.isoDate(20), teamCount: 2, squadMin: 11, squadMax: 18 } }), 201).body;
    expect((await post(`/admin/seasons/${lonely._id}/fixtures/generate`, { token: w.admin.token, body })).status).toBe(422);
  });
});

describe('partner API keys', () => {
  let key; let keyDoc;
  test('admins issue a key once and never show it again', async () => {
    expect((await post('/admin/partner-keys', { token: fan.token, body: { name: 'X', scopes: ['fixtures'] } })).status).toBe(403);
    expect((await post('/admin/partner-keys', { token: w.admin.token, body: { name: 'Sports Daily', scopes: ['bogus'] } })).status).toBe(400);
    const r = expectStatus(await post('/admin/partner-keys', { token: w.admin.token, body: { name: 'Sports Daily', scopes: ['fixtures', 'scores'], ratePerMinute: 5 } }), 201).body;
    key = r.apiKey; keyDoc = r;
    expect(key).toMatch(/^icl_[0-9a-f]{8}_[\w-]{20,}$/);
    expect(r.keyHash).toBeUndefined();
    expect(key.startsWith(`icl_${r.prefix}_`)).toBe(true);
    const stored = await db.col('partner_keys').findOne({ _id: r._id });
    expect(stored.keyHash).toHaveLength(64);
    expect(JSON.stringify(stored)).not.toContain(key);
    const list = expectStatus(await get('/admin/partner-keys', { token: w.admin.token }), 200).body;
    expect(list.items[0].keyHash).toBeUndefined();
    expect(list.items[0].apiKey).toBeUndefined();
  });

  test('partners read fixtures and scorecards with the key, within its scopes', async () => {
    expect((await get('/partner/v1/fixtures')).status).toBe(401);
    expect((await get('/partner/v1/fixtures', { headers: { 'X-API-Key': 'icl_deadbeef_notarealkeynotarealkey00' } })).status).toBe(401);
    expect((await get('/partner/v1/fixtures', { headers: { 'X-API-Key': 'garbage' } })).status).toBe(401);
    const list = expectStatus(await get('/partner/v1/fixtures', { headers: { 'X-API-Key': key }, query: { seasonId: w.season._id } }), 200).body;
    expect(list.items.some((f) => f.status === 'draft')).toBe(false);
    expect(list.items.find((f) => f._id === fid)).toMatchObject({ teamA: 'Hyderabad Hawks', teamB: 'Warangal Warriors' });
    expect(list.items[0].createdBy).toBeUndefined();
    expect(expectStatus(await get('/partner/v1/fixtures', { headers: { 'X-API-Key': key }, query: { status: 'draft' } }), 200).body.total).toBe(0);
    expect(expectStatus(await get('/partner/v1/fixtures', { headers: { 'X-API-Key': key }, query: { from: h.daysFromNow(-3).toISOString(), to: h.daysFromNow(0).toISOString(), seasonId: w.season._id } }), 200).body.total).toBe(1);
    const sc = expectStatus(await get(`/partner/v1/fixtures/${fid}/scorecard`, { headers: { 'X-API-Key': key } }), 200);
    expect(sc.body.fixtureId).toBe(fid);
    expect(sc.headers.ratelimit).toMatch(/limit=5/);
    expect((await get('/partner/v1/fixtures/11111111-1111-4111-8111-111111111111/scorecard', { headers: { 'X-API-Key': key } })).status).toBe(404);
    expect((await get(`/partner/v1/seasons/${w.season._id}/standings`, { headers: { 'X-API-Key': key } })).status).toBe(403);
    const used = await db.col('partner_keys').findOne({ _id: keyDoc._id });
    expect(used.lastUsedAt).toBeTruthy();
    expect(used.requestCount).toBeGreaterThanOrEqual(4);
  });

  test('per-key rate limit, standings and leaderboards scopes, expiry and revocation', async () => {
    const r = expectStatus(await post('/admin/partner-keys', { token: w.admin.token, body: { name: 'Scores App', scopes: ['standings', 'players'], ratePerMinute: 3 } }), 201).body;
    const H = { 'X-API-Key': r.apiKey };
    const st = expectStatus(await get(`/partner/v1/seasons/${w.season._id}/standings`, { headers: H }), 200).body;
    expect(st.rows).toHaveLength(2);
    expect(expectStatus(await get(`/partner/v1/seasons/${w.season._id}/player-stats`, { headers: H }), 200).body.mostRuns[0].runs).toBe(90);
    expect((await get(`/partner/v1/seasons/${ZERO}/standings`, { headers: H })).status).toBe(404);
    expect((await get(`/partner/v1/seasons/${ZERO}/player-stats`, { headers: H })).status).toBe(429);
    expect((await post(`/admin/partner-keys/${r._id}/revoke`, { token: w.admin.token, body: {} })).status).toBe(400);
    expectStatus(await post(`/admin/partner-keys/${r._id}/revoke`, { token: w.admin.token, body: { reason: 'Contract ended' } }), 200);
    expect((await post(`/admin/partner-keys/${r._id}/revoke`, { token: w.admin.token, body: { reason: 'Again' } })).status).toBe(409);
    expect((await post(`/admin/partner-keys/${ZERO}/revoke`, { token: w.admin.token, body: { reason: 'Nothing' } })).status).toBe(404);
    expect((await get(`/partner/v1/seasons/${w.season._id}/standings`, { headers: H })).status).toBe(401);
    expect(expectStatus(await get('/admin/partner-keys', { token: w.admin.token, query: { status: 'revoked' } }), 200).body.total).toBe(1);
    const old = expectStatus(await post('/admin/partner-keys', { token: w.admin.token, body: { name: 'Old', scopes: ['fixtures'], expiresAt: h.daysFromNow(1).toISOString() } }), 201).body;
    await db.col('partner_keys').updateOne({ _id: old._id }, { $set: { expiresAt: h.daysFromNow(-1) } });
    expect((await get('/partner/v1/fixtures', { headers: { 'X-API-Key': old.apiKey } })).status).toBe(401);
  });
});
