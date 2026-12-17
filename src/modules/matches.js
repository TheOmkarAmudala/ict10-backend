'use strict';
const Joi = require('joi');
const { col } = require('../db');
const { createRouter } = require('../lib/registry');
const { now, newId, paginate, pick, toCsv } = require('../lib/util');
const S = require('../lib/schemas');
const E = require('../lib/errors');
const { audit } = require('../lib/audit');
const { isAdmin, assertFranchiseAccess, hasRole } = require('../lib/auth');
const { bus } = require('../lib/events');
const { checkNewBall, analyseBall, decideResult, oversString, WICKET_KINDS } = require('../services/cricket');
const standings = require('../services/standings');

const fx = createRouter('/fixtures', 'Fixtures, Scoring & Results');
const seasons = createRouter('/seasons', 'Fixtures, Scoring & Results');
const admin = createRouter('/admin', 'Admin: Competition Control');

const STAGES = ['league', 'qualifier', 'eliminator', 'semi_final', 'final', 'consolation'];
const OFFICIAL_ROLES = ['on_field_umpire', 'third_umpire', 'referee', 'scorer'];
const PRE_MATCH = ['draft', 'scheduled', 'confirmed', 'toss_pending'];

async function loadFixture(id) {
  const f = await col('fixtures').findOne({ _id: id });
  if (!f) throw E.notFound('Fixture');
  return f;
}

function assignedAs(user, fixture, roles) {
  return (fixture.officials || []).some((o) => o.userId === user._id && roles.includes(o.role));
}

function assertOfficial(user, fixture, roles) {
  if (isAdmin(user) || assignedAs(user, fixture, roles)) return;
  throw E.forbidden(`Only officials assigned to this fixture as ${roles.join(' or ')} can do this`);
}

async function scoreboard(fixture) {
  const { rules } = await standings.rulesFor(fixture.seasonId);
  const { innings, balls } = await standings.inningsFor(fixture, rules);
  const ids = [];
  for (const i of innings) ids.push(...Object.keys(i.batting), ...Object.keys(i.bowling));
  const names = await standings.displayNames(ids);
  const teams = await col('franchises').find({ _id: { $in: [fixture.teamAId, fixture.teamBId] } });
  const tname = Object.fromEntries(teams.map((t) => [t._id, t.name]));
  const last = balls[balls.length - 1] || null;
  return {
    fixtureId: fixture._id, status: fixture.status, toss: fixture.toss || null, result: fixture.result || null, locked: !!fixture.locked,
    teams: { [fixture.teamAId]: tname[fixture.teamAId], [fixture.teamBId]: tname[fixture.teamBId] },
    currentInnings: fixture.currentInnings || null,
    innings: innings.map((i) => ({
      number: i.number, battingTeamId: i.battingTeamId, battingTeam: tname[i.battingTeamId], bowlingTeamId: i.bowlingTeamId,
      runs: i.runs, wickets: i.wickets, overs: i.overs, runRate: i.runRate, extras: i.extras, target: i.target, runsNeeded: i.runsNeeded, ballsRemaining: i.ballsRemaining, complete: i.complete,
      batting: Object.values(i.batting).map((b) => ({ ...b, name: names[b.playerId] })),
      bowling: Object.values(i.bowling).map((b) => ({ ...b, overs: oversString(b.legalBalls, rules.ballsPerOver), name: names[b.playerId] })),
      fallOfWickets: i.fallOfWickets.map((w) => ({ ...w, name: names[w.playerId] })), currentPartnership: i.partnership,
    })),
    lastBall: last ? pick(last, ['seq', 'innings', 'over', 'runsOffBat', 'extras', 'wicket', 'commentary']) : null,
    rules: pick(rules, ['oversPerInnings', 'maxOversPerBowler']),
    updatedAt: now(),
  };
}

async function publish(fixtureId) {
  const f = await col('fixtures').findOne({ _id: fixtureId });
  bus.emit(`fixture:${fixtureId}`, await scoreboard(f));
}

/* ---------------- Public ---------------- */
fx.get('', {
  summary: 'Season schedule and results', query: Joi.object({ seasonId: S.id, franchiseId: S.id, status: Joi.string(), from: Joi.date().iso(), to: Joi.date().iso(), ...S.paging }),
}, async (req, res) => {
  const q = req.query; const f = { status: { $ne: 'draft' } };
  if (q.seasonId) f.seasonId = q.seasonId;
  if (q.franchiseId) f.$or = [{ teamAId: q.franchiseId }, { teamBId: q.franchiseId }];
  if (q.status) f.status = q.status;
  if (q.from || q.to) f.startTime = { ...(q.from ? { $gte: q.from } : {}), ...(q.to ? { $lte: q.to } : {}) };
  const p = await paginate(col('fixtures'), f, q, { startTime: 1 });
  p.items = p.items.map((x) => pick(x, ['_id', 'seasonId', 'matchNo', 'stage', 'teamAId', 'teamBId', 'venueId', 'startTime', 'status', 'toss', 'result', 'broadcast']));
  res.json(p);
});

fx.get('/export', {
  summary: 'Download the season schedule as CSV', query: Joi.object({ seasonId: S.id.required() }),
  responses: { 200: { description: 'CSV', content: { 'text/csv': { schema: { type: 'string' } } } } },
}, async (req, res) => {
  const list = await col('fixtures').find({ seasonId: req.query.seasonId, status: { $ne: 'draft' } }, { sort: { startTime: 1 } });
  const teams = Object.fromEntries((await col('franchises').find({})).map((t) => [t._id, t.name]));
  const venues = Object.fromEntries((await col('venues').find({})).map((v) => [v._id, v.name]));
  const rows = list.map((x) => ({ matchNo: x.matchNo, stage: x.stage, startTime: x.startTime, teamA: teams[x.teamAId], teamB: teams[x.teamBId], venue: venues[x.venueId], status: x.status, result: x.result ? x.result.summary : '' }));
  res.type('text/csv').send(toCsv(rows, ['matchNo', 'stage', 'startTime', 'teamA', 'teamB', 'venue', 'status', 'result']));
});

fx.get('/:id', { summary: 'Fixture details with venue, teams and officials', params: S.idParam }, async (req, res) => {
  const f = await loadFixture(req.params.id);
  if (f.status === 'draft') throw E.notFound('Fixture');
  const venue = await col('venues').findOne({ _id: f.venueId });
  const officials = await col('users').find({ _id: { $in: (f.officials || []).map((o) => o.userId) } });
  const oname = Object.fromEntries(officials.map((u) => [u._id, u.name]));
  res.json({ ...f, venue: venue && pick(venue, ['_id', 'name', 'city']), officials: (f.officials || []).map((o) => ({ role: o.role, name: oname[o.userId] })) });
});

fx.get('/:id/scorecard', { summary: 'Live or final scorecard', params: S.idParam }, async (req, res) => {
  res.json(await scoreboard(await loadFixture(req.params.id)));
});

fx.get('/:id/scorecard/export', {
  summary: 'Download the scorecard as CSV', params: S.idParam,
  responses: { 200: { description: 'CSV', content: { 'text/csv': { schema: { type: 'string' } } } } },
}, async (req, res) => {
  const sb = await scoreboard(await loadFixture(req.params.id));
  const rows = [];
  for (const i of sb.innings) {
    for (const b of i.batting) rows.push({ innings: i.number, team: i.battingTeam, type: 'batting', player: b.name, runs: b.runs, balls: b.balls, fours: b.fours, sixes: b.sixes, wickets: '', overs: '', dismissal: b.out ? b.howOut.kind : 'not out' });
    for (const b of i.bowling) rows.push({ innings: i.number, team: i.battingTeam, type: 'bowling', player: b.name, runs: b.runs, balls: '', fours: '', sixes: '', wickets: b.wickets, overs: b.overs, dismissal: '' });
  }
  res.type('text/csv').send(toCsv(rows, ['innings', 'team', 'type', 'player', 'runs', 'balls', 'fours', 'sixes', 'wickets', 'overs', 'dismissal']));
});

fx.get('/:id/balls', { summary: 'Ball-by-ball events and commentary', params: S.idParam, query: Joi.object({ innings: Joi.number().integer().min(1).max(4), includeVoided: Joi.boolean().default(false) }) }, async (req, res) => {
  await loadFixture(req.params.id);
  const f = { fixtureId: req.params.id };
  if (req.query.innings) f.innings = req.query.innings;
  if (!req.query.includeVoided) f.voided = { $ne: true };
  res.json({ items: await col('ball_events').find(f, { sort: { seq: 1 } }) });
});

fx.get('/:id/live', {
  summary: 'Live score stream (Server-Sent Events)',
  description: 'Sends a `scoreboard` event at once and after every ball, toss, undo or result. Clients should reconnect on drop; the first event is always the full current state.',
  params: S.idParam, responses: { 200: { description: 'text/event-stream', content: { 'text/event-stream': { schema: { type: 'string' } } } } },
}, async (req, res) => {
  const f = await loadFixture(req.params.id);
  res.set({ 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
  res.flushHeaders();
  const send = (data) => res.write(`event: scoreboard\ndata: ${JSON.stringify(data)}\n\n`);
  send(await scoreboard(f));
  const listener = (data) => send(data);
  const key = `fixture:${f._id}`;
  bus.on(key, listener);
  const ping = setInterval(() => res.write(': ping\n\n'), 25000);
  req.on('close', () => { bus.off(key, listener); clearInterval(ping); });
});

fx.get('/:id/team-sheets', { summary: 'Team sheets (playing XI, substitutes, captain, wicketkeeper)', params: S.idParam }, async (req, res) => {
  const f = await loadFixture(req.params.id);
  const sheets = await col('team_sheets').find({ fixtureId: f._id });
  const names = await standings.displayNames(sheets.flatMap((s) => [...s.playingXI, ...(s.substitutes || [])]));
  res.json({ items: sheets.map((s) => ({ ...s, playingXI: s.playingXI.map((id) => ({ playerId: id, name: names[id] })), substitutes: (s.substitutes || []).map((id) => ({ playerId: id, name: names[id] })) })) });
});

/* ---------------- Team sheets, toss, scoring ---------------- */
fx.post('/:id/team-sheets', {
  summary: 'Submit or replace a team sheet before the toss', roles: ['franchise_owner', 'team_manager', 'admin'], params: S.idParam,
  body: Joi.object({
    franchiseId: S.id.required(), playingXI: Joi.array().items(S.id).min(2).max(11).unique().required(),
    substitutes: Joi.array().items(S.id).max(5).unique().default([]), captainId: S.id.required(), wicketKeeperId: S.id.required(),
  }),
}, async (req, res) => {
  const f = await loadFixture(req.params.id);
  const b = req.body;
  assertFranchiseAccess(req.user, b.franchiseId);
  if (![f.teamAId, f.teamBId].includes(b.franchiseId)) throw E.badRequest('This team is not playing in the fixture');
  if (!PRE_MATCH.includes(f.status)) throw E.conflict('Team sheets close at the toss');
  const { rules } = await standings.rulesFor(f.seasonId);
  if (b.playingXI.length !== rules.playersPerSide) throw E.badRequest(`Playing XI must have ${rules.playersPerSide} players`);
  if (!b.playingXI.includes(b.captainId) || !b.playingXI.includes(b.wicketKeeperId)) throw E.badRequest('Captain and wicketkeeper must be in the playing XI');
  if (b.substitutes.some((x) => b.playingXI.includes(x))) throw E.badRequest('A substitute cannot also be in the playing XI');
  const all = [...b.playingXI, ...b.substitutes];
  const roster = await col('rosters').find({ franchiseId: b.franchiseId, seasonId: f.seasonId, registrationId: { $in: all }, status: { $in: ['active', 'reserve'] } });
  if (roster.length !== all.length) throw E.unprocessable('Every player must be in this team\'s approved squad');
  const unavailable = await col('availability').find({ seasonId: f.seasonId, registrationId: { $in: b.playingXI }, available: false });
  if (unavailable.length) throw E.unprocessable('Some players in the XI are marked unavailable', unavailable.map((u) => u.registrationId));
  const doc = await col('team_sheets').findOneAndUpdate({ fixtureId: f._id, franchiseId: b.franchiseId }, {
    $set: { ...b, fixtureId: f._id, status: 'submitted', submittedBy: req.user._id, submittedAt: now() }, $setOnInsert: { _id: newId() },
  }, { upsert: true });
  await audit(req.user, 'teamsheet.submit', 'team_sheet', doc._id, { after: doc });
  res.json(doc);
});

fx.post('/:id/team-sheets/:franchiseId/verify', {
  summary: 'Verify a team sheet (assigned referee or umpire)', auth: true, params: Joi.object({ id: S.id.required(), franchiseId: S.id.required() }),
}, async (req, res) => {
  const f = await loadFixture(req.params.id);
  assertOfficial(req.user, f, ['referee', 'on_field_umpire']);
  const after = await col('team_sheets').findOneAndUpdate({ fixtureId: f._id, franchiseId: req.params.franchiseId }, { $set: { status: 'verified', verifiedBy: req.user._id, verifiedAt: now() } });
  if (!after) throw E.notFound('Team sheet');
  res.json(after);
});

fx.post('/:id/toss', {
  summary: 'Record the toss and start the match (assigned umpire or referee)', auth: true, params: S.idParam,
  body: Joi.object({ winnerId: S.id.required(), decision: Joi.string().valid('bat', 'bowl').required() }),
}, async (req, res) => {
  const f = await loadFixture(req.params.id);
  assertOfficial(req.user, f, ['referee', 'on_field_umpire']);
  if (!['scheduled', 'confirmed', 'toss_pending'].includes(f.status)) throw E.conflict(`Toss cannot be recorded while the fixture is ${f.status}`);
  if (![f.teamAId, f.teamBId].includes(req.body.winnerId)) throw E.badRequest('Toss winner must be one of the two teams');
  const sheets = await col('team_sheets').countDocuments({ fixtureId: f._id });
  if (sheets < 2) throw E.unprocessable('Both team sheets must be submitted before the toss');
  const other = req.body.winnerId === f.teamAId ? f.teamBId : f.teamAId;
  const batFirst = req.body.decision === 'bat' ? req.body.winnerId : other;
  const bowlFirst = batFirst === f.teamAId ? f.teamBId : f.teamAId;
  const after = await col('fixtures').findOneAndUpdate({ _id: f._id }, { $set: {
    toss: { ...req.body, recordedBy: req.user._id, at: now() }, status: 'live', currentInnings: 1, startedAt: now(),
    innings: [{ number: 1, battingTeamId: batFirst, bowlingTeamId: bowlFirst }, { number: 2, battingTeamId: bowlFirst, bowlingTeamId: batFirst }],
  } });
  await audit(req.user, 'match.toss', 'fixture', f._id, { after: after.toss });
  await publish(f._id);
  res.json(after);
});

const ballSchema = Joi.object({
  innings: Joi.number().integer().valid(1, 2).required(), batterId: S.id.required(), nonStrikerId: S.id.required(), bowlerId: S.id.required(),
  runsOffBat: Joi.number().integer().min(0).max(7).default(0), notBoundary: Joi.boolean(),
  extras: Joi.object({ type: Joi.string().valid('wide', 'no_ball', 'bye', 'leg_bye', 'penalty').required(), runs: Joi.number().integer().min(0).max(7).default(0) }),
  wicket: Joi.object({ kind: Joi.string().valid(...WICKET_KINDS, 'retired_hurt').required(), playerOutId: S.id, fielderId: S.id }),
  bowlerChangeReason: Joi.string().max(200), commentary: Joi.string().max(500), expectedSeq: Joi.number().integer().min(1),
});

fx.post('/:id/balls', {
  summary: 'Record one delivery (assigned scorer)',
  description: 'Validates players against the team sheets, bowler over limits and consecutive overs, and moves the match to innings break or completed automatically. Send `expectedSeq` to guard against two scorers recording the same ball.',
  auth: true, params: S.idParam, body: ballSchema,
}, async (req, res) => {
  const f = await loadFixture(req.params.id);
  assertOfficial(req.user, f, ['scorer']);
  if (f.locked) throw E.conflict('Scorecard is locked; submit a correction instead');
  if (!['live', 'innings_break'].includes(f.status)) throw E.conflict(`Scoring is not open while the fixture is ${f.status}`);
  const b = req.body;
  if (b.innings !== f.currentInnings) throw E.conflict(`Current innings is ${f.currentInnings}`);
  const meta = f.innings[b.innings - 1];
  const [batSheet, bowlSheet] = await Promise.all([
    col('team_sheets').findOne({ fixtureId: f._id, franchiseId: meta.battingTeamId }), col('team_sheets').findOne({ fixtureId: f._id, franchiseId: meta.bowlingTeamId }),
  ]);
  if (!batSheet.playingXI.includes(b.batterId) || !batSheet.playingXI.includes(b.nonStrikerId)) throw E.badRequest('Batters must be in the batting team\'s playing XI');
  if (!bowlSheet.playingXI.includes(b.bowlerId)) throw E.badRequest('Bowler must be in the bowling team\'s playing XI');
  if (b.wicket && b.wicket.fielderId && ![...bowlSheet.playingXI, ...(bowlSheet.substitutes || [])].includes(b.wicket.fielderId)) throw E.badRequest('Fielder must be in the bowling side');
  if (b.wicket && b.wicket.playerOutId && ![b.batterId, b.nonStrikerId].includes(b.wicket.playerOutId)) throw E.badRequest('Dismissed player must be one of the two batters');
  if (b.wicket && ['caught', 'stumped'].includes(b.wicket.kind) && !b.wicket.fielderId) throw E.badRequest(`${b.wicket.kind} needs a fielderId`);
  const { rules } = await standings.rulesFor(f.seasonId);
  const { innings, balls } = await standings.inningsFor(f, rules);
  const prev = innings[b.innings - 1];
  const err = checkNewBall(prev, b, rules);
  if (err) throw E.unprocessable(err);
  const lastSeq = balls.length ? Math.max(...balls.map((x) => x.seq)) : 0;
  const allBalls = await col('ball_events').countDocuments({ fixtureId: f._id });
  const seq = Math.max(lastSeq, allBalls) + 1;
  if (b.expectedSeq && b.expectedSeq !== seq) throw E.conflict(`Stale scorer view: next ball is #${seq}. Refresh and retry.`, { nextSeq: seq });
  const { expectedSeq, ...ball } = b; // eslint-disable-line no-unused-vars
  const over = `${Math.floor(prev.legalBalls / rules.ballsPerOver)}.${(prev.legalBalls % rules.ballsPerOver) + 1}`;
  const doc = { _id: newId(), fixtureId: f._id, seq, ...ball, over, recordedBy: req.user._id, recordedAt: now() };
  try {
    await col('ball_events').insertOne(doc);
  } catch (e) {
    if (e.code === 11000) throw E.conflict('Another delivery was recorded at the same time. Refresh and retry.');
    throw e;
  }
  const after = (await standings.inningsFor(f, rules)).innings;
  const cur = after[b.innings - 1];
  const set = {};
  if (b.innings === 1 && f.status === 'innings_break') set.status = 'live';
  if (cur.complete) {
    if (b.innings === 1) Object.assign(set, { status: 'innings_break', currentInnings: 2 });
    else {
      const provisional = decideResult(after[0], after[1], { teamBatFirst: f.innings[0].battingTeamId, teamBatSecond: f.innings[1].battingTeamId, rules });
      Object.assign(set, { status: 'completed', provisionalResult: provisional, completedAt: now() });
    }
  }
  if (Object.keys(set).length) await col('fixtures').updateOne({ _id: f._id }, { $set: set });
  await publish(f._id);
  res.status(201).json({ ball: doc, innings: pick(cur, ['runs', 'wickets', 'overs', 'complete', 'target', 'runsNeeded']), fixtureStatus: set.status || f.status });
});

fx.post('/:id/balls/undo', {
  summary: 'Void the most recent delivery (assigned scorer, before the result is submitted)', auth: true, params: S.idParam,
  body: Joi.object({ reason: Joi.string().max(300).required() }),
}, async (req, res) => {
  const f = await loadFixture(req.params.id);
  assertOfficial(req.user, f, ['scorer']);
  if (f.locked || !['live', 'innings_break', 'completed'].includes(f.status)) throw E.conflict('Deliveries can only be undone during play');
  const last = await col('ball_events').findOne({ fixtureId: f._id, voided: { $ne: true } }, { sort: { seq: -1 } });
  if (!last) throw E.notFound('Delivery');
  await col('ball_events').updateOne({ _id: last._id }, { $set: { voided: true, voidedBy: req.user._id, voidedAt: now(), voidReason: req.body.reason } });
  const set = { status: 'live', currentInnings: last.innings };
  await col('fixtures').updateOne({ _id: f._id }, { $set: set, $unset: { provisionalResult: '' } });
  await audit(req.user, 'ball.void', 'ball_event', last._id, { before: last, reason: req.body.reason });
  await publish(f._id);
  res.json({ voided: last.seq });
});

fx.post('/:id/result', {
  summary: 'Submit the match result for approval (assigned scorer, umpire or referee)',
  description: 'For a completed match the result is computed from the scorecard. Use `type: no_result` for a match stopped without a result. A tie can carry the super over winner.',
  auth: true, params: S.idParam,
  body: Joi.object({ type: Joi.string().valid('computed', 'no_result').default('computed'), superOverWinnerId: S.id, playerOfMatchId: S.id, notes: Joi.string().max(2000) }),
}, async (req, res) => {
  const f = await loadFixture(req.params.id);
  assertOfficial(req.user, f, ['scorer', 'referee', 'on_field_umpire']);
  const { rules } = await standings.rulesFor(f.seasonId);
  let result;
  if (req.body.type === 'no_result') {
    if (!['live', 'innings_break', 'completed'].includes(f.status)) throw E.conflict(`Cannot declare no result while ${f.status}`);
    result = { type: 'no_result', summary: 'no result' };
  } else {
    if (f.status !== 'completed') throw E.conflict('The match is not complete yet');
    if (req.body.superOverWinnerId && ![f.teamAId, f.teamBId].includes(req.body.superOverWinnerId)) throw E.badRequest('Super over winner must be one of the teams');
    const { innings } = await standings.inningsFor(f, rules);
    result = decideResult(innings[0], innings[1], { teamBatFirst: f.innings[0].battingTeamId, teamBatSecond: f.innings[1].battingTeamId, superOverWinnerId: req.body.superOverWinnerId, rules });
    if (req.body.superOverWinnerId && !result.tiedOnScores) throw E.badRequest('A super over applies only to a tied match');
  }
  result.playerOfMatchId = req.body.playerOfMatchId || null;
  const after = await col('fixtures').findOneAndUpdate({ _id: f._id }, { $set: { status: 'result_pending_approval', result, resultNotes: req.body.notes || null, resultSubmittedBy: req.user._id, resultSubmittedAt: now() } });
  await audit(req.user, 'match.result.submit', 'fixture', f._id, { after: result });
  await publish(f._id);
  res.json(after);
});

fx.post('/:id/corrections', {
  summary: 'Request a correction to a delivery after the scorecard is locked (needs admin approval)', auth: true, params: S.idParam,
  body: Joi.object({
    seq: Joi.number().integer().min(1).required(), reason: Joi.string().max(1000).required(),
    changes: Joi.object({ runsOffBat: Joi.number().integer().min(0).max(7), extras: ballSchema.extract('extras').allow(null), wicket: ballSchema.extract('wicket').allow(null), batterId: S.id, nonStrikerId: S.id, bowlerId: S.id }).min(1).required(),
  }),
}, async (req, res) => {
  const f = await loadFixture(req.params.id);
  assertOfficial(req.user, f, ['scorer', 'referee']);
  if (!f.locked) throw E.conflict('Before the scorecard is locked, the scorer fixes deliveries directly');
  const ball = await col('ball_events').findOne({ fixtureId: f._id, seq: req.body.seq, voided: { $ne: true } });
  if (!ball) throw E.notFound('Delivery');
  const c = await col('score_corrections').insertOne({
    _id: newId(), fixtureId: f._id, ballId: ball._id, seq: ball.seq, previous: pick(ball, Object.keys(req.body.changes)), changes: req.body.changes,
    reason: req.body.reason, status: 'pending', requestedBy: req.user._id, createdAt: now(),
  });
  await audit(req.user, 'score.correction.request', 'score_correction', c._id, { after: c, reason: req.body.reason });
  res.status(201).json(c);
});

/* ---------------- Seasons: table and leaderboards ---------------- */
seasons.get('/:id/points-table', { summary: 'Points table with net run rate (finalised results only)', params: S.idParam }, async (req, res) => {
  res.json(await standings.table(req.params.id));
});

seasons.get('/:id/points-table/history', { summary: 'Points table snapshots after each finalised result or correction', params: S.idParam }, async (req, res) => {
  res.json({ items: await col('points_snapshots').find({ seasonId: req.params.id }, { sort: { at: -1 }, limit: 50 }) });
});

seasons.get('/:id/leaderboards', { summary: 'Batting and bowling leaderboards', params: S.idParam, query: Joi.object({ limit: Joi.number().integer().min(1).max(50).default(10) }) }, async (req, res) => {
  res.json(await standings.leaderboards(req.params.id, req.query.limit));
});

/* ---------------- Admin ---------------- */
async function fixtureConflicts(b, excludeId) {
  const conflicts = [];
  const start = new Date(b.startTime);
  const window = 4 * 3600 * 1000;
  const active = { status: { $nin: ['cancelled', 'postponed', 'draft'] } };
  const near = await col('fixtures').find({ ...active, startTime: { $gte: new Date(start - window), $lte: new Date(+start + window) } });
  for (const o of near) {
    if (o._id === excludeId) continue;
    if (o.venueId === b.venueId) conflicts.push({ type: 'venue_busy', fixtureId: o._id });
  }
  const dayStart = new Date(start); dayStart.setUTCHours(0, 0, 0, 0);
  const dayEnd = new Date(+dayStart + 86400000);
  const sameDay = await col('fixtures').find({ ...active, startTime: { $gte: dayStart, $lt: dayEnd }, $or: [{ teamAId: { $in: [b.teamAId, b.teamBId] } }, { teamBId: { $in: [b.teamAId, b.teamBId] } }] });
  for (const o of sameDay) if (o._id !== excludeId) conflicts.push({ type: 'team_rest', fixtureId: o._id });
  return conflicts;
}

admin.post('/fixtures', {
  summary: 'Create a fixture with venue and team-rest conflict checks', roles: ['admin'],
  body: Joi.object({
    seasonId: S.id.required(), matchNo: Joi.number().integer().min(1), stage: Joi.string().valid(...STAGES).default('league'),
    teamAId: S.id.required(), teamBId: S.id.invalid(Joi.ref('teamAId')).required(), venueId: S.id.required(), startTime: Joi.date().iso().required(),
    reportingTime: Joi.date().iso(), status: Joi.string().valid('draft', 'scheduled').default('scheduled'),
    overrideConflicts: Joi.boolean().default(false), overrideReason: Joi.string().max(300).when('overrideConflicts', { is: true, then: Joi.required() }),
  }),
}, async (req, res) => {
  const b = req.body;
  const [season, a, bb, venue] = await Promise.all([col('seasons').findOne({ _id: b.seasonId }), col('franchises').findOne({ _id: b.teamAId }), col('franchises').findOne({ _id: b.teamBId }), col('venues').findOne({ _id: b.venueId })]);
  if (!season || !a || !bb || !venue) throw E.badRequest('Season, teams and venue must exist');
  if (!(a.seasonIds || []).includes(season._id) || !(bb.seasonIds || []).includes(season._id)) throw E.badRequest('Both teams must be entered in this season');
  const conflicts = await fixtureConflicts(b);
  if (conflicts.length && !b.overrideConflicts) throw E.conflict('Scheduling conflicts found', conflicts);
  const { overrideConflicts, ...rest } = b; // eslint-disable-line no-unused-vars
  const matchNo = b.matchNo || (await col('fixtures').countDocuments({ seasonId: b.seasonId })) + 1;
  const doc = await col('fixtures').insertOne({ _id: newId(), ...rest, matchNo, officials: [], conflicts, createdBy: req.user._id, createdAt: now() });
  await audit(req.user, 'fixture.create', 'fixture', doc._id, { after: doc, reason: b.overrideReason });
  res.status(201).json(doc);
});

const FIXTURE_FLOW = {
  draft: ['scheduled', 'cancelled'], scheduled: ['confirmed', 'postponed', 'cancelled', 'toss_pending', 'abandoned'], confirmed: ['toss_pending', 'postponed', 'cancelled', 'abandoned'],
  toss_pending: ['postponed', 'cancelled', 'abandoned'], postponed: ['scheduled', 'cancelled'], live: ['abandoned'], innings_break: ['abandoned'], completed: ['abandoned'],
};

admin.patch('/fixtures/:id', {
  summary: 'Reschedule a fixture or change its status (postpone, cancel, abandon)', roles: ['admin'], params: S.idParam,
  body: Joi.object({
    startTime: Joi.date().iso(), venueId: S.id, reportingTime: Joi.date().iso(), status: Joi.string().valid('scheduled', 'confirmed', 'toss_pending', 'postponed', 'cancelled', 'abandoned'),
    broadcast: Joi.object({ status: Joi.string().valid('none', 'planned', 'live', 'ended'), streamUrl: Joi.string().uri() }), reason: Joi.string().max(500).required(),
  }),
}, async (req, res) => {
  const f = await loadFixture(req.params.id);
  if (f.locked) throw E.conflict('Fixture is finalised');
  const { reason, ...set } = req.body;
  if (set.status && set.status !== f.status && !(FIXTURE_FLOW[f.status] || []).includes(set.status)) throw E.conflict(`Fixture cannot move from ${f.status} to ${set.status}`);
  if (set.startTime || set.venueId) {
    if (!PRE_MATCH.includes(f.status) && f.status !== 'postponed') throw E.conflict('Only fixtures that have not started can be rescheduled');
    const conflicts = await fixtureConflicts({ ...f, ...set }, f._id);
    if (conflicts.length) throw E.conflict('Scheduling conflicts found', conflicts);
  }
  if (set.status === 'abandoned') { set.result = { type: 'abandoned', summary: `abandoned: ${reason}` }; set.statusBeforeAbandon = f.status; }
  const after = await col('fixtures').findOneAndUpdate({ _id: f._id }, { $set: { ...set, updatedAt: now() }, $push: { statusHistory: { at: now(), from: f.status, to: set.status || f.status, reason, by: req.user._id } } });
  await audit(req.user, 'fixture.update', 'fixture', f._id, { before: pick(f, Object.keys(set)), after: pick(after, Object.keys(set)), reason });
  await publish(f._id);
  res.json(after);
});

admin.post('/fixtures/:id/officials', {
  summary: 'Assign a match official or scorer', roles: ['admin'], params: S.idParam,
  body: Joi.object({ userId: S.id.required(), role: Joi.string().valid(...OFFICIAL_ROLES).required(), travelNotes: Joi.string().max(500) }),
}, async (req, res) => {
  const f = await loadFixture(req.params.id);
  if (f.locked) throw E.conflict('Fixture is finalised');
  const u = await col('users').findOne({ _id: req.body.userId });
  if (!u || u.status !== 'active') throw E.badRequest('Unknown or inactive user');
  const needed = req.body.role === 'scorer' ? 'scorer' : 'umpire';
  if (!u.roles.includes(needed)) throw E.badRequest(`User needs the ${needed} role`);
  const coi = await col('official_conflicts').findOne({ userId: u._id, franchiseId: { $in: [f.teamAId, f.teamBId] }, active: true });
  if (coi) throw E.conflict('Official has declared a conflict of interest with a team in this fixture');
  const day = new Date(f.startTime).toISOString().slice(0, 10);
  const unavailable = await col('official_availability').findOne({ userId: u._id, unavailableDates: day });
  if (unavailable) throw E.conflict('Official is unavailable on this date');
  const start = new Date(f.startTime);
  const clash = await col('fixtures').findOne({ _id: { $ne: f._id }, 'officials.userId': u._id, status: { $nin: ['cancelled', 'postponed'] }, startTime: { $gte: new Date(start - 4 * 3600000), $lte: new Date(+start + 4 * 3600000) } });
  if (clash) throw E.conflict('Official is already assigned to another fixture at that time');
  const officials = (f.officials || []).filter((o) => !(o.userId === u._id)).concat([{ userId: u._id, role: req.body.role, acknowledged: false, assignedAt: now(), travelNotes: req.body.travelNotes || null }]);
  const after = await col('fixtures').findOneAndUpdate({ _id: f._id }, { $set: { officials } });
  await audit(req.user, 'fixture.official.assign', 'fixture', f._id, { after: { userId: u._id, role: req.body.role } });
  res.json(after);
});

admin.delete('/fixtures/:id/officials/:userId', {
  summary: 'Remove an official from a fixture (reassignment)', roles: ['admin'], params: Joi.object({ id: S.id.required(), userId: S.id.required() }),
  query: Joi.object({ reason: Joi.string().max(300).required() }),
}, async (req, res) => {
  const f = await loadFixture(req.params.id);
  const officials = (f.officials || []).filter((o) => o.userId !== req.params.userId);
  if (officials.length === (f.officials || []).length) throw E.notFound('Assignment');
  const after = await col('fixtures').findOneAndUpdate({ _id: f._id }, { $set: { officials } });
  await audit(req.user, 'fixture.official.remove', 'fixture', f._id, { before: { userId: req.params.userId }, reason: req.query.reason });
  res.json(after);
});

async function finaliseSnapshot(fixtureId, actor, reason) {
  const f = await col('fixtures').findOne({ _id: fixtureId });
  const { rules } = await standings.rulesFor(f.seasonId);
  const { innings } = f.innings ? await standings.inningsFor(f, rules) : { innings: [] };
  const finalInnings = innings.map((i) => pick(i, ['number', 'battingTeamId', 'bowlingTeamId', 'runs', 'wickets', 'legalBalls', 'overs', 'allOut', 'extras', 'batting', 'bowling', 'fallOfWickets']));
  await col('fixtures').updateOne({ _id: f._id }, { $set: { finalInnings } });
  const t = await standings.table(f.seasonId);
  await col('points_snapshots').insertOne({ _id: newId(), seasonId: f.seasonId, fixtureId: f._id, rows: t.rows, reason, by: actor ? actor._id : null, at: now() });
}

admin.post('/fixtures/:id/finalise', {
  summary: 'Approve the submitted result, lock the scorecard and update the points table', roles: ['admin'], params: S.idParam,
  body: Joi.object({ decision: Joi.string().valid('approve', 'send_back').required(), reason: Joi.string().max(500) }),
}, async (req, res) => {
  const f = await loadFixture(req.params.id);
  const finalisable = f.status === 'result_pending_approval' || f.status === 'abandoned';
  if (!finalisable) throw E.conflict(`Fixture is ${f.status}; nothing to finalise`);
  if (req.body.decision === 'send_back') {
    if (f.status === 'abandoned') throw E.conflict('Abandoned fixtures are approved, not sent back');
    const after = await col('fixtures').findOneAndUpdate({ _id: f._id }, { $set: { status: 'completed', sentBackReason: req.body.reason || null }, $unset: { result: '' } });
    await audit(req.user, 'match.result.send_back', 'fixture', f._id, { reason: req.body.reason });
    return res.json(after);
  }
  await col('fixtures').updateOne({ _id: f._id }, { $set: { status: 'finalised', locked: true, finalisedBy: req.user._id, finalisedAt: now() } });
  await finaliseSnapshot(f._id, req.user, 'result finalised');
  const after = await col('fixtures').findOne({ _id: f._id });
  await audit(req.user, 'match.finalise', 'fixture', f._id, { after: after.result });
  await publish(f._id);
  res.json(after);
});

admin.get('/score-corrections', {
  summary: 'Score correction requests', roles: ['admin'], query: Joi.object({ status: Joi.string().valid('pending', 'approved', 'rejected'), fixtureId: S.id, ...S.paging }),
}, async (req, res) => {
  const { page, limit, ...f } = req.query; // eslint-disable-line no-unused-vars
  res.json(await paginate(col('score_corrections'), f, req.query));
});

admin.post('/score-corrections/:id/decision', {
  summary: 'Approve or reject a score correction (approval recalculates the result and the table)', roles: ['admin'], params: S.idParam,
  body: Joi.object({ decision: Joi.string().valid('approve', 'reject').required(), reason: Joi.string().max(500).required() }),
}, async (req, res) => {
  const c = await col('score_corrections').findOne({ _id: req.params.id });
  if (!c) throw E.notFound('Correction');
  if (c.status !== 'pending') throw E.conflict(`Correction is already ${c.status}`);
  if (c.requestedBy === req.user._id) throw E.forbidden('A different person must approve a score correction');
  let resultChange = null;
  if (req.body.decision === 'approve') {
    const f = await loadFixture(c.fixtureId);
    const ball = await col('ball_events').findOne({ _id: c.ballId });
    const set = {}; const unset = {};
    for (const [k, v] of Object.entries(c.changes)) { if (v === null) unset[k] = ''; else set[k] = v; }
    const candidate = { ...ball, ...set };
    for (const k of Object.keys(unset)) delete candidate[k];
    const { rules } = await standings.rulesFor(f.seasonId);
    try { analyseBall(candidate, rules); } catch (e) { throw E.unprocessable(`Correction makes the delivery invalid: ${e.message}`); }
    await col('ball_events').updateOne({ _id: ball._id }, { $set: { ...set, correctedAt: now(), correctionId: c._id }, ...(Object.keys(unset).length ? { $unset: unset } : {}) });
    if (f.result && !['no_result', 'abandoned'].includes(f.result.type)) {
      const { innings } = await standings.inningsFor(f, rules);
      const superOver = f.result.margin && f.result.margin.superOver ? f.result.winnerId : undefined;
      const result = { ...decideResult(innings[0], innings[1], { teamBatFirst: f.innings[0].battingTeamId, teamBatSecond: f.innings[1].battingTeamId, superOverWinnerId: superOver, rules }), playerOfMatchId: f.result.playerOfMatchId || null };
      if (JSON.stringify(result) !== JSON.stringify(f.result)) resultChange = { before: f.result, after: result };
      await col('fixtures').updateOne({ _id: f._id }, { $set: { result } });
    }
    await finaliseSnapshot(f._id, req.user, `score correction ${c._id}`);
    await publish(f._id);
  }
  const status = req.body.decision === 'approve' ? 'approved' : 'rejected';
  const after = await col('score_corrections').findOneAndUpdate({ _id: c._id }, { $set: { status, decidedBy: req.user._id, decidedAt: now(), decisionReason: req.body.reason, resultChange } });
  await audit(req.user, `score.correction.${status}`, 'score_correction', c._id, { before: c, after, reason: req.body.reason });
  res.json(after);
});

module.exports = { routers: [fx.router, seasons.router, admin.router], loadFixture, assertOfficial, assignedAs, hasRole, scoreboard };
