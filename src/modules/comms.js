'use strict';
const Joi = require('joi');
const { col } = require('../db');
const { createRouter } = require('../lib/registry');
const { now, newId, nextRef, paginate, pick } = require('../lib/util');
const S = require('../lib/schemas');
const E = require('../lib/errors');
const { audit } = require('../lib/audit');
const { isAdmin, hasRole } = require('../lib/auth');
const { sendMessage, render } = require('../lib/notify');

const notif = createRouter('/notifications', 'Notifications & Support');
const support = createRouter('/support', 'Notifications & Support');
const news = createRouter('/news', 'News & Policies');
const policies = createRouter('/policies', 'News & Policies');
const admin = createRouter('/admin', 'Admin: Content & Communication');

const CHANNELS = ['in_app', 'email', 'sms', 'whatsapp', 'push'];
const CATEGORIES = ['transactional', 'match_alerts', 'kit', 'campaign', 'marketing', 'admin_alert'];
const POLICY_KEYS = ['terms', 'privacy', 'refund', 'kit_fulfilment', 'grievance', 'sponsorship_terms', 'accessibility', 'media_release'];

/* ---------------- Notifications ---------------- */
notif.get('/me', { summary: 'My in-app notifications', auth: true, query: Joi.object({ unreadOnly: Joi.boolean(), ...S.paging }) }, async (req, res) => {
  const f = { userId: req.user._id, channel: 'in_app' };
  if (req.query.unreadOnly) f.read = false;
  const p = await paginate(col('messages'), f, req.query);
  p.unread = await col('messages').countDocuments({ userId: req.user._id, channel: 'in_app', read: false });
  res.json(p);
});

notif.post('/me/read', { summary: 'Mark notifications as read', auth: true, body: Joi.object({ ids: Joi.array().items(S.id).max(200), all: Joi.boolean() }).xor('ids', 'all') }, async (req, res) => {
  const f = { userId: req.user._id, read: false };
  if (req.body.ids) f._id = { $in: req.body.ids };
  const r = await col('messages').updateMany(f, { $set: { read: true, readAt: now() } });
  res.json({ updated: r.modifiedCount });
});

notif.get('/preferences', { summary: 'My notification preferences', auth: true }, async (req, res) => {
  res.json(req.user.preferences || {});
});

notif.put('/preferences', {
  summary: 'Update notification preferences and favourite teams',
  description: 'Marketing stays off for accounts linked to an under-18 registration. Security and transactional messages cannot be switched off.',
  auth: true,
  body: Joi.object({ marketing: Joi.boolean().required(), whatsapp: Joi.boolean().required(), matchAlerts: Joi.boolean().default(true), favouriteFranchiseIds: Joi.array().items(S.id).max(20).default([]) }),
}, async (req, res) => {
  const prefs = { ...req.body };
  const minor = await col('registrations').findOne({ userId: req.user._id, isMinor: true });
  if (minor && prefs.marketing) throw E.unprocessable('Marketing messages are not sent to under-18 participants');
  await col('users').updateOne({ _id: req.user._id }, { $set: { preferences: prefs } });
  await col('consent_records').insertOne({ _id: newId(), userId: req.user._id, type: 'marketing', granted: prefs.marketing, grantedBy: 'self', at: now(), ip: req.ip });
  res.json(prefs);
});

admin.post('/notification-templates', {
  summary: 'Create or update a message template', roles: ['admin'],
  body: Joi.object({ key: Joi.string().pattern(/^[a-z0-9_.]+$/).max(80).required(), channel: Joi.string().valid(...CHANNELS).required(), category: Joi.string().valid(...CATEGORIES).required(), subject: Joi.string().max(200), body: Joi.string().max(2000).required(), language: Joi.string().valid('en', 'te').default('en') }),
}, async (req, res) => {
  if (/otp|code/i.test(req.body.key) && req.body.category === 'marketing') throw E.unprocessable('Marketing cannot be bundled into OTP or security messages');
  const doc = await col('notification_templates').findOneAndUpdate({ key: req.body.key }, { $set: { ...req.body, updatedBy: req.user._id, updatedAt: now() }, $setOnInsert: { _id: newId() } }, { upsert: true });
  res.json(doc);
});

admin.get('/notification-templates', { summary: 'Message templates', roles: ['admin'] }, async (req, res) => {
  res.json({ items: await col('notification_templates').find({}, { sort: { key: 1 } }) });
});

/** Who an announcement reaches, after opt-outs and the no-marketing-to-minors rule. Used by announcements, segments and scheduled sends. */
async function resolveRecipients(t, a) {
  const f = { status: 'active' };
  if (a.roles) f.roles = { $in: a.roles };
  if (a.favouriteFranchiseId) f['preferences.favouriteFranchiseIds'] = a.favouriteFranchiseId;
  let users = await col('users').find(f);
  if (a.seasonId || a.franchiseId) {
    const rf = {};
    if (a.seasonId) rf.seasonId = a.seasonId;
    if (a.franchiseId) rf['allocation.franchiseId'] = a.franchiseId;
    const regs = await col('registrations').find(rf);
    const ids = new Set(regs.map((x) => x.userId));
    users = users.filter((u) => ids.has(u._id));
  }
  const minors = new Set((await col('registrations').find({ isMinor: true, userId: { $in: users.map((u) => u._id) } })).map((x) => x.userId));
  const skipped = { optedOut: 0, minors: 0 };
  const recipients = users.filter((u) => {
    const p = u.preferences || {};
    if (t.category === 'marketing' && minors.has(u._id)) { skipped.minors++; return false; }
    if (t.category === 'marketing' && !p.marketing) { skipped.optedOut++; return false; }
    if (t.category === 'match_alerts' && p.matchAlerts === false) { skipped.optedOut++; return false; }
    if (t.channel === 'whatsapp' && !p.whatsapp) { skipped.optedOut++; return false; }
    return true;
  });
  return { recipients, skipped };
}

admin.post('/announcements', {
  summary: 'Send an announcement to an audience (respects opt-outs; no marketing to minors)', roles: ['admin'],
  body: Joi.object({
    templateKey: Joi.string().required(), vars: Joi.object().pattern(Joi.string(), Joi.alternatives(Joi.string(), Joi.number())).default({}),
    audience: Joi.object({ roles: Joi.array().items(Joi.string()), seasonId: S.id, franchiseId: S.id, favouriteFranchiseId: S.id }).min(1).required(),
    dryRun: Joi.boolean().default(false),
  }),
}, async (req, res) => {
  const t = await col('notification_templates').findOne({ key: req.body.templateKey });
  if (!t) throw E.notFound('Template');
  const { recipients, skipped } = await resolveRecipients(t, req.body.audience);
  if (!req.body.dryRun) {
    for (const u of recipients) await sendMessage({ userId: u._id, channel: t.channel, subject: render(t.subject, req.body.vars), body: render(t.body, req.body.vars), category: t.category, meta: { templateKey: t.key } });
    await audit(req.user, 'announcement.send', 'notification_template', t._id, { after: { recipients: recipients.length, skipped } });
  }
  res.json({ recipients: recipients.length, skipped, dryRun: req.body.dryRun });
});

/* ---------------- Support tickets ---------------- */
support.post('/tickets', {
  summary: 'Open a support ticket', optionalAuth: true,
  body: Joi.object({
    category: Joi.string().valid('registration', 'payment', 'kit', 'account', 'match', 'brand', 'other').required(), subject: Joi.string().max(200).required(), message: Joi.string().max(4000).required(),
    contactEmail: Joi.string().email(), contactMobile: S.mobile, orderId: S.id, registrationId: S.id,
  }).or('contactEmail', 'contactMobile'),
}, async (req, res) => {
  const doc = await col('support_tickets').insertOne({ _id: newId(), ref: await nextRef('TKT'), ...req.body, userId: req.user ? req.user._id : null, status: 'open', messages: [{ by: req.user ? req.user._id : 'guest', body: req.body.message, at: now() }], createdAt: now() });
  res.status(201).json(pick(doc, ['_id', 'ref', 'status', 'createdAt']));
});

support.get('/tickets/me', { summary: 'My support tickets', auth: true }, async (req, res) => {
  res.json({ items: await col('support_tickets').find({ userId: req.user._id }, { sort: { createdAt: -1 } }) });
});

support.post('/tickets/:id/messages', { summary: 'Reply on a ticket', auth: true, params: S.idParam, body: Joi.object({ body: Joi.string().max(4000).required() }) }, async (req, res) => {
  const t = await col('support_tickets').findOne({ _id: req.params.id });
  if (!t || (t.userId !== req.user._id && !isAdmin(req.user))) throw E.notFound('Ticket');
  if (t.status === 'closed') throw E.conflict('Ticket is closed');
  const staff = isAdmin(req.user);
  const after = await col('support_tickets').findOneAndUpdate({ _id: t._id }, { $push: { messages: { by: req.user._id, staff, body: req.body.body, at: now() } }, $set: { status: staff ? 'awaiting_user' : 'open', updatedAt: now() } });
  if (staff && t.userId) await sendMessage({ userId: t.userId, subject: `Reply on ${t.ref}`, body: req.body.body, category: 'transactional' });
  res.json(after);
});

admin.get('/support/tickets', { summary: 'Support queue', roles: ['admin'], query: Joi.object({ status: Joi.string().valid('open', 'awaiting_user', 'closed'), category: Joi.string(), ...S.paging }) }, async (req, res) => {
  const { page, limit, ...f } = req.query; // eslint-disable-line no-unused-vars
  res.json(await paginate(col('support_tickets'), f, req.query, { createdAt: 1 }));
});

admin.patch('/support/tickets/:id', { summary: 'Assign or close a ticket', roles: ['admin'], params: S.idParam, body: Joi.object({ status: Joi.string().valid('open', 'awaiting_user', 'closed'), assigneeId: S.id }).min(1) }, async (req, res) => {
  const after = await col('support_tickets').findOneAndUpdate({ _id: req.params.id }, { $set: { ...req.body, updatedAt: now() } });
  if (!after) throw E.notFound('Ticket');
  res.json(after);
});

/* ---------------- News ---------------- */
const slugify = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 80);

news.get('', { summary: 'Published news and announcements', query: Joi.object({ category: Joi.string(), franchiseId: S.id, ...S.paging }) }, async (req, res) => {
  const f = { status: 'published' };
  if (req.query.category) f.category = req.query.category;
  if (req.query.franchiseId) f.franchiseIds = req.query.franchiseId;
  const p = await paginate(col('news'), f, req.query, { publishedAt: -1 });
  p.items = p.items.map((n) => pick(n, ['_id', 'slug', 'title', 'summary', 'category', 'franchiseIds', 'coverAssetId', 'publishedAt', 'language']));
  res.json(p);
});

news.get('/:slug', { summary: 'A published article', params: Joi.object({ slug: Joi.string().max(100).required() }) }, async (req, res) => {
  const n = await col('news').findOne({ slug: req.params.slug, status: 'published' });
  if (!n) throw E.notFound('Article');
  res.json(pick(n, ['_id', 'slug', 'title', 'summary', 'body', 'category', 'franchiseIds', 'coverAssetId', 'publishedAt', 'language']));
});

admin.post('/news', {
  summary: 'Draft a news article', roles: ['admin', 'media'],
  body: Joi.object({ title: Joi.string().max(200).required(), summary: Joi.string().max(400).required(), body: Joi.string().max(50000).required(), category: Joi.string().valid('league', 'match_report', 'team', 'sponsor', 'announcement').required(), franchiseIds: Joi.array().items(S.id).default([]), coverAssetId: S.id, language: Joi.string().valid('en', 'te').default('en'), sponsored: Joi.boolean().default(false) }),
}, async (req, res) => {
  let slug = slugify(req.body.title) || newId();
  if (await col('news').findOne({ slug })) slug = `${slug}-${Date.now().toString(36)}`;
  const doc = await col('news').insertOne({ _id: newId(), slug, ...req.body, status: 'draft', authorId: req.user._id, createdAt: now() });
  res.status(201).json(doc);
});

admin.patch('/news/:id', {
  summary: 'Edit, publish or unpublish an article (publishing needs a second person unless super admin)', roles: ['admin', 'media'], params: S.idParam,
  body: Joi.object({ title: Joi.string().max(200), summary: Joi.string().max(400), body: Joi.string().max(50000), status: Joi.string().valid('draft', 'in_review', 'published', 'unpublished'), franchiseIds: Joi.array().items(S.id) }).min(1),
}, async (req, res) => {
  const n = await col('news').findOne({ _id: req.params.id });
  if (!n) throw E.notFound('Article');
  const set = { ...req.body, updatedAt: now() };
  if (req.body.status === 'published') {
    if (n.status !== 'in_review') throw E.conflict('Send the article for review before publishing');
    if (n.authorId === req.user._id && !hasRole(req.user, 'super_admin')) throw E.forbidden('Another editor must publish this article');
    if (n.sponsored && !/sponsored|partner/i.test(req.body.title || n.title)) throw E.unprocessable('Sponsored articles must be labelled as sponsored or partner content in the title');
    set.publishedAt = now(); set.publishedBy = req.user._id;
  }
  const after = await col('news').findOneAndUpdate({ _id: n._id }, { $set: set });
  await audit(req.user, 'news.update', 'news', n._id, { before: pick(n, Object.keys(req.body)), after: pick(after, Object.keys(req.body)) });
  res.json(after);
});

/* ---------------- Policies ---------------- */
policies.get('', { summary: 'Current published policies' }, async (req, res) => {
  const out = [];
  for (const key of POLICY_KEYS) {
    const p = await col('policies').findOne({ key, status: 'published' }, { sort: { version: -1 } });
    if (p) out.push(pick(p, ['key', 'version', 'title', 'effectiveFrom']));
  }
  res.json({ items: out });
});

policies.get('/:key', { summary: 'Current text of a policy', params: Joi.object({ key: Joi.string().valid(...POLICY_KEYS).required() }), query: Joi.object({ version: Joi.number().integer().min(1) }) }, async (req, res) => {
  const f = { key: req.params.key, status: 'published' };
  if (req.query.version) f.version = req.query.version;
  const p = await col('policies').findOne(f, { sort: { version: -1 } });
  if (!p) throw E.notFound('Policy');
  res.json(pick(p, ['key', 'version', 'title', 'body', 'effectiveFrom', 'publishedAt']));
});

admin.post('/policies', {
  summary: 'Publish a new policy version (earlier versions are kept for consent records)', roles: ['admin'],
  body: Joi.object({ key: Joi.string().valid(...POLICY_KEYS).required(), title: Joi.string().max(200).required(), body: Joi.string().max(100000).required(), effectiveFrom: Joi.date().iso().required(), changeSummary: Joi.string().max(1000).required() }),
}, async (req, res) => {
  const last = await col('policies').findOne({ key: req.body.key }, { sort: { version: -1 } });
  const version = last ? last.version + 1 : 1;
  const doc = await col('policies').insertOne({ _id: newId(), ...req.body, version, status: 'published', publishedBy: req.user._id, publishedAt: now() });
  await audit(req.user, 'policy.publish', 'policy', doc._id, { after: pick(doc, ['key', 'version', 'changeSummary']) });
  res.status(201).json(doc);
});

module.exports = { resolveRecipients, CHANNELS, CATEGORIES, routers: [notif.router, support.router, news.router, policies.router, admin.router], POLICY_KEYS };
