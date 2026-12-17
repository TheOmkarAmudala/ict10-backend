'use strict';
const Joi = require('joi');
const { col } = require('../db');
const { createRouter } = require('../lib/registry');
const { now, newId, paginate, pick, rupees } = require('../lib/util');
const S = require('../lib/schemas');
const E = require('../lib/errors');
const { audit } = require('../lib/audit');
const { sendMessage } = require('../lib/notify');
const { encrypt, mask } = require('../lib/crypto');
const { makerChecker } = require('./finance');

const OFFICIAL_ROLES = ['umpire', 'scorer'];
const DUTY_ROLES = ['on_field_umpire', 'third_umpire', 'referee', 'scorer'];
const STAGES = ['league', 'qualifier', 'eliminator', 'semi_final', 'final', 'consolation'];
const UPCOMING = ['scheduled', 'confirmed', 'toss_pending', 'live', 'innings_break'];
const PAYABLE = ['completed', 'result_pending_approval', 'finalised', 'abandoned'];

const me = createRouter('/officials/me', 'Match Officials');
const admin = createRouter('/admin/officials', 'Admin: Officials');

/* ---------------- Profile ---------------- */
const profileBody = Joi.object({
  bio: Joi.string().max(1000).allow(''), languages: Joi.array().items(Joi.string().max(30)).max(10).unique(),
  experienceYears: Joi.number().integer().min(0).max(60), homeDistrictId: S.id.allow(null), travelRadiusKm: Joi.number().integer().min(0).max(2000),
  certifications: Joi.array().items(Joi.object({ name: Joi.string().max(120).required(), level: Joi.string().max(60), issuedBy: Joi.string().max(120), validUntil: Joi.date().iso() })).max(20),
  kitSize: Joi.string().valid('XS', 'S', 'M', 'L', 'XL', 'XXL'),
}).min(1);

me.get('/profile', { summary: 'My official profile', roles: OFFICIAL_ROLES }, async (req, res) => {
  const p = await col('official_profiles').findOne({ userId: req.user._id });
  res.json(p || { userId: req.user._id, languages: [], certifications: [] });
});

me.put('/profile', { summary: 'Update my official profile (bio, languages, certifications, travel radius)', roles: OFFICIAL_ROLES, body: profileBody }, async (req, res) => {
  if (req.body.homeDistrictId && !(await col('geo_districts').findOne({ _id: req.body.homeDistrictId }))) throw E.badRequest('Unknown district');
  const doc = await col('official_profiles').findOneAndUpdate({ userId: req.user._id }, { $set: { ...req.body, updatedAt: now() }, $setOnInsert: { _id: newId(), createdAt: now() } }, { upsert: true, returnDocument: 'after' });
  res.json(doc);
});

/* ---------------- Bank details (finance approves every change) ---------------- */
const view = (b) => (b ? { _id: b._id, accountName: b.accountName, accountNumber: b.accountNumberMasked, ifsc: b.ifsc, upiId: b.upiId || null, status: b.status, createdAt: b.createdAt, decidedAt: b.decidedAt || null, decisionReason: b.decisionReason || null } : null);

me.put('/bank-details', {
  summary: 'Submit new bank details for match-fee payouts (a finance user approves them)',
  description: 'The account number is encrypted at rest and only ever shown masked. Until finance approves, payouts keep using the previously approved details.',
  roles: OFFICIAL_ROLES,
  body: Joi.object({
    accountName: Joi.string().trim().min(3).max(100).required(), accountNumber: Joi.string().pattern(/^\d{9,18}$/).required()
      .messages({ 'string.pattern.base': 'Account number must be 9 to 18 digits' }),
    ifsc: Joi.string().uppercase().pattern(/^[A-Z]{4}0[A-Z0-9]{6}$/).required().messages({ 'string.pattern.base': 'IFSC must look like SBIN0001234' }),
    upiId: Joi.string().pattern(/^[\w.-]{2,256}@[a-zA-Z]{2,64}$/),
  }),
}, async (req, res) => {
  const b = req.body;
  await col('official_bank_details').updateMany({ userId: req.user._id, status: 'pending_approval' }, { $set: { status: 'withdrawn', withdrawnAt: now() } });
  const doc = await col('official_bank_details').insertOne({
    _id: newId(), userId: req.user._id, accountName: b.accountName, accountNumberEnc: encrypt(b.accountNumber), accountNumberMasked: mask(b.accountNumber),
    ifsc: b.ifsc, upiId: b.upiId || null, status: 'pending_approval', requestedBy: req.user._id, createdAt: now(),
  });
  await audit(req.user, 'official.bank.submit', 'official_bank_details', doc._id, { after: view(doc) });
  res.status(202).json(view(doc));
});

me.get('/bank-details', { summary: 'My approved bank details and any change waiting for approval (masked)', roles: OFFICIAL_ROLES }, async (req, res) => {
  const [current, pending] = await Promise.all([
    col('official_bank_details').findOne({ userId: req.user._id, status: 'approved' }),
    col('official_bank_details').findOne({ userId: req.user._id, status: { $in: ['pending_approval', 'rejected'] } }, { sort: { createdAt: -1 } }),
  ]);
  res.json({ current: view(current), latestRequest: view(pending) });
});

admin.get('/bank-changes', {
  summary: 'Bank detail changes waiting for finance approval', roles: ['admin', 'finance'],
  query: Joi.object({ status: Joi.string().valid('pending_approval', 'approved', 'rejected', 'superseded', 'withdrawn').default('pending_approval'), userId: S.id, ...S.paging }),
}, async (req, res) => {
  const f = { status: req.query.status }; if (req.query.userId) f.userId = req.query.userId;
  const p = await paginate(col('official_bank_details'), f, req.query, { createdAt: 1 });
  const users = Object.fromEntries((await col('users').find({ _id: { $in: p.items.map((x) => x.userId) } })).map((u) => [u._id, u.name]));
  p.items = p.items.map((x) => ({ ...view(x), userId: x.userId, officialName: users[x.userId] || null }));
  res.json(p);
});

admin.post('/bank-changes/:id/decision', {
  summary: 'Approve or reject an official’s bank change (a different user from the one who asked)', roles: ['admin', 'finance'], params: S.idParam,
  body: Joi.object({ decision: Joi.string().valid('approve', 'reject').required(), reason: Joi.string().max(500).when('decision', { is: 'reject', then: Joi.required() }) }),
}, async (req, res) => {
  const { before, after } = await makerChecker('official_bank_details', req.params.id, req.user, req.body.decision, req.body.reason, async (doc) => {
    await col('official_bank_details').updateMany({ userId: doc.userId, status: 'approved', _id: { $ne: doc._id } }, { $set: { status: 'superseded', supersededAt: now() } });
    return {};
  });
  await audit(req.user, `official.bank.${req.body.decision}`, 'official_bank_details', before._id, { before: view(before), after: view(after), reason: req.body.reason });
  await sendMessage({ userId: before.userId, channel: 'in_app', category: 'payments', subject: req.body.decision === 'approve' ? 'Bank details approved' : 'Bank details not approved', body: req.body.decision === 'approve' ? `Match fees will now go to account ${before.accountNumberMasked}.` : `Your new bank details were not approved: ${req.body.reason}` });
  res.json(view(after));
});

/* ---------------- Fees and payments ---------------- */
admin.put('/fees', {
  summary: 'Set the match fee for a duty in a season (optionally per stage)', roles: ['admin', 'finance'],
  body: Joi.object({ seasonId: S.id.required(), role: Joi.string().valid(...DUTY_ROLES).required(), stage: Joi.string().valid(...STAGES).allow(null).default(null), amountPaise: S.paise.min(0).required(), travelAllowancePaise: S.paise.min(0).default(0) }),
}, async (req, res) => {
  const b = req.body;
  if (!(await col('seasons').findOne({ _id: b.seasonId }))) throw E.badRequest('Unknown season');
  const before = await col('official_fees').findOne({ seasonId: b.seasonId, role: b.role, stage: b.stage });
  const doc = await col('official_fees').findOneAndUpdate({ seasonId: b.seasonId, role: b.role, stage: b.stage }, { $set: { amountPaise: b.amountPaise, travelAllowancePaise: b.travelAllowancePaise, updatedBy: req.user._id, updatedAt: now() }, $setOnInsert: { _id: newId(), createdAt: now() } }, { upsert: true, returnDocument: 'after' });
  await audit(req.user, 'official.fee.set', 'official_fee', doc._id, { before, after: doc });
  res.json(doc);
});

admin.get('/fees', { summary: 'Match fee table for a season', roles: ['admin', 'finance'], query: Joi.object({ seasonId: S.id.required() }) }, async (req, res) => {
  res.json({ items: await col('official_fees').find({ seasonId: req.query.seasonId }, { sort: { role: 1 } }) });
});

/** Fee for one duty: a stage-specific fee wins over the season default. */
function feeFor(fees, fixture, role) {
  const exact = fees.find((f) => f.seasonId === fixture.seasonId && f.role === role && f.stage === (fixture.stage || 'league'));
  const base = fees.find((f) => f.seasonId === fixture.seasonId && f.role === role && f.stage === null);
  const f = exact || base;
  return f ? f.amountPaise + (f.travelAllowancePaise || 0) : null;
}

me.get('/payments', { summary: 'Match fees I have earned and what has been paid', roles: OFFICIAL_ROLES, query: Joi.object({ seasonId: S.id }) }, async (req, res) => {
  const f = { 'officials.userId': req.user._id, status: { $in: PAYABLE } };
  if (req.query.seasonId) f.seasonId = req.query.seasonId;
  const fixtures = await col('fixtures').find(f, { sort: { startTime: 1 } });
  const fees = await col('official_fees').find({ seasonId: { $in: [...new Set(fixtures.map((x) => x.seasonId))] } });
  const duties = [];
  for (const fx of fixtures) {
    for (const o of fx.officials.filter((x) => x.userId === req.user._id)) {
      duties.push({ fixtureId: fx._id, matchNo: fx.matchNo, startTime: fx.startTime, role: o.role, stage: fx.stage || 'league', feePaise: feeFor(fees, fx, o.role) });
    }
  }
  const payouts = await col('payouts').find({ payeeType: 'official', payeeId: req.user._id }, { sort: { createdAt: -1 } });
  const earned = duties.reduce((s, d) => s + (d.feePaise || 0), 0);
  const paid = payouts.filter((p) => p.status === 'paid').reduce((s, p) => s + p.amountPaise, 0);
  const inProgress = payouts.filter((p) => ['pending_approval', 'approved'].includes(p.status)).reduce((s, p) => s + p.amountPaise, 0);
  res.json({
    duties, payouts: payouts.map((p) => pick(p, ['_id', 'payoutNo', 'amountPaise', 'purpose', 'status', 'paidOn', 'utr', 'createdAt'])),
    totals: { earnedPaise: earned, paidPaise: paid, inProgressPaise: inProgress, outstandingPaise: Math.max(0, earned - paid - inProgress), earned: rupees(earned), paid: rupees(paid), feesMissing: duties.filter((d) => d.feePaise === null).length },
  });
});

/* ---------------- Training ---------------- */
admin.post('/training', {
  summary: 'Record a training course or certification for an official', roles: ['admin'],
  body: Joi.object({ userId: S.id.required(), course: Joi.string().max(150).required(), provider: Joi.string().max(120), completedAt: Joi.date().iso().max('now').required(), validUntil: Joi.date().iso().greater(Joi.ref('completedAt')), score: Joi.number().min(0).max(100), certificateAssetId: S.id }),
}, async (req, res) => {
  const u = await col('users').findOne({ _id: req.body.userId });
  if (!u || !OFFICIAL_ROLES.some((r) => (u.roles || []).includes(r))) throw E.badRequest('That user is not an umpire or scorer');
  if (req.body.certificateAssetId) {
    const a = await col('media_assets').findOne({ _id: req.body.certificateAssetId });
    if (!a || !a.scan || a.scan.status !== 'clean') throw E.badRequest('Certificate must be an uploaded, scan-clean file');
  }
  const doc = await col('official_training').insertOne({ _id: newId(), ...req.body, recordedBy: req.user._id, createdAt: now() });
  await audit(req.user, 'official.training.record', 'official_training', doc._id, { after: doc });
  res.status(201).json(doc);
});

const trainingStatus = (t, at = new Date()) => {
  if (!t.validUntil) return 'valid';
  const ms = new Date(t.validUntil) - at;
  if (ms < 0) return 'expired';
  return ms < 30 * 86400000 ? 'expiring_soon' : 'valid';
};

me.get('/training', { summary: 'My training record and certification expiry', roles: OFFICIAL_ROLES }, async (req, res) => {
  const list = await col('official_training').find({ userId: req.user._id }, { sort: { completedAt: -1 } });
  res.json({ items: list.map((t) => ({ ...pick(t, ['_id', 'course', 'provider', 'completedAt', 'validUntil', 'score', 'certificateAssetId']), status: trainingStatus(t) })) });
});

/* ---------------- Dashboard ---------------- */
me.get('/dashboard', { summary: 'My official dashboard: next match, items to do, ratings and money', roles: OFFICIAL_ROLES }, async (req, res) => {
  const uid = req.user._id;
  const [upcoming, evals, training, bank, conflicts, payouts] = await Promise.all([
    col('fixtures').find({ 'officials.userId': uid, status: { $in: UPCOMING } }, { sort: { startTime: 1 } }),
    col('official_evaluations').find({ officialId: uid, sharedWithOfficial: true }),
    col('official_training').find({ userId: uid }),
    col('official_bank_details').findOne({ userId: uid, status: 'approved' }),
    col('official_conflicts').countDocuments({ userId: uid, active: true }),
    col('payouts').find({ payeeType: 'official', payeeId: uid, status: { $in: ['pending_approval', 'approved'] } }),
  ]);
  const mine = (fx) => fx.officials.find((o) => o.userId === uid);
  const scores = evals.flatMap((e) => Object.values(e.scores || {}));
  const todo = [];
  for (const fx of upcoming) if (!mine(fx).acknowledged) todo.push({ type: 'acknowledge_assignment', fixtureId: fx._id, startTime: fx.startTime });
  if (!bank) todo.push({ type: 'add_bank_details' });
  for (const t of training) { const s = trainingStatus(t); if (s !== 'valid') todo.push({ type: s === 'expired' ? 'renew_certification' : 'certification_expiring', course: t.course, validUntil: t.validUntil }); }
  const next = upcoming[0];
  res.json({
    nextAssignment: next ? { ...pick(next, ['_id', 'matchNo', 'teamAId', 'teamBId', 'venueId', 'startTime', 'reportingTime', 'status']), role: mine(next).role } : null,
    upcomingCount: upcoming.length, todo,
    ratings: { evaluations: evals.length, average: scores.length ? +(scores.reduce((a, b) => a + b, 0) / scores.length).toFixed(2) : null },
    activeConflicts: conflicts, bankDetailsApproved: !!bank, payoutsInProgressPaise: payouts.reduce((s, p) => s + p.amountPaise, 0),
  });
});

module.exports = { routers: [me.router, admin.router], feeFor, trainingStatus };
