'use strict';
const Joi = require('joi');
const { col } = require('../db');
const { createRouter } = require('../lib/registry');
const { now, newId, pick } = require('../lib/util');
const S = require('../lib/schemas');
const E = require('../lib/errors');
const { audit } = require('../lib/audit');

const pub = createRouter('', 'Public Site');
const admin = createRouter('/admin', 'Admin: Content & Communication');

const SITE_ID = 'site';
const PARTNER_TIERS = ['title', 'principal', 'associate', 'official', 'media', 'community'];
const EVENT_NAMES = ['page_view', 'registration_started', 'registration_step', 'registration_submitted', 'checkout_started', 'payment_success', 'payment_failed', 'brand_enquiry', 'creator_profile_view', 'live_score_view', 'video_play', 'share'];
const PUBLIC_SETTINGS = ['about', 'mission', 'vision', 'contact', 'grievanceOfficer', 'socials', 'registrationHelp', 'updatedAt'];

const settingsBody = Joi.object({
  about: Joi.string().max(5000), mission: Joi.string().max(1000), vision: Joi.string().max(1000),
  contact: Joi.object({ email: Joi.string().email(), phone: S.mobile, address: Joi.string().max(500), whatsapp: S.mobile }),
  grievanceOfficer: Joi.object({ name: Joi.string().max(120).required(), email: Joi.string().email().required(), phone: S.mobile }),
  socials: Joi.object({ instagram: Joi.string().uri(), youtube: Joi.string().uri(), x: Joi.string().uri(), facebook: Joi.string().uri() }),
  registrationHelp: Joi.string().max(2000),
}).min(1);

pub.get('/public/about', { summary: 'About the league, contact details and grievance officer' }, async (req, res) => {
  const s = await col('site_settings').findOne({ _id: SITE_ID });
  res.json(pick(s || {}, PUBLIC_SETTINGS));
});

admin.put('/site-settings', { summary: 'Update the About page, contact details and grievance officer', roles: ['admin'], body: settingsBody }, async (req, res) => {
  const before = await col('site_settings').findOne({ _id: SITE_ID });
  const after = await col('site_settings').findOneAndUpdate({ _id: SITE_ID }, { $set: { ...req.body, updatedAt: now(), updatedBy: req.user._id } }, { upsert: true, returnDocument: 'after' });
  await audit(req.user, 'site.settings.update', 'site_settings', SITE_ID, { before, after });
  res.json(pick(after, PUBLIC_SETTINGS));
});

/* ---------- Partners and sponsors shown on the site ---------- */
const partnerBody = {
  name: Joi.string().max(120), tier: Joi.string().valid(...PARTNER_TIERS), logoUrl: Joi.string().uri(), website: Joi.string().uri(),
  seasonId: S.id, brandId: S.id, displayOrder: Joi.number().integer().min(0), active: Joi.boolean(),
};

pub.get('/partners', { summary: 'Sponsors and partners shown on the site', query: Joi.object({ seasonId: S.id }) }, async (req, res) => {
  const f = { active: true };
  if (req.query.seasonId) f.seasonId = req.query.seasonId;
  const items = await col('partners').find(f, { sort: { displayOrder: 1, name: 1 } });
  items.sort((a, b) => PARTNER_TIERS.indexOf(a.tier) - PARTNER_TIERS.indexOf(b.tier));
  res.json({ items: items.map((p) => pick(p, ['_id', 'name', 'tier', 'logoUrl', 'website', 'seasonId', 'displayOrder'])) });
});

admin.post('/partners', {
  summary: 'Add a partner or sponsor to the site', roles: ['admin'],
  body: Joi.object({ ...partnerBody, name: partnerBody.name.required(), tier: partnerBody.tier.required(), logoUrl: partnerBody.logoUrl.required() }),
}, async (req, res) => {
  const doc = await col('partners').insertOne({ _id: newId(), displayOrder: 0, active: true, ...req.body, createdBy: req.user._id, createdAt: now() });
  await audit(req.user, 'partner.create', 'partner', doc._id, { after: doc });
  res.status(201).json(doc);
});

admin.patch('/partners/:id', { summary: 'Edit, reorder or hide a partner', roles: ['admin'], params: S.idParam, body: Joi.object(partnerBody).min(1) }, async (req, res) => {
  const before = await col('partners').findOne({ _id: req.params.id });
  if (!before) throw E.notFound('Partner');
  const after = await col('partners').findOneAndUpdate({ _id: before._id }, { $set: { ...req.body, updatedAt: now() } });
  await audit(req.user, 'partner.update', 'partner', before._id, { before, after });
  res.json(after);
});

/* ---------- Sitemap ---------- */
pub.get('/public/sitemap', { summary: 'Public pages for search engines (seasons, teams, players, news, policies)' }, async (req, res) => {
  const [seasons, franchises, players, news, policies] = await Promise.all([
    col('seasons').find({ status: { $ne: 'draft' } }), col('franchises').find({ status: 'active' }),
    col('registrations').find({ publicProfile: true }), col('news').find({ status: 'published' }),
    col('policies').find({ status: 'published' }),
  ]);
  const urls = [{ path: '/', type: 'home' }, { path: '/about', type: 'page' }, { path: '/partners', type: 'page' }];
  for (const s of seasons) urls.push({ path: `/seasons/${s._id}`, type: 'season', updatedAt: s.updatedAt || s.createdAt });
  for (const f of franchises) urls.push({ path: `/teams/${f._id}`, type: 'team', updatedAt: f.updatedAt || f.createdAt });
  for (const p of players) urls.push({ path: `/players/${p._id}`, type: 'player', updatedAt: p.updatedAt || p.createdAt });
  for (const n of news) urls.push({ path: `/news/${n.slug}`, type: 'news', updatedAt: n.publishedAt || n.createdAt });
  const seen = new Set();
  for (const p of policies) if (!seen.has(p.key)) { seen.add(p.key); urls.push({ path: `/policies/${p.key}`, type: 'policy', updatedAt: p.publishedAt }); }
  res.json({ count: urls.length, urls });
});

/* ---------- First-party analytics events ---------- */
pub.post('/analytics/events', {
  summary: 'Record an analytics event (registration funnel, live score views, enquiries)',
  description: 'No personal data is accepted in properties. Signed-in users are linked by id only.',
  optionalAuth: true,
  body: Joi.object({
    name: Joi.string().valid(...EVENT_NAMES).required(), anonymousId: Joi.string().max(64).required(), path: Joi.string().max(300),
    properties: Joi.object().pattern(/^[a-zA-Z0-9_]{1,40}$/, Joi.alternatives(Joi.string().max(200), Joi.number(), Joi.boolean())).max(20).default({}),
    source: Joi.string().max(60), occurredAt: Joi.date().iso(),
  }),
}, async (req, res) => {
  const props = req.body.properties;
  for (const v of Object.values(props)) {
    if (typeof v === 'string' && (/@/.test(v) || /\+?\d{10,}/.test(v))) throw E.badRequest('Event properties must not contain email addresses or phone numbers');
  }
  const doc = await col('analytics_events').insertOne({ _id: newId(), ...req.body, userId: req.user ? req.user._id : null, receivedAt: now(), occurredAt: req.body.occurredAt || now() });
  res.status(202).json({ _id: doc._id, accepted: true });
});

admin.get('/analytics/events/summary', {
  summary: 'Event counts and the registration funnel for a date range', roles: ['admin', 'finance'],
  query: Joi.object({ from: Joi.date().iso(), to: Joi.date().iso() }),
}, async (req, res) => {
  const f = {};
  if (req.query.from || req.query.to) {
    f.occurredAt = {};
    if (req.query.from) f.occurredAt.$gte = req.query.from;
    if (req.query.to) f.occurredAt.$lte = req.query.to;
  }
  const events = await col('analytics_events').find(f);
  const byName = {};
  const visitors = new Set();
  for (const e of events) { byName[e.name] = (byName[e.name] || 0) + 1; visitors.add(e.anonymousId); }
  const steps = ['registration_started', 'registration_submitted', 'checkout_started', 'payment_success'];
  const funnel = steps.map((s, i) => {
    const count = byName[s] || 0;
    const prev = i === 0 ? null : byName[steps[i - 1]] || 0;
    return { step: s, count, conversionFromPrevious: prev ? Math.round((count / prev) * 1000) / 10 : null };
  });
  res.json({ total: events.length, uniqueVisitors: visitors.size, byName, funnel });
});

module.exports = { routers: [pub.router, admin.router], EVENT_NAMES, PARTNER_TIERS };
