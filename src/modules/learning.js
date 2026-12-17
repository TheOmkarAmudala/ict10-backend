'use strict';
const Joi = require('joi');
const { col } = require('../db');
const { createRouter } = require('../lib/registry');
const { now, newId, paginate, pick } = require('../lib/util');
const S = require('../lib/schemas');
const E = require('../lib/errors');
const { audit } = require('../lib/audit');
const { isAdmin } = require('../lib/auth');

const learn = createRouter('/learning', 'Learning & Opportunities');
const opps = createRouter('/opportunities', 'Learning & Opportunities');
const admin = createRouter('/admin', 'Learning & Opportunities');

const AUDIENCES = ['player', 'parent', 'coach', 'official', 'franchise', 'all'];
const OPP_TYPES = ['trial', 'camp', 'academy', 'scholarship', 'coaching_course', 'umpiring_course', 'volunteer'];

const lesson = Joi.object({
  _id: Joi.string().max(40).required(), title: Joi.string().max(200).required(), type: Joi.string().valid('video', 'article', 'pdf', 'quiz').required(),
  url: Joi.string().uri(), body: Joi.string().max(20000), durationMinutes: Joi.number().integer().min(0),
});
const moduleBody = {
  title: Joi.string().max(200), summary: Joi.string().max(1000), audience: Joi.string().valid(...AUDIENCES), language: Joi.string().valid('en', 'te', 'hi'),
  topic: Joi.string().max(80), lessons: Joi.array().items(lesson).max(100).unique('_id'), passMarkPercent: Joi.number().integer().min(0).max(100),
  status: Joi.string().valid('draft', 'published', 'archived'),
};

function summary(m) { return { ...pick(m, ['_id', 'title', 'summary', 'audience', 'language', 'topic', 'passMarkPercent', 'publishedAt']), lessonCount: (m.lessons || []).length }; }

learn.get('/modules', {
  summary: 'Published learning modules (laws of the game, anti-doping, safeguarding, fitness)',
  query: Joi.object({ audience: Joi.string().valid(...AUDIENCES), language: Joi.string().valid('en', 'te', 'hi'), topic: Joi.string().max(80), ...S.paging }),
}, async (req, res) => {
  const { page, limit, audience, ...rest } = req.query; // eslint-disable-line no-unused-vars
  const f = { status: 'published', ...rest };
  if (audience) f.audience = { $in: [audience, 'all'] };
  const p = await paginate(col('learning_modules'), f, req.query, { publishedAt: -1 });
  res.json({ ...p, items: p.items.map(summary) });
});

learn.get('/modules/:id', { summary: 'A learning module with its lessons', optionalAuth: true, params: S.idParam }, async (req, res) => {
  const m = await col('learning_modules').findOne({ _id: req.params.id });
  if (!m || (m.status !== 'published' && !isAdmin(req.user))) throw E.notFound('Module');
  const progress = req.user ? await col('learning_progress').findOne({ userId: req.user._id, moduleId: m._id }) : null;
  res.json({ ...pick(m, ['_id', 'title', 'summary', 'audience', 'language', 'topic', 'lessons', 'passMarkPercent', 'status', 'publishedAt']), myProgress: progress });
});

learn.post('/modules/:id/progress', {
  summary: 'Record my progress: a lesson finished or a quiz score', auth: true, params: S.idParam,
  body: Joi.object({ lessonId: Joi.string().max(40).required(), quizScorePercent: Joi.number().min(0).max(100) }),
}, async (req, res) => {
  const m = await col('learning_modules').findOne({ _id: req.params.id, status: 'published' });
  if (!m) throw E.notFound('Module');
  const l = (m.lessons || []).find((x) => x._id === req.body.lessonId);
  if (!l) throw E.badRequest('Unknown lesson');
  if (l.type === 'quiz' && req.body.quizScorePercent === undefined) throw E.badRequest('quizScorePercent is required for a quiz');
  const prev = await col('learning_progress').findOne({ userId: req.user._id, moduleId: m._id });
  const done = new Set(prev ? prev.completedLessonIds : []);
  const scores = { ...(prev ? prev.quizScores : {}) };
  if (l.type === 'quiz') {
    scores[l._id] = Math.max(scores[l._id] || 0, req.body.quizScorePercent);
    if (req.body.quizScorePercent >= (m.passMarkPercent || 0)) done.add(l._id);
  } else done.add(l._id);
  const total = (m.lessons || []).length;
  const completed = total > 0 && done.size === total;
  const set = { completedLessonIds: [...done], quizScores: scores, percent: total ? Math.round((done.size / total) * 100) : 0, status: completed ? 'completed' : 'in_progress', updatedAt: now() };
  if (completed && !(prev && prev.completedAt)) set.completedAt = now();
  const after = await col('learning_progress').findOneAndUpdate({ userId: req.user._id, moduleId: m._id }, { $set: set, $setOnInsert: { _id: newId(), startedAt: now() } }, { upsert: true, returnDocument: 'after' });
  res.json(after);
});

learn.get('/progress/me', { summary: 'My learning progress across modules', auth: true }, async (req, res) => {
  const items = await col('learning_progress').find({ userId: req.user._id }, { sort: { updatedAt: -1 } });
  const mods = await col('learning_modules').find({ _id: { $in: items.map((x) => x.moduleId) } });
  const title = Object.fromEntries(mods.map((m) => [m._id, m.title]));
  res.json({ items: items.map((x) => ({ ...x, moduleTitle: title[x.moduleId] || null })), completed: items.filter((x) => x.status === 'completed').length });
});

admin.post('/learning/modules', {
  summary: 'Create a learning module', roles: ['admin'],
  body: Joi.object({ ...moduleBody, title: moduleBody.title.required(), audience: moduleBody.audience.required(), lessons: moduleBody.lessons.min(1).required() }),
}, async (req, res) => {
  const doc = await col('learning_modules').insertOne({ _id: newId(), language: 'en', passMarkPercent: 60, status: 'draft', ...req.body, createdBy: req.user._id, createdAt: now(), publishedAt: req.body.status === 'published' ? now() : null });
  await audit(req.user, 'learning.module.create', 'learning_module', doc._id, { after: doc });
  res.status(201).json(doc);
});

admin.patch('/learning/modules/:id', { summary: 'Edit, publish or archive a learning module', roles: ['admin'], params: S.idParam, body: Joi.object(moduleBody).min(1) }, async (req, res) => {
  const before = await col('learning_modules').findOne({ _id: req.params.id });
  if (!before) throw E.notFound('Module');
  const set = { ...req.body, updatedAt: now() };
  if (req.body.status === 'published' && before.status !== 'published') set.publishedAt = now();
  const after = await col('learning_modules').findOneAndUpdate({ _id: before._id }, { $set: set });
  await audit(req.user, 'learning.module.update', 'learning_module', before._id, { before, after });
  res.json(after);
});

/* ---------- Opportunities: trials, camps, academies, scholarships ---------- */
const oppBody = {
  title: Joi.string().max(200), type: Joi.string().valid(...OPP_TYPES), description: Joi.string().max(5000), seasonId: S.id,
  districtIds: Joi.array().items(S.id).max(100), venueId: S.id, startDate: Joi.date().iso(), endDate: Joi.date().iso(), applyBy: Joi.date().iso(),
  minAge: Joi.number().integer().min(5).max(80), maxAge: Joi.number().integer().min(5).max(80), capacity: Joi.number().integer().min(1),
  feePaise: S.paise, status: Joi.string().valid('open', 'closed', 'cancelled'),
};

opps.get('', {
  summary: 'Open opportunities: trials, camps, academies, scholarships and courses',
  query: Joi.object({ type: Joi.string().valid(...OPP_TYPES), districtId: S.id, seasonId: S.id, ...S.paging }),
}, async (req, res) => {
  const f = { status: 'open' };
  for (const k of ['type', 'seasonId']) if (req.query[k]) f[k] = req.query[k];
  if (req.query.districtId) f.$or = [{ districtIds: req.query.districtId }, { districtIds: { $size: 0 } }];
  const p = await paginate(col('opportunities'), f, req.query, { applyBy: 1 });
  res.json({ ...p, items: p.items.map((o) => ({ ...o, interestCount: undefined, createdBy: undefined })) });
});

opps.post('/:id/interest', {
  summary: 'Register my interest in an opportunity', auth: true, params: S.idParam,
  body: Joi.object({ registrationId: S.id, note: Joi.string().max(500) }),
}, async (req, res) => {
  const o = await col('opportunities').findOne({ _id: req.params.id });
  if (!o || o.status !== 'open') throw E.notFound('Open opportunity');
  if (o.applyBy && new Date(o.applyBy) < new Date()) throw E.unprocessable('Applications for this opportunity have closed');
  if (await col('opportunity_interests').findOne({ opportunityId: o._id, userId: req.user._id })) throw E.conflict('You have already registered interest');
  if (o.capacity && (o.interestCount || 0) >= o.capacity) throw E.unprocessable('This opportunity is full');
  if (req.body.registrationId) {
    const r = await col('registrations').findOne({ _id: req.body.registrationId, userId: req.user._id });
    if (!r) throw E.badRequest('Unknown registration');
  }
  const doc = await col('opportunity_interests').insertOne({ _id: newId(), opportunityId: o._id, userId: req.user._id, registrationId: req.body.registrationId || null, note: req.body.note || null, status: 'interested', createdAt: now() });
  await col('opportunities').updateOne({ _id: o._id }, { $inc: { interestCount: 1 } });
  res.status(201).json(doc);
});

admin.post('/opportunities', {
  summary: 'Publish an opportunity', roles: ['admin'],
  body: Joi.object({ ...oppBody, title: oppBody.title.required(), type: oppBody.type.required() }),
}, async (req, res) => {
  if (req.body.minAge && req.body.maxAge && req.body.minAge > req.body.maxAge) throw E.badRequest('minAge must not exceed maxAge');
  if (req.body.startDate && req.body.endDate && new Date(req.body.startDate) > new Date(req.body.endDate)) throw E.badRequest('startDate must be before endDate');
  const doc = await col('opportunities').insertOne({ _id: newId(), districtIds: [], status: 'open', interestCount: 0, ...req.body, createdBy: req.user._id, createdAt: now() });
  await audit(req.user, 'opportunity.create', 'opportunity', doc._id, { after: doc });
  res.status(201).json(doc);
});

admin.get('/opportunities/:id/interests', { summary: 'People who registered interest in an opportunity', roles: ['admin'], params: S.idParam, query: Joi.object(S.paging) }, async (req, res) => {
  const o = await col('opportunities').findOne({ _id: req.params.id });
  if (!o) throw E.notFound('Opportunity');
  const p = await paginate(col('opportunity_interests'), { opportunityId: o._id }, req.query);
  const users = await col('users').find({ _id: { $in: p.items.map((x) => x.userId) } });
  const name = Object.fromEntries(users.map((u) => [u._id, { name: u.name, mobile: u.mobile }]));
  res.json({ ...p, items: p.items.map((x) => ({ ...x, ...name[x.userId] })) });
});

module.exports = { routers: [learn.router, opps.router, admin.router] };
