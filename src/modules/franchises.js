'use strict';
const Joi = require('joi');
const { col } = require('../db');
const { createRouter } = require('../lib/registry');
const { now, newId, paginate, pick } = require('../lib/util');
const S = require('../lib/schemas');
const E = require('../lib/errors');
const { audit } = require('../lib/audit');
const { assertFranchiseAccess, hasRole, isAdmin } = require('../lib/auth');
const { sendMessage } = require('../lib/notify');

const pub = createRouter('/franchises', 'Franchises (public)');
const admin = createRouter('/admin', 'Admin: Franchises & Squads');
const portal = createRouter('/franchise', 'Franchise Portal');
const medical = createRouter('/medical', 'Medical');

const socials = Joi.object({ instagram: Joi.string().uri(), youtube: Joi.string().uri(), x: Joi.string().uri(), facebook: Joi.string().uri() });
const frBody = {
  name: Joi.string().max(120), code: Joi.string().uppercase().pattern(/^[A-Z0-9-]{2,12}$/), region: Joi.string().max(120),
  logoUrl: Joi.string().uri(), primaryColour: Joi.string().pattern(/^#[0-9a-fA-F]{6}$/), socials, about: Joi.string().max(2000),
  seasonIds: Joi.array().items(S.id), status: Joi.string().valid('onboarding', 'active', 'inactive'),
};
const PUBLIC_FR = ['_id', 'name', 'code', 'region', 'logoUrl', 'primaryColour', 'socials', 'about', 'seasonIds', 'status'];

async function publicSquad(franchiseId, seasonId) {
  const f = { franchiseId, status: { $in: ['active', 'reserve'] } };
  if (seasonId) f.seasonId = seasonId;
  const roster = await col('rosters').find(f, { sort: { jerseyNumber: 1 } });
  const regs = await col('registrations').find({ _id: { $in: roster.map((x) => x.registrationId) } });
  const visible = new Set(regs.filter((g) => g.publicProfile).map((g) => g._id));
  return roster.filter((x) => visible.has(x.registrationId)).map((x) => pick(x, ['registrationId', 'name', 'playingRole', 'jerseyNumber', 'iconType', 'status']));
}

pub.get('', { summary: 'List franchises / teams', query: Joi.object({ seasonId: S.id }) }, async (req, res) => {
  const f = { status: { $ne: 'inactive' } };
  if (req.query.seasonId) f.seasonIds = req.query.seasonId;
  const items = await col('franchises').find(f, { sort: { name: 1 } });
  res.json({ items: items.map((x) => pick(x, PUBLIC_FR)) });
});

pub.get('/:id', { summary: 'Team page: profile, public squad, icon players and verified creators', params: S.idParam, query: Joi.object({ seasonId: S.id }) }, async (req, res) => {
  const fr = await col('franchises').findOne({ _id: req.params.id });
  if (!fr) throw E.notFound('Franchise');
  const creators = await col('creator_profiles').find({ franchiseId: fr._id, 'verification.status': 'verified', status: 'active' });
  res.json({
    ...pick(fr, PUBLIC_FR),
    squad: await publicSquad(fr._id, req.query.seasonId),
    creators: creators.map((c) => ({ ...pick(c, ['_id', 'name', 'role', 'region', 'categories', 'languages']), handles: c.handles.map((h) => pick(h, ['platform', 'handle', 'url', 'followers', 'asOf', 'source'])) })),
  });
});

/* ---- Admin ---- */
admin.post('/franchises', {
  summary: 'Create a franchise', roles: ['admin'],
  body: Joi.object({ ...frBody, name: frBody.name.required(), code: frBody.code.required() }),
}, async (req, res) => {
  const fr = await col('franchises').insertOne({ _id: newId(), status: 'onboarding', seasonIds: [], staff: [], ...req.body, createdAt: now() });
  await audit(req.user, 'franchise.create', 'franchise', fr._id, { after: fr });
  res.status(201).json(fr);
});

admin.patch('/franchises/:id', { summary: 'Update a franchise', roles: ['admin'], params: S.idParam, body: Joi.object(frBody).min(1) }, async (req, res) => {
  const before = await col('franchises').findOne({ _id: req.params.id });
  if (!before) throw E.notFound('Franchise');
  const after = await col('franchises').findOneAndUpdate({ _id: before._id }, { $set: { ...req.body, updatedAt: now() } });
  await audit(req.user, 'franchise.update', 'franchise', before._id, { before, after });
  res.json(after);
});

admin.post('/franchises/:id/staff', {
  summary: 'Assign a user to a franchise (owner, manager, coach, analyst, physio, media manager)', roles: ['admin'], params: S.idParam,
  body: Joi.object({
    userId: S.id.required(), staffRole: Joi.string().valid('franchise_owner', 'team_manager', 'coach', 'analyst', 'physio', 'media_manager', 'representative').required(),
    delegatedSquadRequests: Joi.boolean().default(false),
  }),
}, async (req, res) => {
  const fr = await col('franchises').findOne({ _id: req.params.id });
  if (!fr) throw E.notFound('Franchise');
  const user = await col('users').findOne({ _id: req.body.userId });
  if (!user) throw E.notFound('User');
  const accessRole = req.body.staffRole === 'franchise_owner' ? 'franchise_owner' : 'team_manager';
  const roles = Array.from(new Set([...user.roles, accessRole]));
  const franchiseIds = Array.from(new Set([...(user.franchiseIds || []), fr._id]));
  await col('users').updateOne({ _id: user._id }, { $set: { roles, franchiseIds, delegatedSquadRequests: req.body.delegatedSquadRequests } });
  const staff = (fr.staff || []).filter((s) => s.userId !== user._id).concat([{ userId: user._id, name: user.name, staffRole: req.body.staffRole, since: now() }]);
  const after = await col('franchises').findOneAndUpdate({ _id: fr._id }, { $set: { staff } });
  await audit(req.user, 'franchise.staff.assign', 'franchise', fr._id, { before: fr.staff, after: staff });
  res.json(after);
});

admin.get('/squad-requests', {
  summary: 'Squad change requests awaiting a decision', roles: ['admin'],
  query: Joi.object({ status: Joi.string().valid('pending', 'approved', 'rejected'), franchiseId: S.id, ...S.paging }),
}, async (req, res) => {
  const { page, limit, ...f } = req.query; // eslint-disable-line no-unused-vars
  res.json(await paginate(col('squad_requests'), f, req.query));
});

admin.post('/squad-requests/:id/decision', {
  summary: 'Approve or reject a squad change request', roles: ['admin'], params: S.idParam,
  body: Joi.object({ decision: Joi.string().valid('approve', 'reject').required(), reason: Joi.string().max(500) }),
}, async (req, res) => {
  const rq = await col('squad_requests').findOne({ _id: req.params.id });
  if (!rq) throw E.notFound('Squad request');
  if (rq.status !== 'pending') throw E.conflict(`Request is already ${rq.status}`);
  if (req.body.decision === 'approve') {
    const season = await col('seasons').findOne({ _id: rq.seasonId });
    if (rq.type === 'add' || rq.type === 'replace') {
      const active = await col('rosters').countDocuments({ franchiseId: rq.franchiseId, seasonId: rq.seasonId, status: { $in: ['active', 'reserve'] } });
      const leaving = rq.type === 'replace' ? 1 : 0;
      if (active - leaving + 1 > (season.squadMax || 18)) throw E.conflict(`Squad limit of ${season.squadMax} would be exceeded`);
      const elsewhere = await col('rosters').findOne({ registrationId: rq.registrationId, seasonId: rq.seasonId, status: { $in: ['active', 'reserve'] } });
      if (elsewhere) throw E.conflict('Player is already in a squad this season');
      const reg = await col('registrations').findOne({ _id: rq.registrationId });
      if (rq.type === 'replace') await col('rosters').updateOne({ registrationId: rq.replaceRegistrationId, franchiseId: rq.franchiseId, seasonId: rq.seasonId, status: { $in: ['active', 'reserve'] } }, { $set: { status: 'released', releasedAt: now() } });
      await col('rosters').insertOne({
        _id: newId(), seasonId: rq.seasonId, franchiseId: rq.franchiseId, registrationId: rq.registrationId, playerUserId: reg.userId,
        name: reg.profile.fullName, playingRole: reg.player ? reg.player.playingRole : null, jerseyNumber: rq.jerseyNumber || null,
        status: rq.listType === 'reserve' ? 'reserve' : 'active', iconType: rq.iconType || null, joinedAt: now(),
      });
      await col('registrations').updateOne({ _id: reg._id }, { $set: { 'status.sporting': rq.listType === 'reserve' ? 'reserve' : 'drafted', 'status.season': 'active', rosterFranchiseId: rq.franchiseId } });
      await sendMessage({ userId: reg.userId, subject: 'Squad update', body: 'You have been added to a team squad for this season.' });
    } else if (rq.type === 'remove') {
      await col('rosters').updateOne({ registrationId: rq.registrationId, franchiseId: rq.franchiseId, seasonId: rq.seasonId, status: { $in: ['active', 'reserve'] } }, { $set: { status: 'released', releasedAt: now() } });
      await col('registrations').updateOne({ _id: rq.registrationId }, { $set: { 'status.sporting': 'released' } });
    }
  }
  const status = req.body.decision === 'approve' ? 'approved' : 'rejected';
  const after = await col('squad_requests').findOneAndUpdate({ _id: rq._id }, { $set: { status, decidedBy: req.user._id, decidedAt: now(), decisionReason: req.body.reason || null } });
  await audit(req.user, `squad.request.${status}`, 'squad_request', rq._id, { before: rq, after, reason: req.body.reason });
  res.json(after);
});

/* ---- Franchise portal ---- */
const frParam = Joi.object({ franchiseId: S.id.required() });
const FR_ROLES = ['franchise_owner', 'team_manager', 'admin'];

portal.get('/:franchiseId/dashboard', {
  summary: 'Franchise dashboard: squad, limits, next match, table position, outstanding actions', roles: FR_ROLES, params: frParam,
  query: Joi.object({ seasonId: S.id.required() }),
}, async (req, res) => {
  const { franchiseId } = req.params; const { seasonId } = req.query;
  assertFranchiseAccess(req.user, franchiseId);
  const standings = require('../services/standings'); // eslint-disable-line global-require
  const [fr, season, squad, pendingRequests, unavailable, upcoming] = await Promise.all([
    col('franchises').findOne({ _id: franchiseId }), col('seasons').findOne({ _id: seasonId }),
    col('rosters').find({ franchiseId, seasonId, status: { $in: ['active', 'reserve'] } }),
    col('squad_requests').countDocuments({ franchiseId, seasonId, status: 'pending' }),
    col('availability').countDocuments({ franchiseId, seasonId, available: false }),
    col('fixtures').find({ seasonId, $or: [{ teamAId: franchiseId }, { teamBId: franchiseId }], status: { $in: ['scheduled', 'confirmed', 'toss_pending'] } }, { sort: { startTime: 1 }, limit: 1 }),
  ]);
  if (!fr || !season) throw E.notFound('Franchise or season');
  const table = await standings.table(seasonId);
  const row = table.rows.find((x) => x.franchiseId === franchiseId) || null;
  const nextMatch = upcoming[0] || null;
  let teamSheetDue = false;
  if (nextMatch) teamSheetDue = !(await col('team_sheets').findOne({ fixtureId: nextMatch._id, franchiseId }));
  res.json({
    franchise: pick(fr, PUBLIC_FR), staff: fr.staff || [], season: pick(season, ['_id', 'name', 'status']),
    squad: { size: squad.length, active: squad.filter((x) => x.status === 'active').length, reserve: squad.filter((x) => x.status === 'reserve').length, min: season.squadMin, max: season.squadMax },
    nextMatch, tablePosition: row,
    outstandingActions: { pendingSquadRequests: pendingRequests, unavailablePlayers: unavailable, teamSheetDue },
  });
});

portal.get('/:franchiseId/squad', {
  summary: 'Full squad with availability (no clinical notes)', roles: FR_ROLES, params: frParam, query: Joi.object({ seasonId: S.id.required() }),
}, async (req, res) => {
  assertFranchiseAccess(req.user, req.params.franchiseId);
  const roster = await col('rosters').find({ franchiseId: req.params.franchiseId, seasonId: req.query.seasonId }, { sort: { jerseyNumber: 1 } });
  const av = await col('availability').find({ franchiseId: req.params.franchiseId, seasonId: req.query.seasonId });
  const inj = await col('injuries').find({ franchiseId: req.params.franchiseId, seasonId: req.query.seasonId, status: { $ne: 'closed' } });
  const byReg = Object.fromEntries(av.map((a) => [a.registrationId, a]));
  const injByReg = Object.fromEntries(inj.map((i) => [i.registrationId, i]));
  res.json({
    items: roster.map((x) => ({
      ...x,
      availability: byReg[x.registrationId] ? pick(byReg[x.registrationId], ['available', 'reason', 'note', 'expectedReviewDate', 'updatedAt']) : { available: true },
      fitness: injByReg[x.registrationId] ? pick(injByReg[x.registrationId], ['fitnessClearance', 'returnToPlayStage', 'expectedReviewDate']) : null,
    })),
  });
});

portal.post('/:franchiseId/squad-requests', {
  summary: 'Propose adding, removing or replacing a player (league admin approves)', roles: FR_ROLES, params: frParam,
  body: Joi.object({
    seasonId: S.id.required(), type: Joi.string().valid('add', 'remove', 'replace').required(), registrationId: S.id.required(),
    replaceRegistrationId: S.id.when('type', { is: 'replace', then: Joi.required(), otherwise: Joi.forbidden() }),
    jerseyNumber: Joi.number().integer().min(0).max(999), listType: Joi.string().valid('main', 'reserve').default('main'),
    iconType: Joi.string().valid('icon_player', 'female_brand_icon'), reason: Joi.string().max(500).required(),
  }),
}, async (req, res) => {
  const { franchiseId } = req.params;
  assertFranchiseAccess(req.user, franchiseId);
  if (!isAdmin(req.user) && !hasRole(req.user, 'franchise_owner') && !req.user.delegatedSquadRequests) {
    throw E.forbidden('Team managers can propose squad changes only when the owner has delegated it');
  }
  const reg = await col('registrations').findOne({ _id: req.body.registrationId, seasonId: req.body.seasonId });
  if (!reg) throw E.badRequest('Registration not found for this season');
  if (reg.category !== 'player') throw E.badRequest('Only player registrations can join a squad');
  if (req.body.type !== 'remove' && reg.status.application !== 'approved') throw E.unprocessable('Player registration is not approved yet');
  const rq = await col('squad_requests').insertOne({ _id: newId(), franchiseId, ...req.body, status: 'pending', requestedBy: req.user._id, createdAt: now() });
  await audit(req.user, 'squad.request.create', 'squad_request', rq._id, { after: rq });
  res.status(201).json(rq);
});

portal.put('/:franchiseId/players/:registrationId/availability', {
  summary: 'Set a squad player\'s availability (no clinical details here)',
  description: 'A player with an open injury cannot be marked available until medical staff record fitness clearance.',
  roles: FR_ROLES, params: Joi.object({ franchiseId: S.id.required(), registrationId: S.id.required() }),
  body: Joi.object({
    seasonId: S.id.required(), available: Joi.boolean().required(), reason: Joi.string().valid('injury', 'personal', 'suspension', 'travel', 'other'),
    note: Joi.string().max(300), expectedReviewDate: Joi.date().iso(),
  }),
}, async (req, res) => {
  const { franchiseId, registrationId } = req.params;
  assertFranchiseAccess(req.user, franchiseId);
  const onRoster = await col('rosters').findOne({ franchiseId, registrationId, seasonId: req.body.seasonId, status: { $in: ['active', 'reserve'] } });
  if (!onRoster) throw E.notFound('Player in this squad');
  if (req.body.available) {
    const open = await col('injuries').findOne({ registrationId, seasonId: req.body.seasonId, fitnessClearance: { $ne: 'cleared' }, status: { $ne: 'closed' } });
    if (open) throw E.conflict('Medical clearance is needed before this player can be marked available');
  }
  const doc = await col('availability').findOneAndUpdate({ registrationId, seasonId: req.body.seasonId }, {
    $set: { franchiseId, ...req.body, updatedBy: req.user._id, updatedAt: now() },
  }, { upsert: true });
  await audit(req.user, 'availability.update', 'availability', doc._id, { after: doc });
  res.json(doc);
});

/* ---- Medical (restricted) ---- */
const injuryBody = {
  injuryDate: Joi.date().iso(), bodyArea: Joi.string().max(100), clinicalNotes: Joi.string().max(5000),
  fitnessClearance: Joi.string().valid('pending', 'cleared', 'not_cleared'), returnToPlayStage: Joi.number().integer().min(0).max(6),
  expectedReviewDate: Joi.date().iso(), status: Joi.string().valid('active', 'recovering', 'closed'),
};

medical.post('/injuries', {
  summary: 'Record an injury (medical staff only); marks the player unavailable', roles: ['medical'],
  body: Joi.object({ registrationId: S.id.required(), seasonId: S.id.required(), ...injuryBody, injuryDate: injuryBody.injuryDate.required() }),
}, async (req, res) => {
  const roster = await col('rosters').findOne({ registrationId: req.body.registrationId, seasonId: req.body.seasonId, status: { $in: ['active', 'reserve'] } });
  if (!roster) throw E.badRequest('Player is not in a squad this season');
  const inj = await col('injuries').insertOne({ _id: newId(), franchiseId: roster.franchiseId, fitnessClearance: 'pending', returnToPlayStage: 0, status: 'active', ...req.body, createdBy: req.user._id, createdAt: now() });
  await col('availability').findOneAndUpdate({ registrationId: inj.registrationId, seasonId: inj.seasonId }, {
    $set: { franchiseId: roster.franchiseId, available: false, reason: 'injury', expectedReviewDate: inj.expectedReviewDate || null, updatedBy: req.user._id, updatedAt: now() },
  }, { upsert: true });
  await audit(req.user, 'injury.create', 'injury', inj._id, { after: { ...inj, clinicalNotes: '[restricted]' } });
  res.status(201).json(inj);
});

medical.get('/injuries', {
  summary: 'List injury records with clinical notes (medical staff only)', roles: ['medical'],
  query: Joi.object({ franchiseId: S.id, seasonId: S.id, status: Joi.string().valid('active', 'recovering', 'closed'), ...S.paging }),
}, async (req, res) => {
  const { page, limit, ...f } = req.query; // eslint-disable-line no-unused-vars
  res.json(await paginate(col('injuries'), f, req.query));
});

medical.patch('/injuries/:id', {
  summary: 'Update an injury and fitness clearance (clearance makes the player available again)', roles: ['medical'], params: S.idParam,
  body: Joi.object(injuryBody).min(1),
}, async (req, res) => {
  const before = await col('injuries').findOne({ _id: req.params.id });
  if (!before) throw E.notFound('Injury');
  const after = await col('injuries').findOneAndUpdate({ _id: before._id }, { $set: { ...req.body, updatedBy: req.user._id, updatedAt: now() } });
  if (req.body.fitnessClearance === 'cleared') {
    await col('availability').updateOne({ registrationId: after.registrationId, seasonId: after.seasonId }, { $set: { available: true, reason: null, updatedBy: req.user._id, updatedAt: now() } });
  }
  await audit(req.user, 'injury.update', 'injury', before._id, { before: { ...before, clinicalNotes: '[restricted]' }, after: { ...after, clinicalNotes: '[restricted]' } });
  res.json(after);
});

module.exports = { routers: [pub.router, admin.router, portal.router, medical.router] };
