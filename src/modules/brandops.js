'use strict';
const Joi = require('joi');
const { col } = require('../db');
const { createRouter } = require('../lib/registry');
const { now, newId, nextRef, paginate, pick } = require('../lib/util');
const S = require('../lib/schemas');
const E = require('../lib/errors');
const { audit } = require('../lib/audit');
const { sendMessage } = require('../lib/notify');
const { assertBrandAccess, isAdmin, hasRole } = require('../lib/auth');

const brands = createRouter('/brands', 'Brands & Marketplace');
const market = createRouter('/marketplace', 'Brands & Marketplace');
const creators = createRouter('/creators', 'Brands & Marketplace');
const benefits = createRouter('/sponsorship-benefits', 'Brands & Marketplace');
const admin = createRouter('/admin', 'Admin: Brand & Sales CRM');

const HOLD_DAYS = 7;

async function loadBrand(user, id, { verified = false } = {}) {
  assertBrandAccess(user, id);
  const b = await col('brand_accounts').findOne({ _id: id });
  if (!b) throw E.notFound('Brand');
  if (verified && b.verification.status !== 'verified' && !isAdmin(user)) throw E.forbidden('This brand account must be verified first');
  return b;
}

/* ---------------- Brand team ---------------- */
brands.get('/:id/members', { summary: 'People who can act for this brand account', roles: ['brand', 'admin'], params: S.idParam }, async (req, res) => {
  const b = await loadBrand(req.user, req.params.id);
  const users = await col('users').find({ _id: { $in: b.memberUserIds || [] } });
  res.json({ items: users.map((u) => ({ userId: u._id, name: u.name, email: u.email || null, owner: u._id === b.ownerUserId })) });
});

brands.post('/:id/members', {
  summary: 'Add a colleague to the brand account (owner only; they need a brand login)', roles: ['brand', 'admin'], params: S.idParam,
  body: Joi.object({ email: Joi.string().email().lowercase().required() }),
}, async (req, res) => {
  const b = await loadBrand(req.user, req.params.id);
  if (b.ownerUserId !== req.user._id && !isAdmin(req.user)) throw E.forbidden('Only the account owner can add people');
  const u = await col('users').findOne({ email: req.body.email });
  if (!u || !(u.roles || []).includes('brand')) throw E.unprocessable('That person needs a brand login with this email first');
  if ((b.memberUserIds || []).includes(u._id)) throw E.conflict('Already a member');
  await col('brand_accounts').updateOne({ _id: b._id }, { $push: { memberUserIds: u._id } });
  await col('users').updateOne({ _id: u._id }, { $push: { brandIds: b._id } });
  await audit(req.user, 'brand.member.add', 'brand_account', b._id, { after: { userId: u._id } });
  await sendMessage({ userId: u._id, subject: 'Added to a brand account', body: `You can now act for ${b.displayName || b.legalName} on ICL T10.` });
  res.status(201).json({ userId: u._id, name: u.name });
});

brands.delete('/:id/members/:userId', {
  summary: 'Remove a colleague from the brand account (owner only)', roles: ['brand', 'admin'], params: Joi.object({ id: S.id.required(), userId: S.id.required() }),
}, async (req, res) => {
  const b = await loadBrand(req.user, req.params.id);
  if (b.ownerUserId !== req.user._id && !isAdmin(req.user)) throw E.forbidden('Only the account owner can remove people');
  if (req.params.userId === b.ownerUserId) throw E.unprocessable('The owner cannot be removed');
  if (!(b.memberUserIds || []).includes(req.params.userId)) throw E.notFound('Member');
  await col('brand_accounts').updateOne({ _id: b._id }, { $pull: { memberUserIds: req.params.userId } });
  await col('users').updateOne({ _id: req.params.userId }, { $pull: { brandIds: b._id } });
  await audit(req.user, 'brand.member.remove', 'brand_account', b._id, { before: { userId: req.params.userId } });
  res.status(204).end();
});

/* ---------------- Agency clients ---------------- */
brands.post('/:id/clients', {
  summary: 'Agency: register a client brand with its signed mandate', roles: ['brand', 'admin'], params: S.idParam,
  body: Joi.object({ clientLegalName: Joi.string().max(200).required(), clientDisplayName: Joi.string().max(120), category: Joi.string().max(80).required(), mandateAssetId: S.id.required(), mandateValidUntil: Joi.date().iso().greater('now').required() }),
}, async (req, res) => {
  const b = await loadBrand(req.user, req.params.id);
  if (b.type !== 'agency') throw E.unprocessable('Only agency accounts can add clients');
  const a = await col('media_assets').findOne({ _id: req.body.mandateAssetId });
  if (!a || !a.scan || a.scan.status !== 'clean') throw E.badRequest('Upload the signed mandate first, then attach its asset id');
  const doc = await col('agency_clients').insertOne({ _id: newId(), agencyId: b._id, ...req.body, status: 'pending_review', addedBy: req.user._id, createdAt: now() });
  await audit(req.user, 'agency.client.add', 'agency_client', doc._id, { after: doc });
  res.status(201).json(doc);
});

brands.get('/:id/clients', { summary: 'Agency: my client brands and mandate status', roles: ['brand', 'admin'], params: S.idParam }, async (req, res) => {
  const b = await loadBrand(req.user, req.params.id);
  const list = await col('agency_clients').find({ agencyId: b._id }, { sort: { createdAt: -1 } });
  const t = Date.now();
  res.json({ items: list.map((c) => ({ ...c, mandateExpired: new Date(c.mandateValidUntil).getTime() < t })) });
});

admin.post('/agency-clients/:id/review', {
  summary: 'Approve or reject an agency’s client mandate', roles: ['admin'], params: S.idParam,
  body: Joi.object({ decision: Joi.string().valid('approved', 'rejected').required(), reason: Joi.string().max(500).when('decision', { is: 'rejected', then: Joi.required() }) }),
}, async (req, res) => {
  const c = await col('agency_clients').findOne({ _id: req.params.id });
  if (!c) throw E.notFound('Agency client');
  if (c.status !== 'pending_review') throw E.conflict(`Already ${c.status}`);
  const after = await col('agency_clients').findOneAndUpdate({ _id: c._id }, { $set: { status: req.body.decision, reviewReason: req.body.reason || null, reviewedBy: req.user._id, reviewedAt: now() } });
  await audit(req.user, `agency.client.${req.body.decision}`, 'agency_client', c._id, { before: c.status, after: req.body.decision, reason: req.body.reason });
  res.json(after);
});

/* ---------------- Questions about creators ---------------- */
async function loadCreator(id) {
  const c = await col('creator_profiles').findOne({ _id: id });
  if (!c || c.status !== 'active') throw E.notFound('Creator');
  return c;
}

market.post('/creators/:id/questions', {
  summary: 'Ask the league a question about a creator (verified brands)', roles: ['brand'], params: S.idParam,
  body: Joi.object({ brandId: S.id.required(), question: Joi.string().trim().min(10).max(1000).required(), private: Joi.boolean().default(true) }),
}, async (req, res) => {
  await loadBrand(req.user, req.body.brandId, { verified: true });
  const c = await loadCreator(req.params.id);
  const doc = await col('creator_questions').insertOne({ _id: newId(), creatorId: c._id, brandId: req.body.brandId, askedBy: req.user._id, question: req.body.question, private: req.body.private, status: 'open', answer: null, createdAt: now() });
  res.status(201).json(doc);
});

market.get('/creators/:id/questions', {
  summary: 'Questions about a creator: your brand’s own, plus answered public ones', roles: ['brand', 'admin'], params: S.idParam,
}, async (req, res) => {
  const c = await loadCreator(req.params.id);
  const f = isAdmin(req.user) ? { creatorId: c._id } : { creatorId: c._id, $or: [{ brandId: { $in: req.user.brandIds || [] } }, { private: false, status: 'answered' }] };
  const list = await col('creator_questions').find(f, { sort: { createdAt: -1 } });
  res.json({ items: list.map((q) => (isAdmin(req.user) || (req.user.brandIds || []).includes(q.brandId) ? q : pick(q, ['_id', 'question', 'answer', 'answeredAt']))) });
});

admin.post('/creator-questions/:id/answer', {
  summary: 'Answer a brand’s question about a creator', roles: ['admin'], params: S.idParam,
  body: Joi.object({ answer: Joi.string().trim().min(2).max(2000).required(), private: Joi.boolean() }),
}, async (req, res) => {
  const q = await col('creator_questions').findOne({ _id: req.params.id });
  if (!q) throw E.notFound('Question');
  const set = { answer: req.body.answer, status: 'answered', answeredBy: req.user._id, answeredAt: now() };
  if (req.body.private !== undefined) set.private = req.body.private;
  const after = await col('creator_questions').findOneAndUpdate({ _id: q._id }, { $set: set });
  await sendMessage({ userId: q.askedBy, subject: 'Your question was answered', body: req.body.answer, category: 'marketplace' });
  res.json(after);
});

/* ---------------- Discovery calls ---------------- */
market.post('/discovery-calls', {
  summary: 'Request a discovery call with the partnerships team about a creator, team or package', roles: ['brand'],
  body: Joi.object({
    brandId: S.id.required(), topic: Joi.string().valid('creator', 'team', 'package', 'general').required(), creatorId: S.id, franchiseId: S.id, packageId: S.id,
    preferredSlots: Joi.array().items(Joi.date().iso().greater('now')).min(1).max(5).required(), agenda: Joi.string().max(1000), attendees: Joi.number().integer().min(1).max(20).default(1),
  }),
}, async (req, res) => {
  const b = await loadBrand(req.user, req.body.brandId, { verified: true });
  if (req.body.creatorId) await loadCreator(req.body.creatorId);
  if (req.body.franchiseId && !(await col('franchises').findOne({ _id: req.body.franchiseId }))) throw E.badRequest('Unknown team');
  const open = await col('discovery_calls').countDocuments({ brandId: b._id, status: { $in: ['requested', 'scheduled'] } });
  if (open >= 5) throw E.tooMany('This brand already has five open call requests');
  const doc = await col('discovery_calls').insertOne({ _id: newId(), ref: await nextRef('DC', 'discovery_call'), ...req.body, status: 'requested', scheduledAt: null, requestedBy: req.user._id, history: [{ at: now(), status: 'requested', by: req.user._id }], createdAt: now() });
  res.status(201).json(doc);
});

market.get('/discovery-calls', {
  summary: 'Discovery calls (brands: their own; admins: all)', roles: ['brand', 'admin'],
  query: Joi.object({ brandId: S.id, status: Joi.string().valid('requested', 'scheduled', 'completed', 'cancelled'), ...S.paging }),
}, async (req, res) => {
  const f = {};
  if (req.query.status) f.status = req.query.status;
  if (req.query.brandId) { assertBrandAccess(req.user, req.query.brandId); f.brandId = req.query.brandId; } else if (!isAdmin(req.user)) f.brandId = { $in: req.user.brandIds || [] };
  res.json(await paginate(col('discovery_calls'), f, req.query, { createdAt: -1 }));
});

const CALL_FLOW = { requested: ['scheduled', 'cancelled'], scheduled: ['completed', 'cancelled', 'scheduled'] };
admin.patch('/discovery-calls/:id', {
  summary: 'Schedule, complete or cancel a discovery call', roles: ['admin'], params: S.idParam,
  body: Joi.object({
    status: Joi.string().valid('scheduled', 'completed', 'cancelled').required(), scheduledAt: Joi.date().iso().when('status', { is: 'scheduled', then: Joi.required() }),
    meetingLink: Joi.string().uri({ scheme: ['https'] }), notes: Joi.string().max(2000), reason: Joi.string().max(300).when('status', { is: 'cancelled', then: Joi.required() }),
  }),
}, async (req, res) => {
  const c = await col('discovery_calls').findOne({ _id: req.params.id });
  if (!c) throw E.notFound('Discovery call');
  if (!(CALL_FLOW[c.status] || []).includes(req.body.status)) throw E.unprocessable(`A ${c.status} call cannot move to ${req.body.status}`);
  const { reason, ...set } = req.body;
  const after = await col('discovery_calls').findOneAndUpdate({ _id: c._id }, { $set: { ...set, handledBy: req.user._id, updatedAt: now() }, $push: { history: { at: now(), status: req.body.status, by: req.user._id, reason: reason || null } } });
  if (req.body.status === 'scheduled') await sendMessage({ userId: c.requestedBy, subject: 'Discovery call scheduled', body: `Your call ${c.ref} is booked for ${new Date(req.body.scheduledAt).toISOString()}.`, category: 'marketplace' });
  res.json(after);
});

/* ---------------- Creator self-service portfolio ---------------- */
async function myCreator(user) {
  const c = await col('creator_profiles').findOne({ userId: user._id });
  if (!c) throw E.notFound('Creator profile linked to your account');
  return c;
}

creators.get('/me', { summary: 'My creator profile, audience snapshots and enquiries about me', auth: true }, async (req, res) => {
  const c = await myCreator(req.user);
  const [snaps, shortlisted, questions] = await Promise.all([
    col('audience_snapshots').find({ creatorId: c._id }, { sort: { recordedAt: -1 }, limit: 20 }),
    col('shortlists').countDocuments({ creatorId: c._id }),
    col('creator_questions').countDocuments({ creatorId: c._id }),
  ]);
  res.json({ profile: c, audienceHistory: snaps, interest: { shortlistedBy: shortlisted, questions } });
});

creators.post('/me/portfolio', {
  summary: 'Add a past brand collaboration to my portfolio (the league reviews it before it shows)', auth: true,
  body: Joi.object({ title: Joi.string().max(200).required(), url: Joi.string().uri({ scheme: ['https'] }).required(), brand: Joi.string().max(120).required(), year: Joi.number().integer().min(2000).max(2100), permissionConfirmed: Joi.boolean().valid(true).required().description('I have the brand’s permission to show this work') }),
}, async (req, res) => {
  const c = await myCreator(req.user);
  if ((c.pendingPortfolio || []).length + (c.portfolio || []).length >= 30) throw E.unprocessable('Portfolio is full (30 items)');
  const item = { _id: newId(), ...req.body, status: 'pending_review', submittedAt: now() };
  await col('creator_profiles').updateOne({ _id: c._id }, { $push: { pendingPortfolio: item } });
  res.status(201).json(item);
});

admin.post('/creators/:id/portfolio/:itemId/review', {
  summary: 'Approve or reject a creator’s portfolio item', roles: ['admin'], params: Joi.object({ id: S.id.required(), itemId: S.id.required() }),
  body: Joi.object({ decision: Joi.string().valid('approve', 'reject').required(), reason: Joi.string().max(300) }),
}, async (req, res) => {
  const c = await col('creator_profiles').findOne({ _id: req.params.id });
  if (!c) throw E.notFound('Creator');
  const item = (c.pendingPortfolio || []).find((p) => p._id === req.params.itemId);
  if (!item) throw E.notFound('Portfolio item');
  const update = { $pull: { pendingPortfolio: { _id: item._id } } };
  if (req.body.decision === 'approve') update.$push = { portfolio: { ...pick(item, ['_id', 'title', 'url', 'brand', 'year', 'permissionConfirmed']), approvedBy: req.user._id, approvedAt: now() } };
  const after = await col('creator_profiles').findOneAndUpdate({ _id: c._id }, update);
  await audit(req.user, `creator.portfolio.${req.body.decision}`, 'creator_profile', c._id, { after: { itemId: item._id }, reason: req.body.reason });
  if (c.userId) await sendMessage({ userId: c.userId, subject: `Portfolio item ${req.body.decision === 'approve' ? 'approved' : 'not approved'}`, body: req.body.reason || item.title, category: 'marketplace' });
  res.json({ portfolio: after.portfolio || [], pendingPortfolio: after.pendingPortfolio || [] });
});

/* ---------------- Sponsorship benefits catalogue and holds ---------------- */
const CATEGORIES = ['jersey', 'ground_branding', 'broadcast', 'digital', 'hospitality', 'activation', 'naming_rights', 'other'];

async function reserved(benefitId, at = new Date()) {
  const holds = await col('benefit_holds').find({ benefitId, $or: [{ status: 'confirmed' }, { status: 'held', holdUntil: { $gt: at } }] });
  return holds.reduce((s, x) => s + x.quantity, 0);
}

admin.post('/sponsorship-benefits', {
  summary: 'Add a sponsorship benefit to the catalogue (logo placement, boundary boards, posts, hospitality)', roles: ['admin'],
  body: Joi.object({ seasonId: S.id.required(), franchiseId: S.id.allow(null).default(null), name: Joi.string().max(150).required(), category: Joi.string().valid(...CATEGORIES).required(), description: Joi.string().max(2000), unit: Joi.string().max(40).default('unit'), quantity: Joi.number().integer().min(1).max(100000).required(), indicativePricePaise: S.paise.min(0).required(), active: Joi.boolean().default(true) }),
}, async (req, res) => {
  if (!(await col('seasons').findOne({ _id: req.body.seasonId }))) throw E.badRequest('Unknown season');
  if (req.body.franchiseId && !(await col('franchises').findOne({ _id: req.body.franchiseId }))) throw E.badRequest('Unknown team');
  const doc = await col('sponsorship_benefits').insertOne({ _id: newId(), ...req.body, createdBy: req.user._id, createdAt: now() });
  await audit(req.user, 'benefit.create', 'sponsorship_benefit', doc._id, { after: doc });
  res.status(201).json(doc);
});

admin.patch('/sponsorship-benefits/:id', {
  summary: 'Update a catalogue benefit (price, quantity, availability)', roles: ['admin'], params: S.idParam,
  body: Joi.object({ name: Joi.string().max(150), description: Joi.string().max(2000), quantity: Joi.number().integer().min(0).max(100000), indicativePricePaise: S.paise.min(0), active: Joi.boolean() }).min(1),
}, async (req, res) => {
  const b = await col('sponsorship_benefits').findOne({ _id: req.params.id });
  if (!b) throw E.notFound('Benefit');
  if (req.body.quantity !== undefined && req.body.quantity < (await reserved(b._id))) throw E.unprocessable('Quantity cannot drop below what is already held or sold');
  const after = await col('sponsorship_benefits').findOneAndUpdate({ _id: b._id }, { $set: { ...req.body, updatedAt: now() } });
  await audit(req.user, 'benefit.update', 'sponsorship_benefit', b._id, { before: b, after });
  res.json(after);
});

benefits.get('', {
  summary: 'Sponsorship benefits with live availability (indicative prices before GST)',
  query: Joi.object({ seasonId: S.id, franchiseId: S.id, category: Joi.string().valid(...CATEGORIES) }),
}, async (req, res) => {
  const f = { active: true };
  for (const k of ['seasonId', 'franchiseId', 'category']) if (req.query[k]) f[k] = req.query[k];
  const list = await col('sponsorship_benefits').find(f, { sort: { category: 1, name: 1 } });
  const items = [];
  for (const b of list) items.push({ ...pick(b, ['_id', 'seasonId', 'franchiseId', 'name', 'category', 'description', 'unit', 'quantity', 'indicativePricePaise']), available: Math.max(0, b.quantity - (await reserved(b._id))) });
  res.json({ items, note: 'Prices are indicative and exclude GST. A hold reserves inventory for seven days while the partnerships team prepares a contract.' });
});

brands.post('/:id/benefit-holds', {
  summary: `Hold sponsorship inventory for ${HOLD_DAYS} days while a contract is prepared (verified brands)`, roles: ['brand', 'admin'], params: S.idParam,
  body: Joi.object({ benefitId: S.id.required(), quantity: Joi.number().integer().min(1).max(10000).required(), note: Joi.string().max(500) }),
}, async (req, res) => {
  const brand = await loadBrand(req.user, req.params.id, { verified: true });
  const b = await col('sponsorship_benefits').findOne({ _id: req.body.benefitId, active: true });
  if (!b) throw E.notFound('Benefit');
  const left = b.quantity - (await reserved(b._id));
  if (req.body.quantity > left) throw E.conflict(`Only ${Math.max(0, left)} ${b.unit} left`, { available: Math.max(0, left) });
  const doc = await col('benefit_holds').insertOne({ _id: newId(), ref: await nextRef('BH', 'benefit_hold'), brandId: brand._id, benefitId: b._id, quantity: req.body.quantity, note: req.body.note || null, indicativeTotalPaise: b.indicativePricePaise * req.body.quantity, status: 'held', holdUntil: new Date(Date.now() + HOLD_DAYS * 86400000), requestedBy: req.user._id, createdAt: now() });
  await audit(req.user, 'benefit.hold', 'benefit_hold', doc._id, { after: doc });
  res.status(201).json(doc);
});

brands.get('/:id/benefit-holds', { summary: 'My brand’s holds and confirmed benefits', roles: ['brand', 'admin'], params: S.idParam }, async (req, res) => {
  const brand = await loadBrand(req.user, req.params.id);
  const list = await col('benefit_holds').find({ brandId: brand._id }, { sort: { createdAt: -1 } });
  const t = new Date();
  res.json({ items: list.map((x) => ({ ...x, status: x.status === 'held' && x.holdUntil <= t ? 'expired' : x.status })) });
});

brands.post('/:id/benefit-holds/:holdId/release', {
  summary: 'Release a hold the brand no longer needs', roles: ['brand', 'admin'], params: Joi.object({ id: S.id.required(), holdId: S.id.required() }),
}, async (req, res) => {
  const brand = await loadBrand(req.user, req.params.id);
  const h = await col('benefit_holds').findOne({ _id: req.params.holdId, brandId: brand._id });
  if (!h) throw E.notFound('Hold');
  if (h.status !== 'held') throw E.conflict(`This hold is ${h.status}`);
  res.json(await col('benefit_holds').findOneAndUpdate({ _id: h._id }, { $set: { status: 'released', releasedBy: req.user._id, releasedAt: now() } }));
});

admin.post('/benefit-holds/:id/decision', {
  summary: 'Confirm a hold once the contract is signed, or decline it', roles: ['admin'], params: S.idParam,
  body: Joi.object({ decision: Joi.string().valid('confirm', 'decline').required(), contractRef: Joi.string().max(80).when('decision', { is: 'confirm', then: Joi.required() }), reason: Joi.string().max(500) }),
}, async (req, res) => {
  const h = await col('benefit_holds').findOne({ _id: req.params.id });
  if (!h) throw E.notFound('Hold');
  if (h.status !== 'held') throw E.conflict(`This hold is ${h.status}`);
  if (req.body.decision === 'confirm' && h.holdUntil <= new Date()) throw E.unprocessable('This hold has expired; ask the brand to hold the inventory again');
  const set = req.body.decision === 'confirm' ? { status: 'confirmed', contractRef: req.body.contractRef, confirmedAt: now() } : { status: 'declined', declineReason: req.body.reason || null };
  const after = await col('benefit_holds').findOneAndUpdate({ _id: h._id }, { $set: { ...set, decidedBy: req.user._id, decidedAt: now() } });
  await audit(req.user, `benefit.hold.${req.body.decision}`, 'benefit_hold', h._id, { before: h.status, after: set.status, reason: req.body.reason });
  await sendMessage({ userId: h.requestedBy, subject: `Sponsorship hold ${h.ref} ${set.status}`, body: req.body.reason || (req.body.contractRef ? `Contract ${req.body.contractRef}` : ''), category: 'marketplace' });
  res.json(after);
});

module.exports = { routers: [brands.router, market.router, creators.router, benefits.router, admin.router], reserved, HOLD_DAYS, hasRole };
