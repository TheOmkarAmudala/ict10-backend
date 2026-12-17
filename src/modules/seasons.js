'use strict';
const Joi = require('joi');
const { col } = require('../db');
const { createRouter } = require('../lib/registry');
const { now, newId } = require('../lib/util');
const S = require('../lib/schemas');
const E = require('../lib/errors');
const { audit } = require('../lib/audit');
const { DEFAULT_RULES, rulesOf } = require('../services/cricket');

const pub = createRouter('', 'Seasons & Rules');
const admin = createRouter('/admin', 'Admin: Seasons, Rules & Venues');

const STATUSES = ['draft', 'registration_open', 'registration_closed', 'in_progress', 'completed', 'archived'];
const seasonBody = {
  name: Joi.string().max(120), code: Joi.string().uppercase().pattern(/^[A-Z0-9-]{2,20}$/),
  startDate: Joi.date().iso(), endDate: Joi.date().iso(), registrationOpens: Joi.date().iso(), registrationCloses: Joi.date().iso(),
  teamCount: Joi.number().integer().min(2).max(64), squadMin: Joi.number().integer().min(11).max(40), squadMax: Joi.number().integer().min(11).max(40),
  format: Joi.object({ type: Joi.string().valid('round_robin', 'groups', 'league'), stages: Joi.array().items(Joi.string().valid('league', 'qualifier', 'eliminator', 'semi_final', 'final', 'consolation')) }),
  paymentRequiredBeforeApproval: Joi.boolean(), status: Joi.string().valid(...STATUSES), eligibility: Joi.object({ minAge: Joi.number().integer().min(5).max(60), maxAge: Joi.number().integer().min(5).max(80), notes: Joi.string().max(1000) }),
};

async function activeRules(seasonId) {
  const season = await col('seasons').findOne({ _id: seasonId });
  if (!season) throw E.notFound('Season');
  const v = season.activeRuleVersionId ? await col('rule_versions').findOne({ _id: season.activeRuleVersionId }) : null;
  return { season, version: v, rules: rulesOf(v ? v.rules : null), approved: !!v };
}

pub.get('/seasons', { summary: 'List seasons', query: Joi.object({ status: Joi.string().valid(...STATUSES) }) }, async (req, res) => {
  const f = req.query.status ? { status: req.query.status } : { status: { $ne: 'draft' } };
  res.json({ items: await col('seasons').find(f, { sort: { startDate: -1 } }) });
});

pub.get('/seasons/:id', { summary: 'Season details', params: S.idParam }, async (req, res) => {
  const s = await col('seasons').findOne({ _id: req.params.id });
  if (!s) throw E.notFound('Season');
  res.json(s);
});

pub.get('/seasons/:id/rules', { summary: 'Active approved playing conditions and points rules for a season', params: S.idParam }, async (req, res) => {
  const { version, rules, approved } = await activeRules(req.params.id);
  res.json({ approved, version: version ? version.version : null, approvedAt: version ? version.approvedAt : null, rules, note: approved ? undefined : 'No rule version has been approved yet; defaults shown.' });
});

admin.post('/seasons', {
  summary: 'Create a season', roles: ['admin'],
  body: Joi.object({ ...seasonBody, name: seasonBody.name.required(), code: seasonBody.code.required(), startDate: seasonBody.startDate.required(), endDate: seasonBody.endDate.required() }),
}, async (req, res) => {
  const doc = await col('seasons').insertOne({ _id: newId(), status: 'draft', squadMin: 11, squadMax: 18, paymentRequiredBeforeApproval: false, ...req.body, createdAt: now(), createdBy: req.user._id });
  await audit(req.user, 'season.create', 'season', doc._id, { after: doc });
  res.status(201).json(doc);
});

admin.patch('/seasons/:id', { summary: 'Update a season', roles: ['admin'], params: S.idParam, body: Joi.object(seasonBody).min(1) }, async (req, res) => {
  const before = await col('seasons').findOne({ _id: req.params.id });
  if (!before) throw E.notFound('Season');
  const after = await col('seasons').findOneAndUpdate({ _id: req.params.id }, { $set: { ...req.body, updatedAt: now() } });
  await audit(req.user, 'season.update', 'season', after._id, { before, after });
  res.json(after);
});

const rulesSchema = Joi.object({
  oversPerInnings: Joi.number().integer().min(1).max(50), ballsPerOver: Joi.number().integer().valid(6),
  maxOversPerBowler: Joi.number().integer().min(1).max(10), playersPerSide: Joi.number().integer().min(2).max(11),
  noBallRuns: Joi.number().integer().min(1).max(2), wideRuns: Joi.number().integer().min(1).max(2),
  powerplayOvers: Joi.number().integer().min(0).max(10), superOverDecidesWin: Joi.boolean(),
  points: Joi.object({ win: Joi.number().min(0), tie: Joi.number().min(0), noResult: Joi.number().min(0), loss: Joi.number().min(0) }),
  appealWindowHours: Joi.number().integer().min(1).max(720), nrrFormula: Joi.string().max(500),
});

admin.get('/seasons/:id/rule-versions', { summary: 'List rule versions for a season', roles: ['admin'], params: S.idParam }, async (req, res) => {
  res.json({ items: await col('rule_versions').find({ seasonId: req.params.id }, { sort: { version: -1 } }) });
});

admin.post('/seasons/:id/rule-versions', {
  summary: 'Draft a new rule version (needs super admin approval before it applies)', roles: ['admin'], params: S.idParam,
  body: Joi.object({ rules: rulesSchema.required(), notes: Joi.string().max(2000) }),
}, async (req, res) => {
  const season = await col('seasons').findOne({ _id: req.params.id });
  if (!season) throw E.notFound('Season');
  const count = await col('rule_versions').countDocuments({ seasonId: season._id });
  const doc = await col('rule_versions').insertOne({
    _id: newId(), seasonId: season._id, version: count + 1, rules: { ...DEFAULT_RULES, ...req.body.rules, points: { ...DEFAULT_RULES.points, ...(req.body.rules.points || {}) } },
    notes: req.body.notes || null, status: 'draft', createdBy: req.user._id, createdAt: now(),
  });
  await audit(req.user, 'rules.draft', 'rule_version', doc._id, { after: doc });
  res.status(201).json(doc);
});

admin.post('/seasons/:id/rule-versions/:versionId/approve', {
  summary: 'Approve a rule version and make it active (super admin only)', roles: ['super_admin'],
  params: Joi.object({ id: S.id.required(), versionId: S.id.required() }),
}, async (req, res) => {
  const v = await col('rule_versions').findOne({ _id: req.params.versionId, seasonId: req.params.id });
  if (!v) throw E.notFound('Rule version');
  if (v.status !== 'draft') throw E.conflict(`Rule version is already ${v.status}`);
  await col('rule_versions').updateMany({ seasonId: v.seasonId, status: 'approved' }, { $set: { status: 'superseded' } });
  const after = await col('rule_versions').findOneAndUpdate({ _id: v._id }, { $set: { status: 'approved', approvedBy: req.user._id, approvedAt: now() } });
  await col('seasons').updateOne({ _id: v.seasonId }, { $set: { activeRuleVersionId: v._id } });
  await audit(req.user, 'rules.approve', 'rule_version', v._id, { before: v, after });
  res.json(after);
});

/* Venues */
const venueBody = { name: Joi.string().max(150), city: Joi.string().max(100), districtId: S.id, address: Joi.string().max(300), capacity: Joi.number().integer().min(0), floodlights: Joi.boolean(), active: Joi.boolean() };

pub.get('/venues', { summary: 'List venues' }, async (req, res) => {
  res.json({ items: await col('venues').find({ active: { $ne: false } }, { sort: { name: 1 } }) });
});

admin.post('/venues', { summary: 'Create a venue', roles: ['admin'], body: Joi.object({ ...venueBody, name: venueBody.name.required(), city: venueBody.city.required() }) }, async (req, res) => {
  const v = await col('venues').insertOne({ _id: newId(), active: true, ...req.body, createdAt: now() });
  await audit(req.user, 'venue.create', 'venue', v._id, { after: v });
  res.status(201).json(v);
});

admin.patch('/venues/:id', { summary: 'Update a venue', roles: ['admin'], params: S.idParam, body: Joi.object(venueBody).min(1) }, async (req, res) => {
  const v = await col('venues').findOneAndUpdate({ _id: req.params.id }, { $set: { ...req.body, updatedAt: now() } });
  if (!v) throw E.notFound('Venue');
  res.json(v);
});

module.exports = { routers: [pub.router, admin.router], activeRules };
