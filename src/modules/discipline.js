'use strict';
const Joi = require('joi');
const { col } = require('../db');
const { createRouter } = require('../lib/registry');
const { now, newId, nextRef, paginate, pick } = require('../lib/util');
const S = require('../lib/schemas');
const E = require('../lib/errors');
const { audit } = require('../lib/audit');
const { isAdmin, hasRole } = require('../lib/auth');
const { sendMessage } = require('../lib/notify');
const standings = require('../services/standings');

const cases = createRouter('/cases', 'Appeals, Petitions & Complaints');
const adminCases = createRouter('/admin/cases', 'Appeals, Petitions & Complaints');
const admin = createRouter('/admin', 'Admin: Discipline');
const pub = createRouter('/decisions', 'Appeals, Petitions & Complaints');

const SUBJECTS = ['player', 'official', 'team_staff', 'franchise'];
const ACTIONS = ['warning', 'reprimand', 'fine', 'suspension', 'points_deduction', 'ban'];

async function loadCase(id, user) {
  const c = await col('cases').findOne({ _id: id });
  const can = c && (c.submittedBy === user._id || hasRole(user, 'super_admin') || c.assigneeId === user._id || (!c.confidential && isAdmin(user)));
  if (!can) throw E.notFound('Case');
  return c;
}

const assertReviewer = (user, c) => {
  if (c.assigneeId !== user._id && !hasRole(user, 'super_admin')) throw E.forbidden('Only the assigned reviewer manages hearings');
};

/* ---------------- Hearings ---------------- */
adminCases.post('/:id/hearings', {
  summary: 'Schedule a hearing for a case and notify the parties (assigned reviewer)', roles: ['admin'], params: S.idParam,
  body: Joi.object({
    scheduledAt: Joi.date().iso().greater('now').required(), durationMinutes: Joi.number().integer().min(10).max(480).default(30),
    mode: Joi.string().valid('in_person', 'video').required(), location: Joi.string().max(300).when('mode', { is: 'in_person', then: Joi.required() }),
    meetingLink: Joi.string().uri({ scheme: ['https'] }).when('mode', { is: 'video', then: Joi.required() }),
    participantIds: Joi.array().items(S.id).max(20).unique().default([]), agenda: Joi.string().max(2000),
  }),
}, async (req, res) => {
  const c = await loadCase(req.params.id, req.user);
  assertReviewer(req.user, c);
  if (!['assigned', 'evidence_requested', 'under_review'].includes(c.status)) throw E.conflict(`A hearing cannot be scheduled while the case is ${c.status}`);
  const users = await col('users').countDocuments({ _id: { $in: req.body.participantIds } });
  if (users !== req.body.participantIds.length) throw E.badRequest('Every participant must be a registered user');
  const start = new Date(req.body.scheduledAt); const end = new Date(+start + req.body.durationMinutes * 60000);
  const clash = (await col('case_hearings').find({ convenorId: req.user._id, status: 'scheduled' })).find((x) => new Date(x.scheduledAt) < end && new Date(+new Date(x.scheduledAt) + x.durationMinutes * 60000) > start);
  if (clash) throw E.conflict('You already have a hearing at that time', { hearingId: clash._id });
  const doc = await col('case_hearings').insertOne({ _id: newId(), caseId: c._id, caseNo: c.caseNo, ...req.body, convenorId: req.user._id, status: 'scheduled', createdAt: now() });
  await col('cases').updateOne({ _id: c._id }, { $set: { hearingAt: req.body.scheduledAt }, $push: { history: { at: now(), from: c.status, to: c.status, by: req.user._id, note: 'Hearing scheduled' } } });
  for (const uid of new Set([c.submittedBy, ...req.body.participantIds])) {
    // eslint-disable-next-line no-await-in-loop
    await sendMessage({ userId: uid, subject: `Hearing for case ${c.caseNo}`, body: `A ${req.body.mode === 'video' ? 'video' : 'in-person'} hearing is set for ${start.toISOString()}.`, category: 'transactional' });
  }
  await audit(req.user, 'case.hearing.schedule', 'case', c._id, { after: pick(doc, ['_id', 'scheduledAt', 'mode']) });
  res.status(201).json(doc);
});

cases.get('/:id/hearings', { summary: 'Hearings for a case (parties see times and links, not internal minutes)', auth: true, params: S.idParam }, async (req, res) => {
  const c = await loadCase(req.params.id, req.user);
  const staff = c.assigneeId === req.user._id || hasRole(req.user, 'super_admin') || isAdmin(req.user);
  const list = await col('case_hearings').find({ caseId: c._id }, { sort: { scheduledAt: 1 } });
  res.json({ items: list.map((x) => (staff ? x : pick(x, ['_id', 'scheduledAt', 'durationMinutes', 'mode', 'location', 'meetingLink', 'status', 'agenda', 'outcomeSummary']))) });
});

adminCases.post('/:id/hearings/:hearingId/record', {
  summary: 'Record what happened at a hearing (held, adjourned or cancelled)', roles: ['admin'], params: Joi.object({ id: S.id.required(), hearingId: S.id.required() }),
  body: Joi.object({
    status: Joi.string().valid('held', 'adjourned', 'cancelled').required(), attendeeIds: Joi.array().items(S.id).max(30).default([]),
    minutes: Joi.string().max(20000).when('status', { is: 'held', then: Joi.required() }), outcomeSummary: Joi.string().max(1000), reason: Joi.string().max(500).when('status', { not: 'held', then: Joi.required() }),
  }),
}, async (req, res) => {
  const c = await loadCase(req.params.id, req.user);
  assertReviewer(req.user, c);
  const hrg = await col('case_hearings').findOne({ _id: req.params.hearingId, caseId: c._id });
  if (!hrg) throw E.notFound('Hearing');
  if (hrg.status !== 'scheduled') throw E.conflict(`This hearing is already ${hrg.status}`);
  if (req.body.status === 'held' && new Date(hrg.scheduledAt) > new Date()) throw E.unprocessable('A hearing can be recorded as held only after it starts');
  const after = await col('case_hearings').findOneAndUpdate({ _id: hrg._id }, { $set: { ...req.body, recordedBy: req.user._id, recordedAt: now() } });
  await audit(req.user, `case.hearing.${req.body.status}`, 'case', c._id, { after: { hearingId: hrg._id }, reason: req.body.reason });
  res.json(after);
});

/* ---------------- Disciplinary actions (maker-checker) ---------------- */
async function subjectExists(type, id) {
  if (type === 'player') return col('registrations').findOne({ _id: id });
  if (type === 'franchise') return col('franchises').findOne({ _id: id });
  return col('users').findOne({ _id: id });
}

admin.post('/disciplinary-actions', {
  summary: 'Propose a sanction (warning, fine, suspension, points deduction, ban); a second admin approves it',
  roles: ['admin'],
  body: Joi.object({
    subjectType: Joi.string().valid(...SUBJECTS).required(), subjectId: S.id.required(), seasonId: S.id.required(), caseId: S.id, fixtureId: S.id,
    action: Joi.string().valid(...ACTIONS).required(), reason: Joi.string().min(10).max(4000).required(), code: Joi.string().max(40).description('Code of conduct clause'),
    finePaise: S.paise.min(1).when('action', { is: 'fine', then: Joi.required(), otherwise: Joi.forbidden() }),
    matches: Joi.number().integer().min(1).max(50).when('action', { is: 'suspension', then: Joi.optional(), otherwise: Joi.forbidden() }),
    from: Joi.date().iso().when('action', { is: Joi.valid('suspension', 'ban'), then: Joi.required() }), until: Joi.date().iso().greater(Joi.ref('from')),
    points: Joi.number().integer().min(1).max(20).when('action', { is: 'points_deduction', then: Joi.required(), otherwise: Joi.forbidden() }),
    publicSummary: Joi.string().max(500), confidential: Joi.boolean().default(false),
  }).custom((v, h) => (v.action === 'points_deduction' && v.subjectType !== 'franchise' ? h.message('Points deductions apply to franchises') : v)),
}, async (req, res) => {
  const b = req.body;
  if (!(await subjectExists(b.subjectType, b.subjectId))) throw E.badRequest(`Unknown ${b.subjectType}`);
  if (b.caseId && !(await col('cases').findOne({ _id: b.caseId }))) throw E.badRequest('Unknown case');
  if (b.action === 'suspension' && !b.until && !b.matches) throw E.badRequest('Give an end date or a number of matches for a suspension');
  const doc = await col('disciplinary_actions').insertOne({ _id: newId(), ref: await nextRef('DA', 'disciplinary'), ...b, status: 'pending_approval', requestedBy: req.user._id, createdAt: now() });
  await audit(req.user, 'discipline.propose', 'disciplinary_action', doc._id, { after: doc });
  res.status(201).json(doc);
});

admin.get('/disciplinary-actions', {
  summary: 'Disciplinary register', roles: ['admin'],
  query: Joi.object({ status: Joi.string().valid('pending_approval', 'active', 'rejected', 'revoked', 'expired'), subjectType: Joi.string().valid(...SUBJECTS), subjectId: S.id, seasonId: S.id, ...S.paging }),
}, async (req, res) => {
  const f = {};
  for (const k of ['subjectType', 'subjectId', 'seasonId']) if (req.query[k]) f[k] = req.query[k];
  if (req.query.status === 'expired') { f.status = 'active'; f.until = { $lt: new Date() }; } else if (req.query.status) f.status = req.query.status;
  res.json(await paginate(col('disciplinary_actions'), f, req.query, { createdAt: -1 }));
});

async function notifySubject(d, text) {
  let userId = d.subjectId;
  if (d.subjectType === 'player') { const r = await col('registrations').findOne({ _id: d.subjectId }); userId = r && r.userId; }
  if (d.subjectType === 'franchise') { const f = await col('franchises').findOne({ _id: d.subjectId }); const o = f && (f.staff || []).find((x) => x.staffRole === 'franchise_owner'); userId = o && o.userId; }
  if (userId) await sendMessage({ userId, subject: `Disciplinary notice ${d.ref}`, body: text, category: 'transactional' });
}

admin.post('/disciplinary-actions/:id/decision', {
  summary: 'Approve or reject a proposed sanction (a different admin)', roles: ['admin'], params: S.idParam,
  body: Joi.object({ decision: Joi.string().valid('approve', 'reject').required(), reason: Joi.string().max(500) }),
}, async (req, res) => {
  const d = await col('disciplinary_actions').findOne({ _id: req.params.id });
  if (!d) throw E.notFound('Disciplinary action');
  if (d.status !== 'pending_approval') throw E.conflict(`This is ${d.status}`);
  if (d.requestedBy === req.user._id) throw E.forbidden('A different admin must approve this');
  const approve = req.body.decision === 'approve';
  const after = await col('disciplinary_actions').findOneAndUpdate({ _id: d._id }, { $set: { status: approve ? 'active' : 'rejected', decidedBy: req.user._id, decidedAt: now(), decisionReason: req.body.reason || null, ...(approve && d.action === 'suspension' && d.matches ? { matchesRemaining: d.matches } : {}) } });
  if (approve) await notifySubject(d, `A ${d.action.replace(/_/g, ' ')} has been issued: ${d.reason}`);
  await audit(req.user, `discipline.${req.body.decision}`, 'disciplinary_action', d._id, { before: d.status, after: after.status, reason: req.body.reason });
  res.json(after);
});

admin.post('/disciplinary-actions/:id/revoke', {
  summary: 'Revoke or reduce an active sanction (for example after a successful appeal)', roles: ['admin'], params: S.idParam,
  body: Joi.object({ reason: Joi.string().min(5).max(500).required(), appealCaseId: S.id }),
}, async (req, res) => {
  const d = await col('disciplinary_actions').findOne({ _id: req.params.id });
  if (!d) throw E.notFound('Disciplinary action');
  if (d.status !== 'active') throw E.conflict(`Only active sanctions can be revoked; this one is ${d.status}`);
  const after = await col('disciplinary_actions').findOneAndUpdate({ _id: d._id }, { $set: { status: 'revoked', revokedBy: req.user._id, revokedAt: now(), revokeReason: req.body.reason, appealCaseId: req.body.appealCaseId || null } });
  await notifySubject(d, `Your ${d.action.replace(/_/g, ' ')} (${d.ref}) has been revoked: ${req.body.reason}`);
  await audit(req.user, 'discipline.revoke', 'disciplinary_action', d._id, { reason: req.body.reason });
  res.json(after);
});

/** Is the subject barred from playing or officiating at a given time? */
async function activeBars(subjectType, subjectId, at) {
  const list = await col('disciplinary_actions').find({ subjectType, subjectId, status: 'active', action: { $in: ['suspension', 'ban'] } });
  return list.filter((d) => {
    if (d.from && new Date(d.from) > at) return false;
    if (d.until) return new Date(d.until) > at;
    if (d.matchesRemaining !== undefined) return d.matchesRemaining > 0;
    return true;
  });
}

admin.get('/eligibility/:subjectType/:subjectId', {
  summary: 'Check whether a player, official or staff member is barred by a sanction on a date or for a fixture', roles: ['admin', 'franchise_owner', 'team_manager'],
  params: Joi.object({ subjectType: Joi.string().valid('player', 'official', 'team_staff').required(), subjectId: S.id.required() }),
  query: Joi.object({ at: Joi.date().iso(), fixtureId: S.id }),
}, async (req, res) => {
  let at = req.query.at || new Date();
  if (req.query.fixtureId) {
    const f = await col('fixtures').findOne({ _id: req.query.fixtureId });
    if (!f) throw E.notFound('Fixture');
    at = new Date(f.startTime);
  }
  const bars = await activeBars(req.params.subjectType, req.params.subjectId, at);
  res.json({ eligible: bars.length === 0, at, sanctions: bars.map((d) => pick(d, ['_id', 'ref', 'action', 'from', 'until', 'matchesRemaining', 'reason'])) });
});

pub.get('/sanctions', {
  summary: 'Public register of approved sanctions (players shown by name only with a public profile)', query: Joi.object({ seasonId: S.id, ...S.paging }),
}, async (req, res) => {
  const f = { status: { $in: ['active', 'revoked'] }, confidential: false };
  if (req.query.seasonId) f.seasonId = req.query.seasonId;
  const p = await paginate(col('disciplinary_actions'), f, req.query, { decidedAt: -1 });
  const names = await standings.displayNames(p.items.filter((d) => d.subjectType === 'player').map((d) => d.subjectId));
  const teams = Object.fromEntries((await col('franchises').find({ _id: { $in: p.items.filter((d) => d.subjectType === 'franchise').map((d) => d.subjectId) } })).map((t) => [t._id, t.name]));
  p.items = p.items.map((d) => ({
    ref: d.ref, subjectType: d.subjectType, subject: d.subjectType === 'player' ? names[d.subjectId] || null : d.subjectType === 'franchise' ? teams[d.subjectId] || null : 'Match official or staff',
    action: d.action, matches: d.matches || null, points: d.points || null, from: d.from || null, until: d.until || null, summary: d.publicSummary || null, status: d.status, decidedAt: d.decidedAt,
  }));
  res.json(p);
});

module.exports = { routers: [cases.router, adminCases.router, admin.router, pub.router], activeBars };
