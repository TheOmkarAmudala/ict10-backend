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

const r = createRouter('/cases', 'Appeals, Petitions & Complaints');
const pub = createRouter('/decisions', 'Appeals, Petitions & Complaints');
const admin = createRouter('/admin/cases', 'Appeals, Petitions & Complaints');

const CASE_TYPES = ['score_correction', 'player_eligibility', 'roster_dispute', 'umpire_complaint', 'disciplinary_appeal', 'sponsor_complaint', 'payment_kit_complaint', 'general_grievance'];
const FLOW = {
  submitted: ['acknowledged', 'closed'], acknowledged: ['assigned'], assigned: ['evidence_requested', 'under_review'], evidence_requested: ['under_review'],
  under_review: ['evidence_requested'], decision_drafted: ['under_review'], decision_approved: [], communicated: ['closed', 'escalated'], escalated: [], closed: [],
};

function canView(user, c) {
  if (c.submittedBy === user._id) return true;
  if (hasRole(user, 'super_admin')) return true;
  if (c.confidential) return c.assigneeId === user._id;
  return isAdmin(user) || c.assigneeId === user._id;
}

function view(user, c) {
  const staff = isAdmin(user) || c.assigneeId === user._id;
  const out = { ...c, comments: (c.comments || []).filter((m) => staff || !m.internal) };
  if (!staff) { delete out.internalNotes; delete out.conflictChecks; if (c.decisionDraft && c.status !== 'communicated' && c.status !== 'closed' && c.status !== 'escalated') delete out.decisionDraft; }
  return out;
}

async function load(id, user) {
  const c = await col('cases').findOne({ _id: id });
  if (!c || !canView(user, c)) throw E.notFound('Case');
  return c;
}

async function windowCheck(type, fixtureId, seasonId) {
  if (!fixtureId || !['score_correction', 'disciplinary_appeal'].includes(type)) return null;
  const f = await col('fixtures').findOne({ _id: fixtureId });
  if (!f) throw E.badRequest('Unknown fixture');
  const { rules } = await standings.rulesFor(seasonId || f.seasonId);
  const from = f.finalisedAt || f.completedAt;
  if (from) {
    const deadline = new Date(new Date(from).getTime() + rules.appealWindowHours * 3600000);
    if (new Date() > deadline) throw E.unprocessable(`The filing window for this match closed at ${deadline.toISOString()} (${rules.appealWindowHours} hours under the season rules)`);
    return deadline;
  }
  return null;
}

r.post('', {
  summary: 'File a petition, appeal or complaint', auth: true,
  body: Joi.object({
    type: Joi.string().valid(...CASE_TYPES).required(), seasonId: S.id, fixtureId: S.id, franchiseId: S.id, againstUserId: S.id, orderId: S.id, campaignId: S.id,
    title: Joi.string().max(200).required(), description: Joi.string().max(8000).required(), requestedRemedy: Joi.string().max(2000).required(),
    evidenceAssetIds: Joi.array().items(S.id).max(20).default([]), confidential: Joi.boolean().default(false),
  }),
}, async (req, res) => {
  const b = req.body;
  if (b.evidenceAssetIds.length) {
    const n = await col('media_assets').countDocuments({ _id: { $in: b.evidenceAssetIds }, uploadedBy: req.user._id });
    if (n !== b.evidenceAssetIds.length) throw E.badRequest('Evidence must be files you uploaded');
  }
  const deadline = await windowCheck(b.type, b.fixtureId, b.seasonId);
  const doc = await col('cases').insertOne({
    _id: newId(), caseNo: await nextRef('CASE'), ...b, status: 'submitted', submittedBy: req.user._id, submittedAt: now(), filingDeadline: deadline,
    assigneeId: null, comments: [], decisions: [], history: [{ at: now(), to: 'submitted', by: req.user._id }],
  });
  await audit(req.user, 'case.submit', 'case', doc._id, { after: pick(doc, ['caseNo', 'type', 'confidential']) });
  await sendMessage({ userId: req.user._id, subject: `Case ${doc.caseNo} received`, body: `We have received your ${b.type.replace(/_/g, ' ')}. Your case ID is ${doc.caseNo}.`, category: 'transactional' });
  res.status(201).json(doc);
});

r.get('/me', { summary: 'Cases I filed', auth: true }, async (req, res) => {
  const list = await col('cases').find({ submittedBy: req.user._id }, { sort: { submittedAt: -1 } });
  res.json({ items: list.map((c) => view(req.user, c)) });
});

r.get('/:id', { summary: 'Case details (confidential cases: submitter, assigned reviewer and super admin only)', auth: true, params: S.idParam }, async (req, res) => {
  res.json(view(req.user, await load(req.params.id, req.user)));
});

r.post('/:id/comments', {
  summary: 'Add a message or evidence to a case', auth: true, params: S.idParam,
  body: Joi.object({ body: Joi.string().max(4000).required(), internal: Joi.boolean().default(false), evidenceAssetIds: Joi.array().items(S.id).max(10).default([]) }),
}, async (req, res) => {
  const c = await load(req.params.id, req.user);
  if (['closed'].includes(c.status)) throw E.conflict('Case is closed');
  const staff = isAdmin(req.user) || c.assigneeId === req.user._id;
  if (req.body.internal && !staff) throw E.forbidden('Only reviewers can add internal notes');
  const entry = { _id: newId(), ...req.body, by: req.user._id, at: now() };
  const set = {};
  if (!staff && c.status === 'evidence_requested') { set.status = 'under_review'; }
  await col('cases').updateOne({ _id: c._id }, { $push: { comments: entry, ...(set.status ? { history: { at: now(), from: c.status, to: 'under_review', by: req.user._id, note: 'evidence supplied' } } : {}) }, ...(set.status ? { $set: set } : {}) });
  res.status(201).json(entry);
});

r.post('/:id/appeal', {
  summary: 'Appeal a communicated decision (within the season appeal window)', auth: true, params: S.idParam,
  body: Joi.object({ grounds: Joi.string().max(8000).required(), requestedRemedy: Joi.string().max(2000).required() }),
}, async (req, res) => {
  const c = await load(req.params.id, req.user);
  if (c.submittedBy !== req.user._id && c.againstUserId !== req.user._id) throw E.forbidden('Only a party to the case can appeal');
  if (c.status !== 'communicated') throw E.conflict('Only a communicated decision can be appealed');
  const { rules } = await standings.rulesFor(c.seasonId);
  const deadline = new Date(new Date(c.communicatedAt).getTime() + rules.appealWindowHours * 3600000);
  if (new Date() > deadline) throw E.unprocessable(`The appeal window closed at ${deadline.toISOString()}`);
  const appeal = await col('cases').insertOne({
    _id: newId(), caseNo: await nextRef('CASE'), type: 'disciplinary_appeal', parentCaseId: c._id, seasonId: c.seasonId || null, fixtureId: c.fixtureId || null,
    title: `Appeal of ${c.caseNo}`, description: req.body.grounds, requestedRemedy: req.body.requestedRemedy, confidential: c.confidential, evidenceAssetIds: [],
    status: 'submitted', submittedBy: req.user._id, submittedAt: now(), assigneeId: null, comments: [], decisions: [], history: [{ at: now(), to: 'submitted', by: req.user._id }],
  });
  await col('cases').updateOne({ _id: c._id }, { $set: { status: 'escalated', appealCaseId: appeal._id }, $push: { history: { at: now(), from: c.status, to: 'escalated', by: req.user._id } } });
  await audit(req.user, 'case.appeal', 'case', appeal._id, { after: { parent: c.caseNo } });
  res.status(201).json(appeal);
});

pub.get('', { summary: 'Published decisions (non-confidential summaries approved for release)', query: Joi.object({ seasonId: S.id, ...S.paging }) }, async (req, res) => {
  const f = { 'publicDecision.published': true };
  if (req.query.seasonId) f.seasonId = req.query.seasonId;
  const p = await paginate(col('cases'), f, req.query, { communicatedAt: -1 });
  p.items = p.items.map((c) => ({ caseNo: c.caseNo, type: c.type, seasonId: c.seasonId, fixtureId: c.fixtureId, outcome: c.publicDecision.outcome, summary: c.publicDecision.summary, decidedAt: c.communicatedAt }));
  res.json(p);
});

/* ---------------- Reviewers ---------------- */
admin.get('', {
  summary: 'Case queue (confidential cases show only to their reviewer and super admin)', roles: ['admin'],
  query: Joi.object({ status: Joi.string(), type: Joi.string().valid(...CASE_TYPES), overdue: Joi.boolean(), ...S.paging }),
}, async (req, res) => {
  const f = {};
  if (req.query.status) f.status = req.query.status;
  if (req.query.type) f.type = req.query.type;
  if (!hasRole(req.user, 'super_admin')) f.$or = [{ confidential: false }, { assigneeId: req.user._id }];
  const p = await paginate(col('cases'), f, req.query, { submittedAt: 1 });
  const ackHours = 48;
  p.items = p.items.map((c) => ({ ...pick(c, ['_id', 'caseNo', 'type', 'title', 'status', 'confidential', 'assigneeId', 'submittedAt', 'filingDeadline']), ackOverdue: c.status === 'submitted' && (Date.now() - new Date(c.submittedAt)) > ackHours * 3600000 }));
  if (req.query.overdue) p.items = p.items.filter((c) => c.ackOverdue);
  res.json(p);
});

async function conflictCheck(c, assigneeId) {
  const issues = [];
  if (assigneeId === c.submittedBy) issues.push('assignee filed this case');
  if (assigneeId === c.againstUserId) issues.push('assignee is the subject of this case');
  if (c.fixtureId) {
    const f = await col('fixtures').findOne({ _id: c.fixtureId });
    if (f && (f.officials || []).some((o) => o.userId === assigneeId)) issues.push('assignee officiated the match concerned');
  }
  const u = await col('users').findOne({ _id: assigneeId });
  if (!u || !isAdmin(u)) issues.push('assignee must be an active admin');
  if (u && c.franchiseId && (u.franchiseIds || []).includes(c.franchiseId)) issues.push('assignee is linked to the team concerned');
  return issues;
}

admin.post('/:id/transition', {
  summary: 'Acknowledge, assign, request evidence, start review or close a case', roles: ['admin'], params: S.idParam,
  body: Joi.object({
    to: Joi.string().valid('acknowledged', 'assigned', 'evidence_requested', 'under_review', 'closed').required(), note: Joi.string().max(2000),
    assigneeId: S.id.when('to', { is: 'assigned', then: Joi.required() }), hearingAt: Joi.date().iso(),
  }),
}, async (req, res) => {
  const c = await load(req.params.id, req.user);
  const { to } = req.body;
  if (!(FLOW[c.status] || []).includes(to)) throw E.conflict(`Case cannot move from ${c.status} to ${to}`);
  if (to === 'closed' && c.status === 'submitted' && !req.body.note) throw E.badRequest('Give a reason to close a case without review');
  const set = { status: to, updatedAt: now() };
  if (to === 'acknowledged') set.acknowledgedAt = now();
  if (to === 'assigned') {
    const issues = await conflictCheck(c, req.body.assigneeId);
    if (issues.length) throw E.conflict('Conflict of interest', issues);
    set.assigneeId = req.body.assigneeId; set.conflictChecks = { checkedBy: req.user._id, at: now(), result: 'clear' };
  } else if (!['acknowledged', 'closed'].includes(to) && c.assigneeId !== req.user._id && !hasRole(req.user, 'super_admin')) {
    throw E.forbidden('Only the assigned reviewer can progress this case');
  }
  if (req.body.hearingAt) set.hearingAt = req.body.hearingAt;
  const after = await col('cases').findOneAndUpdate({ _id: c._id }, { $set: set, $push: { history: { at: now(), from: c.status, to, by: req.user._id, note: req.body.note || null } } });
  if (['acknowledged', 'evidence_requested', 'closed'].includes(to)) {
    await sendMessage({ userId: c.submittedBy, subject: `Case ${c.caseNo}: ${to.replace(/_/g, ' ')}`, body: req.body.note || `Your case ${c.caseNo} is now ${to.replace(/_/g, ' ')}.`, category: 'transactional' });
  }
  await audit(req.user, `case.${to}`, 'case', c._id, { before: c.status, after: to, reason: req.body.note });
  res.json(view(req.user, after));
});

admin.post('/:id/decision', {
  summary: 'Draft a decision (assigned reviewer)', roles: ['admin'], params: S.idParam,
  body: Joi.object({
    outcome: Joi.string().valid('upheld', 'partially_upheld', 'dismissed', 'withdrawn').required(), reasons: Joi.string().max(8000).required(),
    sanctions: Joi.array().items(Joi.object({ subjectId: S.id.required(), sanction: Joi.string().max(300).required() })).default([]),
    publicSummary: Joi.string().max(1000),
  }),
}, async (req, res) => {
  const c = await load(req.params.id, req.user);
  if (c.status !== 'under_review') throw E.conflict('A decision is drafted while the case is under review');
  if (c.assigneeId !== req.user._id && !hasRole(req.user, 'super_admin')) throw E.forbidden('Only the assigned reviewer drafts the decision');
  const draft = { _id: newId(), ...req.body, draftedBy: req.user._id, draftedAt: now() };
  const after = await col('cases').findOneAndUpdate({ _id: c._id }, { $set: { status: 'decision_drafted', decisionDraft: draft }, $push: { decisions: { ...draft, stage: 'drafted' }, history: { at: now(), from: c.status, to: 'decision_drafted', by: req.user._id } } });
  await audit(req.user, 'case.decision.draft', 'case', c._id, { after: draft });
  res.json(view(req.user, after));
});

admin.post('/:id/decision/approve', {
  summary: 'Approve or send back a drafted decision (a different admin), then communicate it', roles: ['admin'], params: S.idParam,
  body: Joi.object({ decision: Joi.string().valid('approve', 'send_back').required(), publishPublicly: Joi.boolean().default(false), note: Joi.string().max(1000) }),
}, async (req, res) => {
  const c = await load(req.params.id, req.user);
  if (c.status !== 'decision_drafted') throw E.conflict('There is no drafted decision');
  if (c.decisionDraft.draftedBy === req.user._id && !hasRole(req.user, 'super_admin')) throw E.forbidden('A different admin must approve the decision');
  if (req.body.decision === 'send_back') {
    const after = await col('cases').findOneAndUpdate({ _id: c._id }, { $set: { status: 'under_review' }, $push: { decisions: { _id: newId(), stage: 'sent_back', by: req.user._id, at: now(), note: req.body.note || null }, history: { at: now(), from: c.status, to: 'under_review', by: req.user._id } } });
    return res.json(view(req.user, after));
  }
  if (req.body.publishPublicly && c.confidential) throw E.unprocessable('Confidential decisions are not published');
  if (req.body.publishPublicly && !c.decisionDraft.publicSummary) throw E.unprocessable('Add a public summary to the draft before publishing');
  const at = now();
  const publicDecision = req.body.publishPublicly ? { published: true, outcome: c.decisionDraft.outcome, summary: c.decisionDraft.publicSummary } : { published: false };
  const after = await col('cases').findOneAndUpdate({ _id: c._id }, {
    $set: { status: 'communicated', approvedBy: req.user._id, approvedAt: at, communicatedAt: at, publicDecision },
    $push: { decisions: { _id: newId(), stage: 'approved', by: req.user._id, at }, history: { $each: [{ at, from: c.status, to: 'decision_approved', by: req.user._id }, { at, from: 'decision_approved', to: 'communicated', by: req.user._id }] } },
  });
  for (const uid of [c.submittedBy, c.againstUserId].filter(Boolean)) {
    await sendMessage({ userId: uid, subject: `Decision on case ${c.caseNo}`, body: `Outcome: ${c.decisionDraft.outcome.replace(/_/g, ' ')}. ${c.decisionDraft.reasons}`, category: 'transactional' });
  }
  await audit(req.user, 'case.decision.approve', 'case', c._id, { after: { outcome: c.decisionDraft.outcome, publicDecision } });
  res.json(view(req.user, after));
});

module.exports = { routers: [r.router, pub.router, admin.router], CASE_TYPES };
