'use strict';
const Joi = require('joi');
const { col } = require('../db');
const { createRouter } = require('../lib/registry');
const { now, newId, nextRef, paginate, pick } = require('../lib/util');
const S = require('../lib/schemas');
const E = require('../lib/errors');
const { audit } = require('../lib/audit');
const { isAdmin } = require('../lib/auth');
const { loadFixture, assignedAs } = require('./matches');

const OFFICIAL_ROLES = ['umpire', 'scorer'];
const me = createRouter('/officials', 'Match Officials');
const fx = createRouter('/fixtures', 'Match Officials');
const admin = createRouter('/admin', 'Admin: Officials');

me.get('/assignments/me', { summary: 'My upcoming and past match assignments', roles: OFFICIAL_ROLES, query: Joi.object({ upcoming: Joi.boolean() }) }, async (req, res) => {
  const f = { 'officials.userId': req.user._id };
  if (req.query.upcoming === true) f.status = { $in: ['scheduled', 'confirmed', 'toss_pending', 'live', 'innings_break'] };
  const list = await col('fixtures').find(f, { sort: { startTime: 1 } });
  res.json({ items: list.map((x) => ({ ...pick(x, ['_id', 'matchNo', 'seasonId', 'teamAId', 'teamBId', 'venueId', 'startTime', 'reportingTime', 'status']), assignment: x.officials.find((o) => o.userId === req.user._id) })) });
});

me.post('/assignments/:fixtureId/acknowledge', { summary: 'Acknowledge an assignment', roles: OFFICIAL_ROLES, params: Joi.object({ fixtureId: S.id.required() }) }, async (req, res) => {
  const f = await loadFixture(req.params.fixtureId);
  const idx = (f.officials || []).findIndex((o) => o.userId === req.user._id);
  if (idx < 0) throw E.notFound('Assignment');
  await col('fixtures').updateOne({ _id: f._id }, { $set: { [`officials.${idx}.acknowledged`]: true, [`officials.${idx}.acknowledgedAt`]: now() } });
  res.json({ fixtureId: f._id, acknowledged: true });
});

me.post('/assignments/:fixtureId/checklist', {
  summary: 'Submit the pre-match checklist (ground, equipment, team sheets, weather)', roles: OFFICIAL_ROLES, params: Joi.object({ fixtureId: S.id.required() }),
  body: Joi.object({ groundFit: Joi.boolean().required(), equipmentOk: Joi.boolean().required(), teamSheetsChecked: Joi.boolean().required(), weather: Joi.string().max(200), notes: Joi.string().max(1000) }),
}, async (req, res) => {
  const f = await loadFixture(req.params.fixtureId);
  if (!assignedAs(req.user, f, ['on_field_umpire', 'third_umpire', 'referee', 'scorer'])) throw E.forbidden('You are not assigned to this fixture');
  const doc = await col('match_checklists').insertOne({ _id: newId(), fixtureId: f._id, userId: req.user._id, ...req.body, at: now() });
  res.status(201).json(doc);
});

me.put('/me/availability', {
  summary: 'Set the dates I am unavailable', roles: OFFICIAL_ROLES,
  body: Joi.object({ unavailableDates: Joi.array().items(Joi.string().pattern(/^\d{4}-\d{2}-\d{2}$/)).max(200).unique().required(), notes: Joi.string().max(300) }),
}, async (req, res) => {
  const doc = await col('official_availability').findOneAndUpdate({ userId: req.user._id }, { $set: { ...req.body, updatedAt: now() }, $setOnInsert: { _id: newId() } }, { upsert: true });
  res.json(doc);
});

me.get('/me/availability', { summary: 'My availability', roles: OFFICIAL_ROLES }, async (req, res) => {
  res.json((await col('official_availability').findOne({ userId: req.user._id })) || { userId: req.user._id, unavailableDates: [] });
});

me.post('/me/conflicts', {
  summary: 'Declare a conflict of interest with a team', roles: OFFICIAL_ROLES,
  body: Joi.object({ franchiseId: S.id.required(), relationship: Joi.string().max(300).required() }),
}, async (req, res) => {
  if (!(await col('franchises').findOne({ _id: req.body.franchiseId }))) throw E.badRequest('Unknown team');
  const doc = await col('official_conflicts').insertOne({ _id: newId(), userId: req.user._id, ...req.body, active: true, declaredAt: now() });
  await audit(req.user, 'official.conflict.declare', 'official_conflict', doc._id, { after: doc });
  res.status(201).json(doc);
});

me.get('/me/conflicts', { summary: 'My declared conflicts of interest', roles: OFFICIAL_ROLES }, async (req, res) => {
  res.json({ items: await col('official_conflicts').find({ userId: req.user._id }) });
});

me.get('/me/evaluations', { summary: 'My performance evaluations (shared ones only)', roles: OFFICIAL_ROLES }, async (req, res) => {
  const list = await col('official_evaluations').find({ officialId: req.user._id, sharedWithOfficial: true }, { sort: { createdAt: -1 } });
  res.json({ items: list.map((e) => pick(e, ['_id', 'fixtureId', 'scores', 'summary', 'createdAt'])) });
});

fx.post('/:id/incidents', {
  summary: 'File a match incident or misconduct report (assigned official)', auth: true, params: S.idParam,
  body: Joi.object({
    type: Joi.string().valid('code_of_conduct', 'injury', 'ground', 'security', 'spectator', 'equipment', 'other').required(), severity: Joi.string().valid('low', 'medium', 'high').default('medium'),
    involvedFranchiseId: S.id, involvedPlayerIds: Joi.array().items(S.id).max(22).default([]), description: Joi.string().max(4000).required(), over: Joi.string().max(10),
  }),
}, async (req, res) => {
  const f = await loadFixture(req.params.id);
  if (!isAdmin(req.user) && !assignedAs(req.user, f, ['on_field_umpire', 'third_umpire', 'referee', 'scorer'])) throw E.forbidden('Only assigned officials can file incident reports');
  const doc = await col('incidents').insertOne({ _id: newId(), ref: await nextRef('INC'), fixtureId: f._id, seasonId: f.seasonId, ...req.body, status: 'open', reportedBy: req.user._id, createdAt: now() });
  await audit(req.user, 'incident.file', 'incident', doc._id, { after: doc });
  res.status(201).json(doc);
});

admin.get('/incidents', { summary: 'Incident reports', roles: ['admin'], query: Joi.object({ fixtureId: S.id, status: Joi.string().valid('open', 'case_opened', 'closed'), ...S.paging }) }, async (req, res) => {
  const { page, limit, ...f } = req.query; // eslint-disable-line no-unused-vars
  res.json(await paginate(col('incidents'), f, req.query));
});

admin.get('/officials', { summary: 'Umpires and scorers with assignment counts', roles: ['admin'] }, async (req, res) => {
  const users = await col('users').find({ roles: { $in: OFFICIAL_ROLES }, status: 'active' });
  const items = [];
  for (const u of users) {
    const n = await col('fixtures').countDocuments({ 'officials.userId': u._id });
    const av = await col('official_availability').findOne({ userId: u._id });
    items.push({ _id: u._id, name: u.name, roles: u.roles.filter((r) => OFFICIAL_ROLES.includes(r)), assignments: n, unavailableDates: av ? av.unavailableDates : [] });
  }
  res.json({ items });
});

admin.post('/officials/:userId/evaluations', {
  summary: 'Record an evaluation of an official for a match', roles: ['admin'], params: Joi.object({ userId: S.id.required() }),
  body: Joi.object({
    fixtureId: S.id.required(), scores: Joi.object({ decisionAccuracy: Joi.number().min(1).max(5), matchManagement: Joi.number().min(1).max(5), communication: Joi.number().min(1).max(5), fitness: Joi.number().min(1).max(5) }).min(1).required(),
    summary: Joi.string().max(2000), sharedWithOfficial: Joi.boolean().default(true),
  }),
}, async (req, res) => {
  const f = await loadFixture(req.body.fixtureId);
  if (!(f.officials || []).some((o) => o.userId === req.params.userId)) throw E.badRequest('This official was not assigned to that fixture');
  const doc = await col('official_evaluations').insertOne({ _id: newId(), officialId: req.params.userId, ...req.body, evaluatedBy: req.user._id, createdAt: now() });
  await audit(req.user, 'official.evaluate', 'official_evaluation', doc._id, { after: doc });
  res.status(201).json(doc);
});

admin.get('/officials/:userId/evaluations', { summary: 'All evaluations for an official', roles: ['admin'], params: Joi.object({ userId: S.id.required() }) }, async (req, res) => {
  res.json({ items: await col('official_evaluations').find({ officialId: req.params.userId }, { sort: { createdAt: -1 } }) });
});

module.exports = { routers: [me.router, fx.router, admin.router] };
