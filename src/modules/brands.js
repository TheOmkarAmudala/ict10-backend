'use strict';
const Joi = require('joi');
const { col } = require('../db');
const { createRouter } = require('../lib/registry');
const { now, newId, nextRef, paginate, pick } = require('../lib/util');
const S = require('../lib/schemas');
const E = require('../lib/errors');
const { audit } = require('../lib/audit');
const { assertBrandAccess, isAdmin } = require('../lib/auth');

const brands = createRouter('/brands', 'Brands & Marketplace');
const market = createRouter('/marketplace', 'Brands & Marketplace');
const pkgs = createRouter('/sponsorship-packages', 'Brands & Marketplace');
const enq = createRouter('/enquiries', 'Brands & Marketplace');
const admin = createRouter('/admin', 'Admin: Brand & Sales CRM');

const PLATFORMS = ['instagram', 'youtube', 'facebook', 'x', 'snapchat', 'sharechat', 'moj', 'josh', 'other'];
const CREATOR_ROLES = ['icon_player', 'female_brand_icon', 'core_creator', 'additional_creator'];
const REACH_DISCLAIMER = 'Follower counts are verified snapshots with an as-of date. Summed followers are not unique reach, and past metrics do not guarantee campaign results.';

/* ---------------- Brand accounts ---------------- */
brands.post('', {
  summary: 'Create a brand or agency account (brand users)', roles: ['brand'],
  body: Joi.object({
    legalName: Joi.string().max(200).required(), displayName: Joi.string().max(120), type: Joi.string().valid('brand', 'agency').default('brand'),
    businessEmail: Joi.string().email().required(), gstin: Joi.string().pattern(/^[0-9]{2}[A-Z0-9]{13}$/), website: Joi.string().uri(),
    category: Joi.string().max(80).required(), address: S.address, authorityConfirmed: Joi.boolean().valid(true).required()
      .description('The user confirms they are authorised to act for this brand'),
    clientBrandNames: Joi.array().items(Joi.string().max(200)).max(50).when('type', { is: 'agency', otherwise: Joi.forbidden() }),
  }),
}, async (req, res) => {
  const doc = await col('brand_accounts').insertOne({
    _id: newId(), ...req.body, verification: { status: 'pending_documents', documents: [] }, ownerUserId: req.user._id, memberUserIds: [req.user._id], createdAt: now(),
  });
  await col('users').updateOne({ _id: req.user._id }, { $push: { brandIds: doc._id } });
  await audit(req.user, 'brand.create', 'brand_account', doc._id, { after: doc });
  res.status(201).json(doc);
});

brands.get('/me', { summary: 'Brand accounts I can act for', roles: ['brand'] }, async (req, res) => {
  res.json({ items: await col('brand_accounts').find({ _id: { $in: req.user.brandIds || [] } }) });
});

brands.post('/:id/documents', {
  summary: 'Attach a verification document (GST certificate, incorporation, authority letter)', roles: ['brand', 'admin'], params: S.idParam,
  body: Joi.object({ type: Joi.string().valid('gst_certificate', 'incorporation', 'authority_letter', 'agency_mandate', 'other').required(), assetId: S.id.required().description('Id of a file uploaded through /media/uploads') }),
}, async (req, res) => {
  assertBrandAccess(req.user, req.params.id);
  const b = await col('brand_accounts').findOne({ _id: req.params.id });
  if (!b) throw E.notFound('Brand');
  const asset = await col('media_assets').findOne({ _id: req.body.assetId, uploadedBy: req.user._id });
  if (!asset) throw E.badRequest('Upload the file first, then attach its asset id');
  const docEntry = { _id: newId(), ...req.body, uploadedBy: req.user._id, at: now() };
  const after = await col('brand_accounts').findOneAndUpdate({ _id: b._id }, { $push: { 'verification.documents': docEntry }, $set: { 'verification.status': 'under_review' } });
  res.status(201).json(after);
});

admin.post('/brands/:id/verify', {
  summary: 'Verify or reject a brand account', roles: ['admin'], params: S.idParam,
  body: Joi.object({ decision: Joi.string().valid('verified', 'rejected', 'needs_more_info').required(), reason: Joi.string().max(500) }),
}, async (req, res) => {
  const b = await col('brand_accounts').findOne({ _id: req.params.id });
  if (!b) throw E.notFound('Brand');
  if (req.body.decision === 'verified' && !b.verification.documents.length) throw E.unprocessable('No verification documents on file');
  const after = await col('brand_accounts').findOneAndUpdate({ _id: b._id }, { $set: { 'verification.status': req.body.decision, 'verification.reason': req.body.reason || null, 'verification.decidedBy': req.user._id, 'verification.decidedAt': now() } });
  await audit(req.user, 'brand.verify', 'brand_account', b._id, { before: b.verification.status, after: req.body.decision, reason: req.body.reason });
  res.json(after);
});

admin.get('/brands', { summary: 'Brand accounts', roles: ['admin'], query: Joi.object({ status: Joi.string(), ...S.paging }) }, async (req, res) => {
  const f = req.query.status ? { 'verification.status': req.query.status } : {};
  res.json(await paginate(col('brand_accounts'), f, req.query));
});

/* ---------------- Creators ---------------- */
const handleSchema = Joi.object({
  platform: Joi.string().valid(...PLATFORMS).required(), handle: Joi.string().max(100).required(), url: Joi.string().uri(),
  followers: Joi.number().integer().min(0).required(), avgViews: Joi.number().integer().min(0), engagementRate: Joi.number().min(0).max(100),
  asOf: Joi.date().iso().required(), source: Joi.string().max(200).required().description('Where the figure came from, e.g. platform insights screenshot'),
});

admin.post('/creators', {
  summary: 'Add a creator profile to a franchise influencer unit', roles: ['admin'],
  body: Joi.object({
    name: Joi.string().max(120).required(), franchiseId: S.id.required(), seasonId: S.id.required(), role: Joi.string().valid(...CREATOR_ROLES).required(),
    userId: S.id, registrationId: S.id, region: Joi.string().max(80), languages: Joi.array().items(Joi.string().max(30)).max(10).default([]),
    categories: Joi.array().items(Joi.string().max(40)).max(10).default([]), handles: Joi.array().items(handleSchema).min(1).required(),
    audienceGeography: Joi.object().pattern(Joi.string(), Joi.number().min(0).max(100)), portfolio: Joi.array().items(Joi.object({ title: Joi.string().max(200), url: Joi.string().uri(), brand: Joi.string().max(120), permissionConfirmed: Joi.boolean().valid(true).required() })).default([]),
    available: Joi.boolean().default(true), consentToListing: Joi.boolean().valid(true).required(),
  }),
}, async (req, res) => {
  const fr = await col('franchises').findOne({ _id: req.body.franchiseId });
  if (!fr) throw E.badRequest('Unknown franchise');
  if (req.body.registrationId) {
    const reg = await col('registrations').findOne({ _id: req.body.registrationId });
    if (!reg) throw E.badRequest('Unknown registration');
    if (reg.isMinor) throw E.unprocessable('Minors cannot be listed in the brand marketplace');
  }
  const doc = await col('creator_profiles').insertOne({ _id: newId(), ...req.body, verification: { status: 'verified', by: req.user._id, at: now() }, status: 'active', createdAt: now() });
  await col('audience_snapshots').insertMany(req.body.handles.map((h) => ({ _id: newId(), creatorId: doc._id, ...h, recordedBy: req.user._id, recordedAt: now() })));
  await audit(req.user, 'creator.create', 'creator_profile', doc._id, { after: doc });
  res.status(201).json(doc);
});

admin.patch('/creators/:id', {
  summary: 'Update a creator profile or record a new audience snapshot', roles: ['admin'], params: S.idParam,
  body: Joi.object({ role: Joi.string().valid(...CREATOR_ROLES), region: Joi.string(), languages: Joi.array().items(Joi.string()), categories: Joi.array().items(Joi.string()), handles: Joi.array().items(handleSchema).min(1), available: Joi.boolean(), status: Joi.string().valid('active', 'inactive') }).min(1),
}, async (req, res) => {
  const before = await col('creator_profiles').findOne({ _id: req.params.id });
  if (!before) throw E.notFound('Creator');
  const after = await col('creator_profiles').findOneAndUpdate({ _id: before._id }, { $set: { ...req.body, updatedAt: now() } });
  if (req.body.handles) await col('audience_snapshots').insertMany(req.body.handles.map((h) => ({ _id: newId(), creatorId: before._id, ...h, recordedBy: req.user._id, recordedAt: now() })));
  await audit(req.user, 'creator.update', 'creator_profile', before._id, { before, after });
  res.json(after);
});

const publicCreator = (c) => ({
  ...pick(c, ['_id', 'name', 'franchiseId', 'seasonId', 'role', 'region', 'languages', 'categories', 'handles', 'audienceGeography', 'portfolio', 'available']),
  totalFollowers: c.handles.reduce((a, h) => a + h.followers, 0),
});

market.get('/creators', {
  summary: 'Discover verified creators (filters: region, language, category, platform, audience size, role, availability)', roles: ['brand', 'admin'],
  query: Joi.object({
    franchiseId: S.id, seasonId: S.id, region: Joi.string(), language: Joi.string(), category: Joi.string(), platform: Joi.string().valid(...PLATFORMS),
    role: Joi.string().valid(...CREATOR_ROLES), minFollowers: Joi.number().integer().min(0), maxFollowers: Joi.number().integer().min(0), available: Joi.boolean(), ...S.paging,
  }),
}, async (req, res) => {
  const q = req.query;
  const f = { status: 'active', 'verification.status': 'verified' };
  for (const k of ['franchiseId', 'seasonId', 'region', 'role', 'available']) if (q[k] !== undefined) f[k] = q[k];
  if (q.language) f.languages = q.language;
  if (q.category) f.categories = q.category;
  if (q.platform) f['handles.platform'] = q.platform;
  let items = (await col('creator_profiles').find(f, { sort: { name: 1 } })).map(publicCreator);
  if (q.minFollowers !== undefined) items = items.filter((c) => c.totalFollowers >= q.minFollowers);
  if (q.maxFollowers !== undefined) items = items.filter((c) => c.totalFollowers <= q.maxFollowers);
  const total = items.length;
  const page = q.page || 1; const limit = q.limit || 20;
  res.json({ items: items.slice((page - 1) * limit, page * limit), page, limit, total, disclaimer: REACH_DISCLAIMER });
});

market.get('/creators/:id', { summary: 'Creator profile with audience history', roles: ['brand', 'admin'], params: S.idParam }, async (req, res) => {
  const c = await col('creator_profiles').findOne({ _id: req.params.id, status: 'active' });
  if (!c) throw E.notFound('Creator');
  const history = await col('audience_snapshots').find({ creatorId: c._id }, { sort: { asOf: -1 }, limit: 50 });
  res.json({ ...publicCreator(c), audienceHistory: history.map((h) => pick(h, ['platform', 'handle', 'followers', 'avgViews', 'engagementRate', 'asOf', 'source'])), disclaimer: REACH_DISCLAIMER });
});

market.get('/teams/:id', { summary: 'Franchise influencer unit with aggregate audience', roles: ['brand', 'admin'], params: S.idParam, query: Joi.object({ seasonId: S.id }) }, async (req, res) => {
  const fr = await col('franchises').findOne({ _id: req.params.id });
  if (!fr) throw E.notFound('Franchise');
  const f = { franchiseId: fr._id, status: 'active', 'verification.status': 'verified' };
  if (req.query.seasonId) f.seasonId = req.query.seasonId;
  const creators = (await col('creator_profiles').find(f)).map(publicCreator);
  const byPlatform = {};
  let oldest = null;
  for (const c of creators) for (const h of c.handles) {
    byPlatform[h.platform] = (byPlatform[h.platform] || 0) + h.followers;
    const d = new Date(h.asOf); if (!oldest || d < oldest) oldest = d;
  }
  res.json({
    franchise: pick(fr, ['_id', 'name', 'code', 'region', 'logoUrl']), creators,
    aggregate: { creatorCount: creators.length, summedFollowers: Object.values(byPlatform).reduce((a, b) => a + b, 0), byPlatform, asOf: oldest },
    disclaimer: REACH_DISCLAIMER,
  });
});

market.post('/shortlists', { summary: 'Add a creator to my shortlist', roles: ['brand'], body: Joi.object({ creatorId: S.id.required(), note: Joi.string().max(300) }) }, async (req, res) => {
  if (!(await col('creator_profiles').findOne({ _id: req.body.creatorId }))) throw E.notFound('Creator');
  const doc = await col('shortlists').insertOne({ _id: newId(), userId: req.user._id, ...req.body, createdAt: now() });
  res.status(201).json(doc);
});

market.get('/shortlists', { summary: 'My shortlist', roles: ['brand'] }, async (req, res) => {
  const list = await col('shortlists').find({ userId: req.user._id });
  const creators = await col('creator_profiles').find({ _id: { $in: list.map((s) => s.creatorId) } });
  const byId = Object.fromEntries(creators.map((c) => [c._id, publicCreator(c)]));
  res.json({ items: list.map((s) => ({ ...s, creator: byId[s.creatorId] || null })) });
});

market.delete('/shortlists/:id', { summary: 'Remove from my shortlist', roles: ['brand'], params: S.idParam }, async (req, res) => {
  const r = await col('shortlists').deleteOne({ _id: req.params.id, userId: req.user._id });
  if (!r.deletedCount) throw E.notFound('Shortlist entry');
  res.status(204).end();
});

market.get('/compare', {
  summary: 'Compare up to four creators side by side', roles: ['brand', 'admin'],
  query: Joi.object({ ids: Joi.string().required().description('Comma-separated creator ids (2 to 4)') }),
}, async (req, res) => {
  const ids = Array.from(new Set(req.query.ids.split(',').map((s) => s.trim()).filter(Boolean)));
  if (ids.length < 2 || ids.length > 4) throw E.badRequest('Compare between 2 and 4 creators');
  const list = await col('creator_profiles').find({ _id: { $in: ids }, status: 'active' });
  if (list.length !== ids.length) throw E.notFound('Creator');
  res.json({ items: list.map(publicCreator), disclaimer: REACH_DISCLAIMER });
});

/* ---------------- Packages and enquiries ---------------- */
pkgs.get('', { summary: 'Sponsorship packages (indicative starting tiers)', query: Joi.object({ seasonId: S.id }) }, async (req, res) => {
  const f = { status: 'active' };
  if (req.query.seasonId) f.seasonId = req.query.seasonId;
  const items = await col('sponsorship_packages').find(f, { sort: { pricePaise: 1 } });
  res.json({ items, note: 'Prices are indicative starting tiers before GST. Final deliverables, quantities, dates, exclusivity, usage rights and price are set in a written proposal.' });
});

admin.post('/sponsorship-packages', {
  summary: 'Create a sponsorship package', roles: ['admin'],
  body: Joi.object({
    seasonId: S.id.required(), code: Joi.string().max(30).required(), name: Joi.string().max(120).required(), pricePaise: S.paise.required(),
    gstRatePct: Joi.number().min(0).max(28).required(), summary: Joi.string().max(1000).required(),
    inventory: Joi.array().items(Joi.object({ item: Joi.string().max(200).required(), quantity: Joi.number().integer().min(1).required(), platform: Joi.string().max(40) })).min(1).required(),
    maxSold: Joi.number().integer().min(1), exclusivityCategories: Joi.boolean().default(true), status: Joi.string().valid('active', 'inactive').default('active'),
  }),
}, async (req, res) => {
  const doc = await col('sponsorship_packages').insertOne({ _id: newId(), ...req.body, createdAt: now() });
  await audit(req.user, 'package.create', 'sponsorship_package', doc._id, { after: doc });
  res.status(201).json(doc);
});

admin.patch('/sponsorship-packages/:id', {
  summary: 'Update a sponsorship package', roles: ['admin'], params: S.idParam,
  body: Joi.object({ name: Joi.string(), pricePaise: S.paise, summary: Joi.string(), maxSold: Joi.number().integer().min(1), status: Joi.string().valid('active', 'inactive') }).min(1),
}, async (req, res) => {
  const before = await col('sponsorship_packages').findOne({ _id: req.params.id });
  if (!before) throw E.notFound('Package');
  const after = await col('sponsorship_packages').findOneAndUpdate({ _id: before._id }, { $set: req.body });
  await audit(req.user, 'package.update', 'sponsorship_package', before._id, { before, after });
  res.json(after);
});

enq.post('', {
  summary: 'Brand enquiry form (public)', optionalAuth: true,
  body: Joi.object({
    name: Joi.string().max(120).required(), company: Joi.string().max(200).required(), email: Joi.string().email().required(), mobile: S.mobile,
    interest: Joi.string().valid('package', 'custom', 'league_partner', 'media', 'other').required(), packageId: S.id, budgetRange: Joi.string().max(60),
    message: Joi.string().max(3000).required(), consentToContact: Joi.boolean().valid(true).required(),
  }),
}, async (req, res) => {
  const doc = await col('enquiries').insertOne({ _id: newId(), ref: await nextRef('ENQ'), ...req.body, userId: req.user ? req.user._id : null, stage: 'new', createdAt: now() });
  res.status(201).json(pick(doc, ['_id', 'ref', 'stage', 'createdAt']));
});

admin.get('/enquiries', { summary: 'Brand leads pipeline', roles: ['admin'], query: Joi.object({ stage: Joi.string(), ...S.paging }) }, async (req, res) => {
  const f = req.query.stage ? { stage: req.query.stage } : {};
  res.json(await paginate(col('enquiries'), f, req.query));
});

admin.patch('/enquiries/:id', {
  summary: 'Move a lead through the pipeline', roles: ['admin'], params: S.idParam,
  body: Joi.object({ stage: Joi.string().valid('new', 'contacted', 'proposal', 'negotiation', 'won', 'lost').required(), note: Joi.string().max(1000), ownerUserId: S.id }),
}, async (req, res) => {
  const before = await col('enquiries').findOne({ _id: req.params.id });
  if (!before) throw E.notFound('Enquiry');
  const { note, ...set } = req.body;
  const after = await col('enquiries').findOneAndUpdate({ _id: before._id }, { $set: { ...set, updatedAt: now() }, $push: { history: { at: now(), by: req.user._id, from: before.stage, to: set.stage, note: note || null } } });
  res.json(after);
});

module.exports = { routers: [brands.router, market.router, pkgs.router, enq.router, admin.router], REACH_DISCLAIMER, isAdmin };
