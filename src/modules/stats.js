'use strict';
const Joi = require('joi');
const { col } = require('../db');
const { createRouter } = require('../lib/registry');
const { now, newId, paginate, pick } = require('../lib/util');
const S = require('../lib/schemas');
const E = require('../lib/errors');
const { audit } = require('../lib/audit');
const { hasRole } = require('../lib/auth');
const standings = require('../services/standings');
const { textPdf } = require('../services/pdf');
const { generateKey, hashKey, SCOPES, PER_MINUTE } = require('../lib/apikeys');
const matches = require('./matches');

const seasons = createRouter('/seasons', 'Stats & Reports');
const fx = createRouter('/fixtures', 'Stats & Reports');
const admin = createRouter('/admin', 'Admin: Competition Control');
const partner = createRouter('/partner/v1', 'Partner API');

const PUBLIC_FIXTURE = ['_id', 'seasonId', 'matchNo', 'stage', 'teamAId', 'teamBId', 'venueId', 'startTime', 'status', 'result', 'toss'];

async function loadSeason(id) {
  const s = await col('seasons').findOne({ _id: id });
  if (!s) throw E.notFound('Season');
  return s;
}

/* ---------------- Team and player stats ---------------- */
seasons.get('/:id/team-stats', {
  summary: 'Season totals for every team: results, runs for and against, highest and lowest totals, last five results',
  params: S.idParam,
}, async (req, res) => {
  await loadSeason(req.params.id);
  const teams = await col('franchises').find({ seasonIds: req.params.id }, { sort: { name: 1 } });
  const items = [];
  for (const t of teams) items.push({ franchiseId: t._id, name: t.name, ...(await standings.teamStats(req.params.id, t._id)) });
  res.json({ seasonId: req.params.id, items, basedOn: 'Finalised (approved) results only' });
});

const PLAYER_SORTS = { runs: (a, b) => b.runs - a.runs, wickets: (a, b) => b.wickets - a.wickets, sixes: (a, b) => b.sixes - a.sixes, strikeRate: (a, b) => b.strikeRate - a.strikeRate, economy: (a, b) => (a.economy ?? 999) - (b.economy ?? 999), matches: (a, b) => b.matches - a.matches };

seasons.get('/:id/player-stats', {
  summary: 'Season batting, bowling and fielding figures for every player, sortable and filterable by team',
  description: 'Players without a public profile are shown by initials. `minBalls` hides small samples when sorting by strike rate or economy.',
  params: S.idParam,
  query: Joi.object({ franchiseId: S.id, sort: Joi.string().valid(...Object.keys(PLAYER_SORTS)).default('runs'), minBalls: Joi.number().integer().min(0).default(0), ...S.paging }),
}, async (req, res) => {
  await loadSeason(req.params.id);
  const q = req.query;
  const fixtures = await col('fixtures').find({ seasonId: req.params.id, status: 'finalised' });
  const sheets = await col('team_sheets').find({ fixtureId: { $in: fixtures.map((f) => f._id) } });
  const teamOf = {}; const played = {};
  for (const s of sheets) for (const pid of s.playingXI || []) { teamOf[pid] = s.franchiseId; (played[pid] = played[pid] || new Set()).add(s.fixtureId); }
  for (const fx2 of fixtures) for (const inn of fx2.finalInnings || []) {
    for (const pid of Object.keys(inn.batting || {})) { teamOf[pid] = teamOf[pid] || inn.battingTeamId; (played[pid] = played[pid] || new Set()).add(fx2._id); }
    for (const pid of Object.keys(inn.bowling || {})) { teamOf[pid] = teamOf[pid] || inn.bowlingTeamId; (played[pid] = played[pid] || new Set()).add(fx2._id); }
  }
  let ids = Object.keys(played);
  if (q.franchiseId) ids = ids.filter((id) => teamOf[id] === q.franchiseId);
  const names = await standings.displayNames(ids);
  let rows = ids.map((pid) => {
    const st = standings.emptyStats();
    for (const f of fixtures) if (played[pid].has(f._id)) { st.matches++; standings.addMatch(st, pid, f); }
    return { playerId: pid, name: names[pid] || null, franchiseId: teamOf[pid] || null, ...standings.finish(st) };
  });
  if (q.minBalls && ['strikeRate', 'economy'].includes(q.sort)) rows = rows.filter((r) => (q.sort === 'economy' ? r.ballsBowled : r.ballsFaced) >= q.minBalls);
  if (q.sort === 'economy') rows = rows.filter((r) => r.economy !== null);
  rows.sort((a, b) => PLAYER_SORTS[q.sort](a, b) || String(a.name).localeCompare(String(b.name)));
  const page = q.page || 1; const limit = q.limit || 20;
  res.json({ items: rows.slice((page - 1) * limit, page * limit), page, limit, total: rows.length, sort: q.sort });
});

/* ---------------- Printable scorecard ---------------- */
function scorecardLines(sb, fixture, venueName) {
  const L = [];
  L.push(`Match ${fixture.matchNo || ''} (${fixture.stage || 'league'})  ${new Date(fixture.startTime).toISOString().slice(0, 16).replace('T', ' ')} UTC${venueName ? `  at ${venueName}` : ''}`);
  if (sb.toss) L.push(`Toss: ${sb.teams[sb.toss.winnerId] || sb.toss.winnerId} chose to ${sb.toss.decision}`);
  if (sb.result) L.push(`Result: ${sb.result.summary || sb.result.type}`);
  L.push(`Status: ${sb.status}`);
  for (const inn of sb.innings) {
    L.push('');
    L.push(`Innings ${inn.number}: ${inn.battingTeam}  ${inn.runs}/${inn.wickets} (${inn.overs} ov, RR ${inn.runRate})`);
    L.push('Batter                          R    B   4s  6s');
    for (const b of inn.batting) L.push(`${String(b.name || b.playerId).padEnd(30).slice(0, 30)} ${String(b.runs).padStart(3)} ${String(b.balls).padStart(4)} ${String(b.fours).padStart(4)} ${String(b.sixes).padStart(3)}${b.out ? '' : ' *'}`);
    const ex = inn.extras || {};
    L.push(`Extras: ${Object.entries(ex).map(([k, v]) => `${k} ${v}`).join(', ') || '0'}`);
    L.push('Bowler                          O    R    W');
    for (const b of inn.bowling) L.push(`${String(b.name || b.playerId).padEnd(30).slice(0, 30)} ${String(b.overs).padStart(4)} ${String(b.runs).padStart(4)} ${String(b.wickets).padStart(4)}`);
    if (inn.fallOfWickets.length) L.push(`Fall of wickets: ${inn.fallOfWickets.map((w) => `${w.score}/${w.wicket} (${w.name || w.playerId})`).join(', ')}`);
  }
  L.push('');
  L.push(sb.locked ? 'Official scorecard (finalised).' : 'Provisional scorecard; figures may change until the result is finalised.');
  return L;
}

fx.get('/:id/scorecard/pdf', {
  summary: 'Printable scorecard as a PDF file', params: S.idParam,
  responses: { 200: { description: 'PDF file', content: { 'application/pdf': { schema: { type: 'string', format: 'binary' } } } } },
}, async (req, res) => {
  const f = await matches.loadFixture(req.params.id);
  if (f.status === 'draft') throw E.notFound('Fixture');
  const sb = await matches.scoreboard(f);
  const venue = f.venueId ? await col('venues').findOne({ _id: f.venueId }) : null;
  const title = `${sb.teams[f.teamAId] || 'Team A'} v ${sb.teams[f.teamBId] || 'Team B'}`;
  const pdf = textPdf(title, scorecardLines(sb, f, venue && venue.name));
  res.set('Content-Type', 'application/pdf').set('Content-Disposition', `attachment; filename="scorecard-match-${f.matchNo || f._id}.pdf"`).send(pdf);
});

/* ---------------- Match reports ---------------- */
const reportBody = Joi.object({
  headline: Joi.string().trim().min(5).max(140).required(), body: Joi.string().trim().min(20).max(20000).required(),
  highlights: Joi.array().items(Joi.string().max(200)).max(10).default([]), playerOfMatchId: S.id.allow(null),
  heroAssetId: S.id.allow(null), status: Joi.string().valid('draft', 'published').default('draft'),
});

admin.put('/fixtures/:id/report', {
  summary: 'Write or update the match report (draft or published)', roles: ['admin', 'media'], params: S.idParam, body: reportBody,
}, async (req, res) => {
  const f = await matches.loadFixture(req.params.id);
  const b = req.body;
  if (b.status === 'published' && !['completed', 'result_pending_approval', 'finalised', 'abandoned'].includes(f.status)) throw E.unprocessable('A report can be published once the match is over');
  if (b.heroAssetId) {
    const a = await col('media_assets').findOne({ _id: b.heroAssetId });
    if (!a || !a.scan || a.scan.status !== 'clean') throw E.badRequest('Hero image must be an uploaded, scan-clean media asset');
  }
  const before = await col('match_reports').findOne({ fixtureId: f._id });
  const set = { ...b, updatedBy: req.user._id, updatedAt: now() };
  if (b.status === 'published' && (!before || before.status !== 'published')) set.publishedAt = now();
  const doc = await col('match_reports').findOneAndUpdate({ fixtureId: f._id }, { $set: set, $setOnInsert: { _id: newId(), fixtureId: f._id, seasonId: f.seasonId, createdBy: req.user._id, createdAt: now() }, $inc: { version: 1 } }, { upsert: true, returnDocument: 'after' });
  await audit(req.user, 'match_report.save', 'fixture', f._id, { before, after: pick(doc, ['status', 'headline', 'version']) });
  res.status(before ? 200 : 201).json(doc);
});

fx.get('/:id/report', {
  summary: 'Match report (published reports are public; admins and media also see drafts)', params: S.idParam, optionalAuth: true,
}, async (req, res) => {
  const r = await col('match_reports').findOne({ fixtureId: req.params.id });
  const staff = req.user && hasRole(req.user, 'admin', 'media');
  if (!r || (r.status !== 'published' && !staff)) throw E.notFound('Match report');
  res.json(staff ? r : pick(r, ['fixtureId', 'seasonId', 'headline', 'body', 'highlights', 'playerOfMatchId', 'heroAssetId', 'publishedAt', 'updatedAt']));
});

seasons.get('/:id/reports', { summary: 'Published match reports for a season, newest first', params: S.idParam, query: Joi.object(S.paging) }, async (req, res) => {
  const p = await paginate(col('match_reports'), { seasonId: req.params.id, status: 'published' }, req.query, { publishedAt: -1 });
  p.items = p.items.map((r) => pick(r, ['fixtureId', 'headline', 'highlights', 'heroAssetId', 'publishedAt']));
  res.json(p);
});

/* ---------------- Season format and fixture generation ---------------- */
const formatBody = Joi.object({
  type: Joi.string().valid('league', 'league_then_playoffs', 'knockout').required(),
  legs: Joi.number().integer().valid(1, 2).default(1),
  playoffTeams: Joi.number().integer().valid(0, 2, 4).default(0)
    .when('type', { is: 'league_then_playoffs', then: Joi.valid(2, 4).required() }),
  playoffStyle: Joi.string().valid('semi_finals', 'qualifier_eliminator').default('semi_finals'),
  pointsForWin: Joi.number().integer().min(0).default(2), pointsForTie: Joi.number().integer().min(0).default(1), pointsForNoResult: Joi.number().integer().min(0).default(1),
  notes: Joi.string().max(1000).allow(''),
});

admin.put('/seasons/:id/format', { summary: 'Set the competition format (league, playoffs, legs, points)', roles: ['admin'], params: S.idParam, body: formatBody }, async (req, res) => {
  const s = await loadSeason(req.params.id);
  if (['in_progress', 'completed', 'archived'].includes(s.status)) throw E.unprocessable('The format is locked once the season is under way');
  const format = { ...req.body, updatedBy: req.user._id, updatedAt: now() };
  await col('seasons').updateOne({ _id: s._id }, { $set: { format } });
  await audit(req.user, 'season.format', 'season', s._id, { before: s.format || null, after: format });
  res.json({ seasonId: s._id, format });
});

seasons.get('/:id/format', { summary: 'Competition format and points system', params: S.idParam }, async (req, res) => {
  const s = await loadSeason(req.params.id);
  if (!s.format) throw E.notFound('Format');
  const { updatedBy, ...format } = s.format; // eslint-disable-line no-unused-vars
  res.json({ seasonId: s._id, format });
});

/** Circle-method round robin: every team plays every other once per leg, at most once per round. */
function roundRobin(teamIds, legs = 1) {
  const t = [...teamIds];
  if (t.length % 2) t.push(null);
  const n = t.length; const rounds = [];
  for (let r = 0; r < n - 1; r++) {
    const games = [];
    for (let i = 0; i < n / 2; i++) {
      const a = t[i]; const b = t[n - 1 - i];
      if (a && b) games.push(r % 2 === 0 ? [a, b] : [b, a]);
    }
    rounds.push(games);
    t.splice(1, 0, t.pop());
  }
  if (legs === 2) return rounds.concat(rounds.map((g) => g.map(([a, b]) => [b, a])));
  return rounds;
}

const addDays = (isoDate, d) => new Date(Date.parse(`${isoDate}T00:00:00Z`) + d * 86400000).toISOString().slice(0, 10);

admin.post('/seasons/:id/fixtures/generate', {
  summary: 'Generate a round-robin league schedule (preview with dryRun, then save as draft fixtures)',
  description: 'Each team plays at most once per day; venues rotate; slot times are Indian Standard Time. Saved fixtures are drafts so admins can adjust them before publishing.',
  roles: ['admin'], params: S.idParam,
  body: Joi.object({
    startDate: Joi.string().pattern(/^\d{4}-\d{2}-\d{2}$/).required(), venueIds: Joi.array().items(S.id).min(1).max(20).required(),
    slotTimes: Joi.array().items(Joi.string().pattern(/^([01]\d|2[0-3]):[0-5]\d$/)).min(1).max(6).unique().default(['16:00', '19:30']),
    legs: Joi.number().integer().valid(1, 2), restDays: Joi.number().integer().min(0).max(7).default(0),
    teamIds: Joi.array().items(S.id).min(2).max(32).unique(), dryRun: Joi.boolean().default(true), replaceDrafts: Joi.boolean().default(false),
  }),
}, async (req, res) => {
  const s = await loadSeason(req.params.id);
  const b = req.body;
  const teams = b.teamIds ? await col('franchises').find({ _id: { $in: b.teamIds }, seasonIds: s._id }) : await col('franchises').find({ seasonIds: s._id, status: { $ne: 'inactive' } }, { sort: { name: 1 } });
  if (b.teamIds && teams.length !== b.teamIds.length) throw E.badRequest('Every team must be entered in this season');
  if (teams.length < 2) throw E.unprocessable('At least two teams are needed');
  const venues = await col('venues').find({ _id: { $in: b.venueIds } });
  if (venues.length !== b.venueIds.length) throw E.badRequest('Every venue must exist');
  const order = b.teamIds || teams.map((t) => t._id);
  const legs = b.legs || (s.format && s.format.legs) || 1;
  const rounds = roundRobin(order, legs);
  const plan = []; let day = 0; let v = 0;
  rounds.forEach((games, ri) => {
    games.forEach((g, gi) => {
      const slot = gi % b.slotTimes.length;
      if (gi > 0 && slot === 0) day++;
      const date = addDays(b.startDate, day);
      plan.push({ round: ri + 1, teamAId: g[0], teamBId: g[1], venueId: b.venueIds[v++ % b.venueIds.length], startTime: new Date(`${date}T${b.slotTimes[slot]}:00+05:30`), localDate: date, localTime: b.slotTimes[slot] });
    });
    day += 1 + b.restDays;
  });
  const existing = await col('fixtures').find({ seasonId: s._id, stage: 'league', status: { $nin: ['cancelled'] } });
  const live = existing.filter((f) => f.status !== 'draft');
  const summary = { seasonId: s._id, teams: order.length, legs, rounds: rounds.length, matches: plan.length, firstDate: plan[0] && plan[0].localDate, lastDate: plan.length ? plan[plan.length - 1].localDate : null };
  if (b.dryRun) return res.json({ dryRun: true, ...summary, existingLeagueFixtures: existing.length, fixtures: plan });
  if (live.length) throw E.conflict('This season already has published league fixtures; edit them one by one instead', { count: live.length });
  if (existing.length && !b.replaceDrafts) throw E.conflict('Draft league fixtures already exist; send replaceDrafts true to replace them', { count: existing.length });
  if (existing.length) await col('fixtures').deleteMany({ seasonId: s._id, stage: 'league', status: 'draft' });
  const base = await col('fixtures').countDocuments({ seasonId: s._id });
  const docs = plan.map((p, i) => ({ _id: newId(), seasonId: s._id, matchNo: base + i + 1, stage: 'league', round: p.round, teamAId: p.teamAId, teamBId: p.teamBId, venueId: p.venueId, startTime: p.startTime, status: 'draft', officials: [], conflicts: [], generated: true, createdBy: req.user._id, createdAt: now() }));
  if (docs.length) await col('fixtures').insertMany(docs);
  await audit(req.user, 'fixtures.generate', 'season', s._id, { after: summary });
  res.status(201).json({ dryRun: false, ...summary, replaced: existing.length, fixtures: docs });
});

/* ---------------- Partner API keys ---------------- */
admin.post('/partner-keys', {
  summary: 'Issue a partner API key (shown once)', description: 'Only a SHA-256 hash is stored. Give the key to the partner securely; it cannot be shown again.',
  roles: ['admin'],
  body: Joi.object({ name: Joi.string().trim().min(2).max(100).required(), contactEmail: Joi.string().email(), scopes: Joi.array().items(Joi.string().valid(...SCOPES)).min(1).unique().required(), ratePerMinute: Joi.number().integer().min(1).max(6000).default(PER_MINUTE), expiresAt: Joi.date().iso().greater('now') }),
}, async (req, res) => {
  const { prefix, key } = generateKey();
  const doc = await col('partner_keys').insertOne({ _id: newId(), ...req.body, prefix, keyHash: hashKey(key), status: 'active', requestCount: 0, lastUsedAt: null, createdBy: req.user._id, createdAt: now() });
  await audit(req.user, 'partner_key.create', 'partner_key', doc._id, { after: pick(doc, ['name', 'scopes', 'prefix']) });
  const { keyHash, ...safe } = doc; // eslint-disable-line no-unused-vars
  res.status(201).json({ ...safe, apiKey: key });
});

admin.get('/partner-keys', { summary: 'List partner API keys (never the keys themselves)', roles: ['admin'], query: Joi.object({ status: Joi.string().valid('active', 'revoked'), ...S.paging }) }, async (req, res) => {
  const f = {}; if (req.query.status) f.status = req.query.status;
  const p = await paginate(col('partner_keys'), f, req.query, { createdAt: -1 });
  p.items = p.items.map(({ keyHash, ...k }) => k); // eslint-disable-line no-unused-vars
  res.json(p);
});

admin.post('/partner-keys/:id/revoke', { summary: 'Revoke a partner API key at once', roles: ['admin'], params: S.idParam, body: Joi.object({ reason: Joi.string().min(3).max(300).required() }) }, async (req, res) => {
  const k = await col('partner_keys').findOne({ _id: req.params.id });
  if (!k) throw E.notFound('API key');
  if (k.status === 'revoked') throw E.conflict('Key is already revoked');
  const after = await col('partner_keys').findOneAndUpdate({ _id: k._id }, { $set: { status: 'revoked', revokedAt: now(), revokedBy: req.user._id, revokeReason: req.body.reason } });
  await audit(req.user, 'partner_key.revoke', 'partner_key', k._id, { reason: req.body.reason });
  const { keyHash, ...safe } = after; // eslint-disable-line no-unused-vars
  res.json(safe);
});

/* ---------------- Partner read API ---------------- */
partner.get('/fixtures', {
  summary: 'Published fixtures and results for partners', apiKey: 'fixtures',
  query: Joi.object({ seasonId: S.id, status: Joi.string(), from: Joi.date().iso(), to: Joi.date().iso(), updatedSince: Joi.date().iso(), ...S.paging }),
}, async (req, res) => {
  const q = req.query; const f = { status: { $ne: 'draft' } };
  if (q.seasonId) f.seasonId = q.seasonId;
  if (q.status) f.status = q.status === 'draft' ? '__none__' : q.status;
  if (q.from || q.to) { f.startTime = {}; if (q.from) f.startTime.$gte = q.from; if (q.to) f.startTime.$lte = q.to; }
  const p = await paginate(col('fixtures'), f, q, { startTime: 1 });
  const teams = Object.fromEntries((await col('franchises').find({})).map((t) => [t._id, t.name]));
  p.items = p.items.map((x) => ({ ...pick(x, PUBLIC_FIXTURE), teamA: teams[x.teamAId] || null, teamB: teams[x.teamBId] || null }));
  res.json(p);
});

partner.get('/fixtures/:id/scorecard', { summary: 'Live or final scorecard for partners', apiKey: 'scores', params: S.idParam }, async (req, res) => {
  const f = await matches.loadFixture(req.params.id);
  if (f.status === 'draft') throw E.notFound('Fixture');
  res.json(await matches.scoreboard(f));
});

partner.get('/seasons/:id/standings', { summary: 'Points table for partners', apiKey: 'standings', params: S.idParam }, async (req, res) => {
  await loadSeason(req.params.id);
  res.json(await standings.table(req.params.id));
});

partner.get('/seasons/:id/player-stats', { summary: 'Season leaderboards for partners', apiKey: 'players', params: S.idParam, query: Joi.object({ limit: Joi.number().integer().min(1).max(50).default(10) }) }, async (req, res) => {
  await loadSeason(req.params.id);
  res.json(await standings.leaderboards(req.params.id, req.query.limit));
});

module.exports = { routers: [seasons.router, fx.router, admin.router, partner.router], roundRobin, scorecardLines };
