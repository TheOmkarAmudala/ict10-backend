'use strict';
const Joi = require('joi');
const config = require('../config');
const { col } = require('../db');
const { createRouter } = require('../lib/registry');
const { now, newId, paginate, pick, ageOn, toCsv } = require('../lib/util');
const S = require('../lib/schemas');
const E = require('../lib/errors');
const { audit } = require('../lib/audit');
const { isAdmin } = require('../lib/auth');
const { sendMessage } = require('../lib/notify');
const { resolveMapping } = require('../services/geo');
const { issueOtp, consumeOtp } = require('./auth');

const prod = createRouter('', 'Packages & Kit Products');
const reg = createRouter('/registrations', 'Registration');
const admin = createRouter('/admin', 'Admin: Registrations');
const players = createRouter('/players', 'Players (public)');

const CATEGORIES = ['player', 'fan', 'supporter', 'community'];
const SELECTION_NOTE = 'Registration and payment confirm participation and the kit package only. They do not guarantee selection into a squad or playing XI, followers, brand deals or earnings.';
const GENDERS = ['male', 'female', 'non_binary', 'other', 'prefer_not_to_say'];

/* ---------------- Products (kit / participation packages) ---------------- */
const productBody = {
  sku: Joi.string().uppercase().pattern(/^[A-Z0-9-]{3,30}$/), name: Joi.string().max(150), description: Joi.string().max(3000),
  seasonId: S.id, pricePaise: Joi.number().integer().min(100).max(10000000), gstRatePercent: Joi.number().min(0).max(28),
  priceIncludesGst: Joi.boolean(), inclusions: Joi.array().items(Joi.string().max(200)).max(30),
  kitVariants: Joi.array().items(Joi.object({ size: Joi.string().max(10).required(), stock: Joi.number().integer().min(0).required() })).max(20),
  fulfilment: Joi.object({ delivery: Joi.boolean(), collection: Joi.boolean(), dispatchSlaDays: Joi.number().integer().min(0).max(90), exchangeRules: Joi.string().max(1000) }),
  eligibleCategories: Joi.array().items(Joi.string().valid(...CATEGORIES)), active: Joi.boolean(),
};

prod.get('/products', { summary: 'Active registration and kit packages with price, inclusions and terms', query: Joi.object({ seasonId: S.id, category: Joi.string().valid(...CATEGORIES) }) }, async (req, res) => {
  const f = { active: true };
  if (req.query.seasonId) f.seasonId = req.query.seasonId;
  if (req.query.category) f.eligibleCategories = req.query.category;
  const items = await col('products').find(f, { sort: { pricePaise: 1 } });
  res.json({ items: items.map((p) => ({ ...p, kitVariants: (p.kitVariants || []).map((v) => ({ size: v.size, inStock: v.stock > 0 })) })), note: SELECTION_NOTE });
});

prod.post('/admin/products', {
  summary: 'Create a registration / kit package (SKU)', roles: ['admin'], tag: 'Admin: Registrations',
  body: Joi.object({ ...productBody, sku: productBody.sku.required(), name: productBody.name.required(), seasonId: productBody.seasonId.required(), pricePaise: productBody.pricePaise.required(), inclusions: productBody.inclusions.required() }),
}, async (req, res) => {
  const p = await col('products').insertOne({
    _id: newId(), gstRatePercent: 18, priceIncludesGst: true, kitVariants: [], eligibleCategories: CATEGORIES, active: false,
    fulfilment: { delivery: true, collection: true, dispatchSlaDays: 14 }, ...req.body, createdAt: now(),
  });
  await audit(req.user, 'product.create', 'product', p._id, { after: p });
  res.status(201).json(p);
});

prod.patch('/admin/products/:id', { summary: 'Update a package', roles: ['admin'], tag: 'Admin: Registrations', params: S.idParam, body: Joi.object(productBody).min(1) }, async (req, res) => {
  const before = await col('products').findOne({ _id: req.params.id });
  if (!before) throw E.notFound('Product');
  const after = await col('products').findOneAndUpdate({ _id: before._id }, { $set: { ...req.body, updatedAt: now() } });
  await audit(req.user, 'product.update', 'product', before._id, { before, after });
  res.json(after);
});

prod.post('/admin/products/:id/stock', {
  summary: 'Adjust kit stock for one size', roles: ['admin'], tag: 'Admin: Registrations', params: S.idParam,
  body: Joi.object({ size: Joi.string().max(10).required(), delta: Joi.number().integer().invalid(0).required(), reason: Joi.string().max(300).required() }),
}, async (req, res) => {
  const p = await col('products').findOne({ _id: req.params.id });
  if (!p) throw E.notFound('Product');
  const v = (p.kitVariants || []).find((x) => x.size === req.body.size);
  if (!v) throw E.badRequest('Unknown size');
  if (v.stock + req.body.delta < 0) throw E.conflict('Stock cannot go below zero');
  const i = p.kitVariants.indexOf(v);
  const after = await col('products').findOneAndUpdate(
    { _id: p._id, [`kitVariants.${i}.size`]: req.body.size, [`kitVariants.${i}.stock`]: { $gte: -req.body.delta } },
    { $inc: { [`kitVariants.${i}.stock`]: req.body.delta } },
  );
  if (!after) throw E.conflict('Stock changed meanwhile; try again');
  await audit(req.user, 'product.stock', 'product', p._id, { before: v, after: after.kitVariants.find((x) => x.size === req.body.size), reason: req.body.reason });
  res.json(after);
});

/* ---------------- Registration ---------------- */
const profileSchema = Joi.object({
  fullName: Joi.string().max(120).required(), dateOfBirth: Joi.date().iso().less('now').required(),
  gender: Joi.string().valid(...GENDERS).default('prefer_not_to_say'), photoUrl: Joi.string().uri(), email: Joi.string().email().lowercase(),
  preferredLanguage: Joi.string().valid('en', 'te').default('en'),
  socialHandles: Joi.object({ instagram: Joi.string().max(60), youtube: Joi.string().max(100), x: Joi.string().max(60), facebook: Joi.string().max(100) }),
});
const locationSchema = Joi.object({ stateId: S.id.required(), districtId: S.id.required(), city: Joi.string().max(100).required(), pincode: S.pincode.required(), preferredHubId: S.id });
const playerSchema = Joi.object({
  playingRole: Joi.string().valid('batter', 'bowler', 'all_rounder', 'wicket_keeper').required(),
  battingStyle: Joi.string().valid('right_hand', 'left_hand').required(),
  bowlingStyle: Joi.string().valid('none', 'right_arm_fast', 'right_arm_medium', 'left_arm_fast', 'left_arm_medium', 'off_spin', 'leg_spin', 'left_arm_orthodox', 'left_arm_wrist_spin').required(),
  experienceYears: Joi.number().integer().min(0).max(50).required(), preferredFormat: Joi.string().valid('T10', 'T20', 'ODI', 'any').default('T10'),
  availability: Joi.string().max(300), priorClub: Joi.string().max(150), heightCm: Joi.number().integer().min(100).max(230),
  skills: Joi.string().max(1000), videoLinks: Joi.array().items(Joi.string().uri()).max(5),
});
const kitSchema = Joi.object({
  productId: S.id.required(), size: Joi.string().max(10), fulfilmentMethod: Joi.string().valid('delivery', 'collection').required(),
  address: S.address.when('fulfilmentMethod', { is: 'delivery', then: Joi.required(), otherwise: Joi.forbidden() }),
});
const consentSchema = Joi.object({
  terms: Joi.boolean().valid(true).required(), privacy: Joi.boolean().valid(true).required(), refundPolicy: Joi.boolean(),
  mediaRelease: Joi.boolean().default(false), marketing: Joi.boolean().default(false), publicProfile: Joi.boolean().default(false),
});
const guardianSchema = Joi.object({ name: Joi.string().max(120).required(), mobile: S.mobile.required(), relationship: Joi.string().max(50).required(), email: Joi.string().email(), consentGiven: Joi.boolean().valid(true).required() });

async function policyVersions() {
  const keys = ['terms', 'privacy', 'refund', 'media_release'];
  const out = {};
  for (const k of keys) {
    const p = await col('policies').findOne({ key: k, status: 'published' }, { sort: { version: -1 } });
    out[k] = p ? p.version : null;
  }
  return out;
}

async function recordConsents(registration, consents, actorId, req, grantedBy = 'self') {
  const versions = await policyVersions();
  const versionFor = { terms: versions.terms, privacy: versions.privacy, refundPolicy: versions.refund, mediaRelease: versions.media_release };
  const docs = Object.entries(consents).map(([type, granted]) => ({
    _id: newId(), registrationId: registration._id, userId: registration.userId, type, granted: !!granted, policyVersion: versionFor[type] || null,
    grantedBy, actorId, ip: req.ip, at: now(),
  }));
  if (docs.length) await col('consent_records').insertMany(docs);
}

function effectiveVisibility(r) {
  if (!r.consents.publicProfile) return false;
  if (r.isMinor && !(r.guardian && r.guardian.verified)) return false;
  return true;
}

function canRead(user, r) { return isAdmin(user) || r.userId === user._id; }

async function loadOwn(req) {
  const r = await col('registrations').findOne({ _id: req.params.id });
  if (!r || !canRead(req.user, r)) throw E.notFound('Registration');
  return r;
}

reg.post('', {
  summary: 'Submit a registration (player, fan, supporter or community participant)',
  description: `Server resolves the team from the district (players cannot pick a team). Under-18s need a guardian, whose consent is then verified by OTP. ${SELECTION_NOTE}`,
  roles: ['player', 'fan'],
  body: Joi.object({
    seasonId: S.id.required(), category: Joi.string().valid(...CATEGORIES).required(),
    profile: profileSchema.required(), location: locationSchema.required(),
    emergencyContact: Joi.object({ name: Joi.string().max(120).required(), mobile: S.mobile.required(), relationship: Joi.string().max(50).required() }).required(),
    player: playerSchema.when('category', { is: 'player', then: Joi.required(), otherwise: Joi.forbidden() }),
    fan: Joi.object({ favouriteFranchiseId: S.id, favouritePlayer: Joi.string().max(120), interests: Joi.array().items(Joi.string().max(50)).max(10), merchandiseInterest: Joi.boolean() })
      .when('category', { is: 'player', then: Joi.forbidden() }),
    guardian: guardianSchema, kit: kitSchema, accessibilityNeeds: Joi.string().max(500), consents: consentSchema.required(),
  }),
}, async (req, res) => {
  const b = req.body;
  const season = await col('seasons').findOne({ _id: b.seasonId });
  if (!season) throw E.badRequest('Unknown season');
  const t = new Date();
  if (season.status !== 'registration_open' || (season.registrationOpens && new Date(season.registrationOpens) > t) || (season.registrationCloses && new Date(season.registrationCloses) < t)) {
    throw E.unprocessable('Registration is not open for this season');
  }
  const district = await col('geo_districts').findOne({ _id: b.location.districtId, stateId: b.location.stateId });
  if (!district) throw E.badRequest('District does not belong to the selected state');
  const age = ageOn(b.profile.dateOfBirth);
  const isMinor = age < 18;
  if (b.category === 'player' && season.eligibility) {
    if (season.eligibility.minAge && age < season.eligibility.minAge) throw E.unprocessable(`Players must be at least ${season.eligibility.minAge}`);
    if (season.eligibility.maxAge && age > season.eligibility.maxAge) throw E.unprocessable(`Players must be at most ${season.eligibility.maxAge}`);
  }
  if (isMinor && !b.guardian) throw E.badRequest('Guardian details and consent are required for under-18 registrations');
  let product = null;
  if (b.kit) {
    product = await col('products').findOne({ _id: b.kit.productId, active: true, seasonId: b.seasonId });
    if (!product) throw E.badRequest('Package is not available for this season');
    if (product.eligibleCategories && !product.eligibleCategories.includes(b.category)) throw E.badRequest('Package is not available for this category');
    if (b.kit.size && !(product.kitVariants || []).some((v) => v.size === b.kit.size)) throw E.badRequest('Unknown kit size');
    if (b.kit.fulfilmentMethod === 'delivery' && product.fulfilment && product.fulfilment.delivery === false) throw E.badRequest('Delivery is not offered for this package');
    if (!b.consents.refundPolicy) throw E.badRequest('Accept the refund and kit policy to buy a package');
  }
  const consents = { ...b.consents };
  if (isMinor) consents.marketing = false; // no marketing to children
  const flags = [];
  const sameName = await col('registrations').findOne({ seasonId: b.seasonId, 'profile.fullName': b.profile.fullName, 'profile.dateOfBirth': new Date(b.profile.dateOfBirth) });
  if (sameName) flags.push('possible_duplicate_name_dob');
  if (b.profile.email) {
    const sameEmail = await col('registrations').findOne({ seasonId: b.seasonId, 'profile.email': b.profile.email });
    if (sameEmail) flags.push('possible_duplicate_email');
  }
  const allocation = await resolveMapping(b.seasonId, b.location.districtId);
  const doc = {
    _id: newId(), userId: req.user._id, mobile: req.user.mobile, seasonId: b.seasonId, category: b.category,
    profile: b.profile, location: b.location, emergencyContact: b.emergencyContact, player: b.player || null, fan: b.fan || null,
    guardian: b.guardian ? { ...b.guardian, verified: false } : null, isMinor, ageAtRegistration: age,
    kit: b.kit ? { ...b.kit, priceShownPaise: product.pricePaise } : null, accessibilityNeeds: b.accessibilityNeeds || null,
    consents, allocation, duplicateFlags: flags,
    status: {
      application: isMinor || flags.length ? 'verification_pending' : 'submitted',
      payment: b.kit ? 'unpaid' : 'not_required',
      kit: b.kit ? (b.kit.size ? 'awaiting_payment' : 'size_pending') : 'not_applicable',
      sporting: b.category === 'player' ? 'unscouted' : 'not_applicable',
      season: 'registered',
    },
    history: [{ at: now(), field: 'application', to: isMinor || flags.length ? 'verification_pending' : 'submitted', by: req.user._id }],
    createdAt: now(), submittedAt: now(),
  };
  doc.publicProfile = false;
  const created = await col('registrations').insertOne(doc);
  await recordConsents(created, consents, req.user._id, req);
  await col('users').updateOne({ _id: req.user._id }, { $set: { name: req.user.name || b.profile.fullName, preferences: { ...(req.user.preferences || {}), marketing: consents.marketing } } });
  await sendMessage({ userId: req.user._id, subject: 'Registration received', body: `Your ICL T10 registration for ${season.name} has been received. ${SELECTION_NOTE}` });
  await audit(req.user, 'registration.submit', 'registration', created._id, { after: { status: created.status, allocation } });
  res.status(201).json({ ...created, note: SELECTION_NOTE });
});

reg.get('/me', { summary: 'My registrations', auth: true }, async (req, res) => {
  res.json({ items: await col('registrations').find({ userId: req.user._id }, { sort: { createdAt: -1 } }) });
});

reg.get('/:id', { summary: 'Registration details (owner or admin)', auth: true, params: S.idParam }, async (req, res) => {
  const r = await loadOwn(req);
  const orders = await col('orders').find({ registrationId: r._id }, { sort: { createdAt: -1 } });
  res.json({ ...r, orders: orders.map((o) => pick(o, ['_id', 'orderNo', 'amountPaise', 'paymentStatus', 'fulfilment', 'receiptNo', 'createdAt'])), note: SELECTION_NOTE });
});

reg.patch('/:id', {
  summary: 'Edit permitted fields of my registration',
  description: 'Profile and player details can change while the application is not yet approved. Changing district re-runs team mapping. Optional consents (media, marketing, public profile) can change at any time.',
  auth: true, params: S.idParam,
  body: Joi.object({
    profile: profileSchema.fork(['fullName', 'dateOfBirth'], (s) => s.optional()), player: playerSchema.fork(['playingRole', 'battingStyle', 'bowlingStyle', 'experienceYears'], (s) => s.optional()),
    location: locationSchema, kit: Joi.object({ size: Joi.string().max(10), fulfilmentMethod: Joi.string().valid('delivery', 'collection'), address: S.address }),
    consents: Joi.object({ mediaRelease: Joi.boolean(), marketing: Joi.boolean(), publicProfile: Joi.boolean() }), accessibilityNeeds: Joi.string().max(500),
  }).min(1),
}, async (req, res) => {
  const r = await loadOwn(req);
  if (r.userId !== req.user._id) throw E.forbidden('Only the registrant can edit this registration');
  const editable = ['draft', 'submitted', 'verification_pending', 'correction_required'].includes(r.status.application);
  const set = { updatedAt: now() };
  if ((req.body.profile || req.body.player || req.body.location) && !editable) throw E.unprocessable('Profile details are locked after approval. Raise a support ticket or a correction request.');
  if (req.body.profile) {
    if (req.body.profile.dateOfBirth) throw E.unprocessable('Date of birth cannot be changed online; contact support');
    set.profile = { ...r.profile, ...req.body.profile };
  }
  if (req.body.player) {
    if (r.category !== 'player') throw E.badRequest('Player details apply to player registrations only');
    set.player = { ...r.player, ...req.body.player };
  }
  if (req.body.location) {
    const d = await col('geo_districts').findOne({ _id: req.body.location.districtId, stateId: req.body.location.stateId });
    if (!d) throw E.badRequest('District does not belong to the selected state');
    set.location = req.body.location;
    set.allocation = await resolveMapping(r.seasonId, req.body.location.districtId);
  }
  if (req.body.kit) {
    if (!r.kit) throw E.badRequest('No package on this registration');
    if (!['not_applicable', 'size_pending', 'awaiting_payment', 'paid_pending_dispatch'].includes(r.status.kit)) throw E.unprocessable('Kit details are locked after packing; request an exchange instead');
    const product = await col('products').findOne({ _id: r.kit.productId });
    if (req.body.kit.size && !(product.kitVariants || []).some((v) => v.size === req.body.kit.size)) throw E.badRequest('Unknown kit size');
    const kit = { ...r.kit, ...req.body.kit };
    if (kit.fulfilmentMethod === 'delivery' && !kit.address) throw E.badRequest('Delivery needs an address');
    if (kit.fulfilmentMethod === 'collection') delete kit.address;
    set.kit = kit;
    if (r.status.kit === 'size_pending' && kit.size) set['status.kit'] = r.status.payment === 'paid' ? 'paid_pending_dispatch' : 'awaiting_payment';
  }
  if (req.body.consents) {
    const c = { ...r.consents, ...req.body.consents };
    if (r.isMinor) c.marketing = false;
    set.consents = c;
    await recordConsents(r, req.body.consents, req.user._id, req);
  }
  if (req.body.accessibilityNeeds !== undefined) set.accessibilityNeeds = req.body.accessibilityNeeds;
  if (r.status.application === 'correction_required' && (req.body.profile || req.body.player || req.body.location)) {
    set['status.application'] = 'submitted';
  }
  let after = await col('registrations').findOneAndUpdate({ _id: r._id }, { $set: set });
  const vis = effectiveVisibility(after) && after.status.application === 'approved';
  if (vis !== after.publicProfile) after = await col('registrations').findOneAndUpdate({ _id: r._id }, { $set: { publicProfile: vis } });
  await audit(req.user, 'registration.edit', 'registration', r._id, { before: pick(r, Object.keys(req.body)), after: pick(after, Object.keys(req.body)) });
  res.json(after);
});

reg.post('/:id/guardian-consent/request-otp', {
  summary: 'Send an OTP to the guardian to verify parental consent (under-18s)', auth: true, params: S.idParam,
}, async (req, res) => {
  const r = await loadOwn(req);
  if (!r.isMinor || !r.guardian) throw E.badRequest('Guardian consent applies to under-18 registrations only');
  if (r.guardian.verified) throw E.conflict('Guardian consent is already verified');
  const code = await issueOtp(r.guardian.mobile, `guardian:${r._id}`);
  res.json({ sent: true, to: `${r.guardian.mobile.slice(0, 5)}XXXX${r.guardian.mobile.slice(-2)}`, ...(config.otp.exposeInResponse ? { devOtp: code } : {}) });
});

reg.post('/:id/guardian-consent/verify', {
  summary: 'Verify the guardian OTP to record verifiable parental consent', auth: true, params: S.idParam,
  body: Joi.object({ otp: Joi.string().pattern(/^\d{6}$/).required(), allowPublicProfile: Joi.boolean().default(false), allowMediaRelease: Joi.boolean().default(false) }),
}, async (req, res) => {
  const r = await loadOwn(req);
  if (!r.isMinor || !r.guardian) throw E.badRequest('Guardian consent applies to under-18 registrations only');
  await consumeOtp(r.guardian.mobile, req.body.otp, `guardian:${r._id}`);
  const consents = { ...r.consents, publicProfile: r.consents.publicProfile && req.body.allowPublicProfile, mediaRelease: r.consents.mediaRelease && req.body.allowMediaRelease, marketing: false };
  const after = await col('registrations').findOneAndUpdate({ _id: r._id }, { $set: { 'guardian.verified': true, 'guardian.verifiedAt': now(), consents } });
  await recordConsents(r, { guardianConsent: true, publicProfile: consents.publicProfile, mediaRelease: consents.mediaRelease }, req.user._id, req, 'guardian');
  await audit(req.user, 'registration.guardian_verified', 'registration', r._id, {});
  res.json(after);
});

reg.post('/:id/mapping-corrections', {
  summary: 'Request a correction to the mapped hub or team (with evidence)', auth: true, params: S.idParam,
  body: Joi.object({ requestedFranchiseId: S.id, requestedHubId: S.id, reason: Joi.string().max(1000).required(), evidenceUrls: Joi.array().items(Joi.string().uri()).max(5) }).or('requestedFranchiseId', 'requestedHubId'),
}, async (req, res) => {
  const r = await loadOwn(req);
  const open = await col('mapping_corrections').findOne({ registrationId: r._id, status: 'pending' });
  if (open) throw E.conflict('A correction request is already open for this registration');
  const doc = await col('mapping_corrections').insertOne({
    _id: newId(), registrationId: r._id, seasonId: r.seasonId, userId: r.userId,
    oldValue: pick(r.allocation, ['hubId', 'franchiseId', 'status']), requestedValue: pick(req.body, ['requestedFranchiseId', 'requestedHubId']),
    reason: req.body.reason, evidenceUrls: req.body.evidenceUrls || [], status: 'pending', createdAt: now(),
  });
  await audit(req.user, 'mapping.correction.request', 'mapping_correction', doc._id, { after: doc });
  res.status(201).json(doc);
});

/* ---------------- Admin ---------------- */
admin.get('/registrations', {
  summary: 'Registration operations queue with filters', roles: ['admin'],
  query: Joi.object({
    seasonId: S.id, category: Joi.string().valid(...CATEGORIES), application: Joi.string(), payment: Joi.string(), kit: Joi.string(), sporting: Joi.string(),
    districtId: S.id, franchiseId: S.id, allocation: Joi.string().valid('mapped', 'allocation_pending'), flagged: Joi.boolean(), minor: Joi.boolean(), q: Joi.string().max(100), ...S.paging,
  }),
}, async (req, res) => {
  const q = req.query; const f = {};
  if (q.seasonId) f.seasonId = q.seasonId;
  if (q.category) f.category = q.category;
  for (const k of ['application', 'payment', 'kit', 'sporting']) if (q[k]) f[`status.${k}`] = q[k];
  if (q.districtId) f['location.districtId'] = q.districtId;
  if (q.franchiseId) f['allocation.franchiseId'] = q.franchiseId;
  if (q.allocation) f['allocation.status'] = q.allocation;
  if (q.flagged !== undefined) f['duplicateFlags.0'] = { $exists: q.flagged };
  if (q.minor !== undefined) f.isMinor = q.minor;
  if (q.q) f['profile.fullName'] = new RegExp(q.q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
  res.json(await paginate(col('registrations'), f, q));
});

admin.get('/registrations/export', {
  summary: 'Export registrations as CSV', roles: ['admin'], query: Joi.object({ seasonId: S.id.required() }),
  responses: { 200: { description: 'CSV file', content: { 'text/csv': { schema: { type: 'string' } } } } },
}, async (req, res) => {
  const rows = (await col('registrations').find({ seasonId: req.query.seasonId }, { sort: { createdAt: 1 } })).map((r) => ({
    registrationId: r._id, registrationNo: r.registrationNo, name: r.profile.fullName, category: r.category, districtId: r.location.districtId,
    franchiseId: r.allocation.franchiseId, application: r.status.application, payment: r.status.payment, kit: r.status.kit, sporting: r.status.sporting, minor: r.isMinor, submittedAt: r.submittedAt,
  }));
  await audit(req.user, 'registration.export', 'registration', null, { after: { seasonId: req.query.seasonId, rows: rows.length } });
  res.type('text/csv').send(toCsv(rows, ['registrationId', 'registrationNo', 'name', 'category', 'districtId', 'franchiseId', 'application', 'payment', 'kit', 'sporting', 'minor', 'submittedAt']));
});

const APP_TRANSITIONS = {
  approve: { from: ['submitted', 'verification_pending', 'waitlisted'], to: 'approved' },
  reject: { from: ['submitted', 'verification_pending', 'correction_required', 'waitlisted'], to: 'rejected' },
  request_correction: { from: ['submitted', 'verification_pending'], to: 'correction_required' },
  waitlist: { from: ['submitted', 'verification_pending'], to: 'waitlisted' },
  verify: { from: ['verification_pending'], to: 'submitted' },
};

admin.post('/registrations/:id/review', {
  summary: 'Approve, reject, waitlist, verify or request correction on an application', roles: ['admin'], params: S.idParam,
  body: Joi.object({
    action: Joi.string().valid(...Object.keys(APP_TRANSITIONS)).required(),
    reason: Joi.string().max(1000).when('action', { is: Joi.valid('reject', 'request_correction'), then: Joi.required() }),
  }),
}, async (req, res) => {
  const r = await col('registrations').findOne({ _id: req.params.id });
  if (!r) throw E.notFound('Registration');
  const t = APP_TRANSITIONS[req.body.action];
  if (!t.from.includes(r.status.application)) throw E.conflict(`Cannot ${req.body.action} an application that is ${r.status.application}`);
  if (req.body.action === 'approve') {
    if (r.isMinor && !(r.guardian && r.guardian.verified)) throw E.unprocessable('Guardian consent must be verified before approving an under-18 registration');
    const season = await col('seasons').findOne({ _id: r.seasonId });
    if (season.paymentRequiredBeforeApproval && !['paid', 'not_required'].includes(r.status.payment)) throw E.unprocessable('Payment is required before approval this season');
  }
  const set = { 'status.application': t.to, reviewedBy: req.user._id, reviewedAt: now(), reviewReason: req.body.reason || null };
  const after0 = await col('registrations').findOneAndUpdate({ _id: r._id }, { $set: set, $push: { history: { at: now(), field: 'application', from: r.status.application, to: t.to, by: req.user._id, reason: req.body.reason || null } } });
  const after = await col('registrations').findOneAndUpdate({ _id: r._id }, { $set: { publicProfile: t.to === 'approved' && effectiveVisibility(after0) } });
  await sendMessage({ userId: r.userId, subject: 'Registration update', body: `Your registration status is now: ${t.to.replace(/_/g, ' ')}.${req.body.reason ? ` Reason: ${req.body.reason}` : ''}` });
  await audit(req.user, `registration.${req.body.action}`, 'registration', r._id, { before: r.status, after: after.status, reason: req.body.reason });
  res.json(after);
});

admin.post('/registrations/:id/allocate', {
  summary: 'Manually allocate a hub and team to a registration (allocation pending or exception)', roles: ['admin'], params: S.idParam,
  body: Joi.object({ hubId: S.id.required(), franchiseId: S.id.required(), reason: Joi.string().max(500).required() }),
}, async (req, res) => {
  const r = await col('registrations').findOne({ _id: req.params.id });
  if (!r) throw E.notFound('Registration');
  const fr = await col('franchises').findOne({ _id: req.body.franchiseId });
  const hub = await col('geo_hubs').findOne({ _id: req.body.hubId });
  if (!fr || !hub) throw E.badRequest('Unknown hub or franchise');
  const allocation = { status: 'mapped', hubId: hub._id, franchiseId: fr._id, hubName: hub.name, franchiseName: fr.name, reason: `Allocated manually by league operations: ${req.body.reason}`, manual: true };
  const after = await col('registrations').findOneAndUpdate({ _id: r._id }, { $set: { allocation } });
  await audit(req.user, 'registration.allocate', 'registration', r._id, { before: r.allocation, after: allocation, reason: req.body.reason });
  res.json(after);
});

admin.patch('/registrations/:id/sporting-status', {
  summary: 'Update sporting or season status (trials, shortlist, suspension, withdrawal)', roles: ['admin'], params: S.idParam,
  body: Joi.object({
    sporting: Joi.string().valid('unscouted', 'trial_invited', 'trial_attended', 'shortlisted', 'drafted', 'reserve', 'active', 'suspended', 'released'),
    season: Joi.string().valid('registered', 'active', 'unavailable', 'injured', 'suspended', 'withdrawn', 'completed'),
    reason: Joi.string().max(500).required(),
  }).or('sporting', 'season'),
}, async (req, res) => {
  const r = await col('registrations').findOne({ _id: req.params.id });
  if (!r) throw E.notFound('Registration');
  if (req.body.sporting && r.category !== 'player') throw E.badRequest('Sporting status applies to players only');
  const set = {}; const hist = [];
  for (const k of ['sporting', 'season']) if (req.body[k]) { set[`status.${k}`] = req.body[k]; hist.push({ at: now(), field: k, from: r.status[k], to: req.body[k], by: req.user._id, reason: req.body.reason }); }
  const after = await col('registrations').findOneAndUpdate({ _id: r._id }, { $set: set, $push: { history: { $each: hist } } });
  await audit(req.user, 'registration.status', 'registration', r._id, { before: r.status, after: after.status, reason: req.body.reason });
  res.json(after);
});

admin.get('/mapping-corrections', {
  summary: 'Team mapping correction requests', roles: ['admin'], query: Joi.object({ status: Joi.string().valid('pending', 'approved', 'rejected'), ...S.paging }),
}, async (req, res) => {
  res.json(await paginate(col('mapping_corrections'), req.query.status ? { status: req.query.status } : {}, req.query));
});

admin.post('/mapping-corrections/:id/decision', {
  summary: 'Approve or reject a mapping correction (approval updates the registration)', roles: ['admin'], params: S.idParam,
  body: Joi.object({ decision: Joi.string().valid('approve', 'reject').required(), reason: Joi.string().max(500).required() }),
}, async (req, res) => {
  const c = await col('mapping_corrections').findOne({ _id: req.params.id });
  if (!c) throw E.notFound('Correction request');
  if (c.status !== 'pending') throw E.conflict(`Request is already ${c.status}`);
  const status = req.body.decision === 'approve' ? 'approved' : 'rejected';
  if (status === 'approved') {
    const r = await col('registrations').findOne({ _id: c.registrationId });
    const franchiseId = c.requestedValue.requestedFranchiseId || r.allocation.franchiseId;
    const hubId = c.requestedValue.requestedHubId || r.allocation.hubId;
    const [fr, hub] = await Promise.all([col('franchises').findOne({ _id: franchiseId }), col('geo_hubs').findOne({ _id: hubId })]);
    if (!fr || !hub) throw E.unprocessable('Requested hub or team no longer exists');
    const allocation = { status: 'mapped', hubId, franchiseId, hubName: hub.name, franchiseName: fr.name, reason: `Corrected after review: ${req.body.reason}`, correctionId: c._id };
    await col('registrations').updateOne({ _id: r._id }, { $set: { allocation } });
    await audit(req.user, 'registration.allocation.corrected', 'registration', r._id, { before: r.allocation, after: allocation, reason: req.body.reason });
  }
  const after = await col('mapping_corrections').findOneAndUpdate({ _id: c._id }, { $set: { status, decidedBy: req.user._id, decidedAt: now(), decisionReason: req.body.reason } });
  await sendMessage({ userId: c.userId, subject: 'Team mapping correction', body: `Your correction request was ${status}. ${req.body.reason}` });
  await audit(req.user, `mapping.correction.${status}`, 'mapping_correction', c._id, { before: c, after, reason: req.body.reason });
  res.json(after);
});

/* ---------------- Public player profiles ---------------- */
const PUBLIC_PLAYER = (r) => ({
  _id: r._id, name: r.profile.fullName, photoUrl: r.consents.mediaRelease ? r.profile.photoUrl : undefined,
  playingRole: r.player && r.player.playingRole, battingStyle: r.player && r.player.battingStyle, bowlingStyle: r.player && r.player.bowlingStyle,
  districtId: r.location.districtId, franchiseId: r.rosterFranchiseId || null, seasonId: r.seasonId,
  socialHandles: r.isMinor ? undefined : r.profile.socialHandles,
});

players.get('', {
  summary: 'Search public player profiles (only players who opted in and are approved)',
  query: Joi.object({ seasonId: S.id, franchiseId: S.id, districtId: S.id, role: Joi.string().valid('batter', 'bowler', 'all_rounder', 'wicket_keeper'), q: Joi.string().max(100), ...S.paging }),
}, async (req, res) => {
  const f = { category: 'player', publicProfile: true };
  if (req.query.seasonId) f.seasonId = req.query.seasonId;
  if (req.query.franchiseId) f.rosterFranchiseId = req.query.franchiseId;
  if (req.query.districtId) f['location.districtId'] = req.query.districtId;
  if (req.query.role) f['player.playingRole'] = req.query.role;
  if (req.query.q) f['profile.fullName'] = new RegExp(req.query.q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
  const p = await paginate(col('registrations'), f, req.query, { 'profile.fullName': 1 });
  p.items = p.items.map(PUBLIC_PLAYER);
  res.json(p);
});

players.get('/:id', { summary: 'Public player profile with season statistics', params: S.idParam }, async (req, res) => {
  const r = await col('registrations').findOne({ _id: req.params.id, category: 'player', publicProfile: true });
  if (!r) throw E.notFound('Player');
  const standings = require('../services/standings'); // eslint-disable-line global-require
  res.json({ ...PUBLIC_PLAYER(r), stats: await standings.playerStats(r.seasonId, r._id) });
});

module.exports = { routers: [prod.router, reg.router, admin.router, players.router], SELECTION_NOTE };
