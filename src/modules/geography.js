'use strict';
const Joi = require('joi');
const { col } = require('../db');
const { createRouter } = require('../lib/registry');
const { now, newId, paginate } = require('../lib/util');
const S = require('../lib/schemas');
const E = require('../lib/errors');
const { audit } = require('../lib/audit');
const { resolveMapping } = require('../services/geo');

const pub = createRouter('/geo', 'Geography');
const admin = createRouter('/admin/geo', 'Admin: Geography & Mapping');
const code = Joi.string().uppercase().pattern(/^[A-Z0-9-]{2,20}$/);

pub.get('/states', { summary: 'List states' }, async (req, res) => {
  res.json({ items: await col('geo_states').find({}, { sort: { name: 1 } }) });
});

pub.get('/districts', { summary: 'List districts (optionally for one state)', query: Joi.object({ stateId: S.id }) }, async (req, res) => {
  res.json({ items: await col('geo_districts').find(req.query.stateId ? { stateId: req.query.stateId } : {}, { sort: { name: 1 } }) });
});

pub.get('/hubs', { summary: 'List regional hubs', query: Joi.object({ stateId: S.id }) }, async (req, res) => {
  res.json({ items: await col('geo_hubs').find(req.query.stateId ? { stateId: req.query.stateId } : {}, { sort: { name: 1 } }) });
});

pub.get('/resolve', {
  summary: 'Look up the hub and team mapped to a district for a season',
  description: 'Returns `mapped` with the reason, or `allocation_pending` when the district has no active mapping.',
  query: Joi.object({ seasonId: S.id.required(), districtId: S.id.required() }),
}, async (req, res) => {
  res.json(await resolveMapping(req.query.seasonId, req.query.districtId));
});

admin.post('/states', { summary: 'Create a state', roles: ['admin'], body: Joi.object({ name: Joi.string().max(100).required(), code: code.required() }) }, async (req, res) => {
  const s = await col('geo_states').insertOne({ _id: newId(), ...req.body, createdAt: now() });
  await audit(req.user, 'geo.state.create', 'geo_state', s._id, { after: s });
  res.status(201).json(s);
});

admin.post('/districts', {
  summary: 'Create a district', roles: ['admin'],
  body: Joi.object({ stateId: S.id.required(), name: Joi.string().max(100).required(), code: code.required() }),
}, async (req, res) => {
  if (!(await col('geo_states').findOne({ _id: req.body.stateId }))) throw E.badRequest('Unknown stateId');
  const d = await col('geo_districts').insertOne({ _id: newId(), ...req.body, createdAt: now() });
  await audit(req.user, 'geo.district.create', 'geo_district', d._id, { after: d });
  res.status(201).json(d);
});

admin.post('/districts/import', {
  summary: 'Bulk import or update districts for a state (matched by code)', roles: ['admin'],
  body: Joi.object({ stateId: S.id.required(), districts: Joi.array().items(Joi.object({ name: Joi.string().max(100).required(), code: code.required() })).min(1).max(500).required() }),
}, async (req, res) => {
  if (!(await col('geo_states').findOne({ _id: req.body.stateId }))) throw E.badRequest('Unknown stateId');
  let created = 0; let updated = 0;
  for (const d of req.body.districts) {
    const existing = await col('geo_districts').findOne({ code: d.code });
    if (existing) { await col('geo_districts').updateOne({ _id: existing._id }, { $set: { name: d.name, stateId: req.body.stateId, updatedAt: now() } }); updated++; } else { await col('geo_districts').insertOne({ _id: newId(), stateId: req.body.stateId, ...d, createdAt: now() }); created++; }
  }
  await audit(req.user, 'geo.district.import', 'geo_district', null, { after: { created, updated } });
  res.json({ created, updated });
});

admin.post('/hubs', {
  summary: 'Create a regional hub', roles: ['admin'],
  body: Joi.object({ name: Joi.string().max(100).required(), code: code.required(), stateId: S.id.required(), districtIds: Joi.array().items(S.id).default([]) }),
}, async (req, res) => {
  const h = await col('geo_hubs').insertOne({ _id: newId(), ...req.body, createdAt: now() });
  await audit(req.user, 'geo.hub.create', 'geo_hub', h._id, { after: h });
  res.status(201).json(h);
});

admin.get('/mappings', {
  summary: 'List district → hub → franchise mappings', roles: ['admin'],
  query: Joi.object({ seasonId: S.id, districtId: S.id, franchiseId: S.id, status: Joi.string().valid('pending_approval', 'approved', 'rejected'), ...S.paging }),
}, async (req, res) => {
  const { page, limit, ...f } = req.query; // eslint-disable-line no-unused-vars
  res.json(await paginate(col('territory_mappings'), f, req.query, { createdAt: -1 }));
});

admin.post('/mappings', {
  summary: 'Propose a territory mapping (a second admin approves it)', roles: ['admin'],
  body: Joi.object({
    seasonId: S.id.required(), districtId: S.id.required(), hubId: S.id.required(), franchiseId: S.id.required(),
    effectiveFrom: Joi.date().iso().required(), effectiveTo: Joi.date().iso().greater(Joi.ref('effectiveFrom')),
    priority: Joi.number().integer().min(1).max(100).default(1), reason: Joi.string().max(500).required(),
  }),
}, async (req, res) => {
  const b = req.body;
  const [season, district, hub, fr] = await Promise.all([
    col('seasons').findOne({ _id: b.seasonId }), col('geo_districts').findOne({ _id: b.districtId }),
    col('geo_hubs').findOne({ _id: b.hubId }), col('franchises').findOne({ _id: b.franchiseId }),
  ]);
  if (!season || !district || !hub || !fr) throw E.badRequest('seasonId, districtId, hubId and franchiseId must all exist');
  const m = await col('territory_mappings').insertOne({ _id: newId(), ...b, status: 'pending_approval', createdBy: req.user._id, createdAt: now() });
  await audit(req.user, 'geo.mapping.propose', 'territory_mapping', m._id, { after: m, reason: b.reason });
  res.status(201).json(m);
});

admin.post('/mappings/:id/decision', {
  summary: 'Approve or reject a proposed mapping',
  description: 'Maker-checker: the admin who proposed a mapping cannot approve it, unless they are a super admin.',
  roles: ['admin'], params: S.idParam,
  body: Joi.object({ decision: Joi.string().valid('approve', 'reject').required(), reason: Joi.string().max(500) }),
}, async (req, res) => {
  const m = await col('territory_mappings').findOne({ _id: req.params.id });
  if (!m) throw E.notFound('Mapping');
  if (m.status !== 'pending_approval') throw E.conflict(`Mapping is already ${m.status}`);
  if (m.createdBy === req.user._id && !req.user.roles.includes('super_admin')) throw E.forbidden('A different admin must approve this mapping');
  const status = req.body.decision === 'approve' ? 'approved' : 'rejected';
  const after = await col('territory_mappings').findOneAndUpdate({ _id: m._id }, { $set: { status, decidedBy: req.user._id, decidedAt: now(), decisionReason: req.body.reason || null } });
  await audit(req.user, `geo.mapping.${status}`, 'territory_mapping', m._id, { before: m, after, reason: req.body.reason });
  res.json(after);
});

admin.patch('/mappings/:id', {
  summary: 'End or re-prioritise an approved mapping', roles: ['admin'], params: S.idParam,
  body: Joi.object({ effectiveTo: Joi.date().iso(), priority: Joi.number().integer().min(1).max(100), reason: Joi.string().max(500).required() }).or('effectiveTo', 'priority'),
}, async (req, res) => {
  const before = await col('territory_mappings').findOne({ _id: req.params.id });
  if (!before) throw E.notFound('Mapping');
  const { reason, ...set } = req.body;
  const after = await col('territory_mappings').findOneAndUpdate({ _id: before._id }, { $set: { ...set, updatedAt: now(), changeReason: reason } });
  await audit(req.user, 'geo.mapping.update', 'territory_mapping', before._id, { before, after, reason });
  res.json(after);
});

module.exports = { routers: [pub.router, admin.router] };
