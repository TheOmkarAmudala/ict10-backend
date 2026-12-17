'use strict';
const Joi = require('joi');
const { col } = require('../db');
const { createRouter } = require('../lib/registry');
const { now, newId, nextRef, paginate, pick } = require('../lib/util');
const S = require('../lib/schemas');
const E = require('../lib/errors');
const { audit } = require('../lib/audit');
const { assertBrandAccess, isAdmin, hasRole } = require('../lib/auth');
const { sendMessage } = require('../lib/notify');

const r = createRouter('/campaigns', 'Campaigns');
const admin = createRouter('/admin/campaigns', 'Admin: Campaign Delivery');

const DELIVERABLE_TYPES = ['reel', 'post', 'story', 'video', 'logo_placement', 'jersey_placement', 'event_access', 'photo_shoot', 'mention', 'other'];
const ACTIVE = ['proposal_sent', 'accepted', 'confirmed', 'in_delivery'];

async function load(id, user) {
  const c = await col('campaigns').findOne({ _id: id });
  if (!c) throw E.notFound('Campaign');
  if (user) assertBrandAccess(user, c.brandId);
  return c;
}

function deliverable(c, did) {
  const i = (c.deliverables || []).findIndex((d) => d._id === did);
  if (i < 0) throw E.notFound('Deliverable');
  return { d: c.deliverables[i], i };
}

const overlaps = (a, b) => new Date(a.startDate) <= new Date(b.endDate) && new Date(b.startDate) <= new Date(a.endDate);

async function checkConflicts(c, proposal) {
  const conflicts = [];
  const franchiseIds = Array.from(new Set(proposal.deliverables.map((d) => d.franchiseId).filter(Boolean)));
  const creatorIds = Array.from(new Set(proposal.deliverables.map((d) => d.creatorId).filter(Boolean)));
  const others = await col('campaigns').find({ _id: { $ne: c._id }, status: { $in: ['accepted', 'confirmed', 'in_delivery'] } });
  for (const o of others) {
    if (!overlaps(o, c)) continue;
    const oFr = (o.deliverables || []).map((d) => d.franchiseId);
    if (o.category === c.category && franchiseIds.some((f) => oFr.includes(f))) conflicts.push({ type: 'category_exclusivity', campaignId: o._id, category: c.category });
    const oCr = (o.deliverables || []).map((d) => d.creatorId);
    for (const cr of creatorIds) if (oCr.includes(cr)) conflicts.push({ type: 'creator_booked', campaignId: o._id, creatorId: cr });
  }
  const creators = await col('creator_profiles').find({ _id: { $in: creatorIds } });
  if (creators.length !== creatorIds.length) throw E.badRequest('Unknown creator in deliverables');
  for (const cr of creators) if (!cr.available || cr.status !== 'active') conflicts.push({ type: 'creator_unavailable', creatorId: cr._id });
  if (c.packageId) {
    const p = await col('sponsorship_packages').findOne({ _id: c.packageId });
    if (p && p.maxSold) {
      const sold = await col('campaigns').countDocuments({ packageId: p._id, status: { $in: ['accepted', 'confirmed', 'in_delivery', 'completed'] } });
      if (sold >= p.maxSold) conflicts.push({ type: 'package_sold_out', packageId: p._id });
    }
  }
  return conflicts;
}

/* ---------------- Brand side ---------------- */
r.post('/briefs', {
  summary: 'Submit a campaign brief (package or custom)', roles: ['brand'],
  body: Joi.object({
    brandId: S.id.required(), packageId: S.id, title: Joi.string().max(200).required(), objective: Joi.string().max(2000).required(),
    category: Joi.string().max(80).required(), targetGeography: Joi.array().items(Joi.string().max(80)).max(50).default([]), targetAudience: Joi.string().max(500),
    budgetPaise: S.paise.required(), startDate: Joi.date().iso().required(), endDate: Joi.date().iso().min(Joi.ref('startDate')).required(),
    deliverablesWanted: Joi.string().max(3000).required(), exclusions: Joi.string().max(1000), usageRights: Joi.string().max(1000),
    preferredFranchiseIds: Joi.array().items(S.id).max(20).default([]), preferredCreatorIds: Joi.array().items(S.id).max(50).default([]),
    approvalContacts: Joi.array().items(Joi.object({ name: Joi.string().max(120).required(), email: Joi.string().email().required() })).min(1).required(),
  }),
}, async (req, res) => {
  assertBrandAccess(req.user, req.body.brandId);
  const brand = await col('brand_accounts').findOne({ _id: req.body.brandId });
  if (!brand) throw E.notFound('Brand');
  if (brand.verification.status !== 'verified') throw E.unprocessable('The brand account must be verified before submitting a brief');
  if (req.body.packageId && !(await col('sponsorship_packages').findOne({ _id: req.body.packageId, status: 'active' }))) throw E.badRequest('Unknown or inactive package');
  const doc = await col('campaigns').insertOne({ _id: newId(), ref: await nextRef('CMP'), ...req.body, status: 'brief_submitted', deliverables: [], milestones: [], createdBy: req.user._id, createdAt: now(), history: [{ at: now(), status: 'brief_submitted', by: req.user._id }] });
  await audit(req.user, 'campaign.brief', 'campaign', doc._id, { after: doc });
  res.status(201).json(doc);
});

r.get('', { summary: 'Campaigns I can see (brand: own brands; admin: all)', roles: ['brand', 'admin'], query: Joi.object({ status: Joi.string(), brandId: S.id, ...S.paging }) }, async (req, res) => {
  const f = {};
  if (req.query.status) f.status = req.query.status;
  if (isAdmin(req.user)) { if (req.query.brandId) f.brandId = req.query.brandId; } else {
    if (req.query.brandId) assertBrandAccess(req.user, req.query.brandId);
    f.brandId = req.query.brandId || { $in: req.user.brandIds || [] };
  }
  res.json(await paginate(col('campaigns'), f, req.query));
});

r.get('/:id', { summary: 'Campaign workspace', roles: ['brand', 'admin'], params: S.idParam }, async (req, res) => {
  res.json(await load(req.params.id, req.user));
});

r.post('/:id/respond', {
  summary: 'Accept or decline the proposal (brand)',
  description: 'Accepting records the authorised signatory and creates the invoice milestones. The campaign is confirmed only after required creator approvals and the first payment.',
  roles: ['brand'], params: S.idParam,
  body: Joi.object({ decision: Joi.string().valid('accept', 'decline').required(), signatoryName: Joi.string().max(120).when('decision', { is: 'accept', then: Joi.required() }), signatoryTitle: Joi.string().max(120).when('decision', { is: 'accept', then: Joi.required() }), termsVersionAccepted: Joi.string().max(40).when('decision', { is: 'accept', then: Joi.required() }), reason: Joi.string().max(500) }),
}, async (req, res) => {
  const c = await load(req.params.id, req.user);
  if (c.status !== 'proposal_sent') throw E.conflict(`Campaign is ${c.status}; there is no open proposal`);
  if (new Date(c.proposal.validUntil) < new Date()) throw E.conflict('The proposal has expired; ask for a refreshed one');
  if (req.body.decision === 'decline') {
    const after = await col('campaigns').findOneAndUpdate({ _id: c._id }, { $set: { status: 'declined', declineReason: req.body.reason || null }, $push: { history: { at: now(), status: 'declined', by: req.user._id } } });
    return res.json(after);
  }
  if (req.body.termsVersionAccepted !== c.proposal.termsVersion) throw E.conflict('Terms version has changed; review the current proposal');
  const conflicts = await checkConflicts(c, c.proposal);
  if (conflicts.length) throw E.conflict('Inventory is no longer available for this proposal', conflicts);
  const agreement = { signatoryName: req.body.signatoryName, signatoryTitle: req.body.signatoryTitle, termsVersion: req.body.termsVersionAccepted, acceptedBy: req.user._id, acceptedAt: now(), ip: req.ip };
  const milestones = c.proposal.milestones.map((m) => ({ _id: newId(), invoiceNo: null, ...m, status: 'due' }));
  for (const m of milestones) m.invoiceNo = await nextRef('SINV');
  const after = await col('campaigns').findOneAndUpdate({ _id: c._id }, { $set: { status: 'accepted', agreement, milestones }, $push: { history: { at: now(), status: 'accepted', by: req.user._id } } });
  await audit(req.user, 'campaign.accept', 'campaign', c._id, { after: agreement });
  res.json(after);
});

r.post('/:id/deliverables/:deliverableId/review', {
  summary: 'Approve or request changes to a draft (brand and league each approve)', roles: ['brand', 'admin'], params: Joi.object({ id: S.id.required(), deliverableId: S.id.required() }),
  body: Joi.object({ decision: Joi.string().valid('approve', 'request_changes').required(), comment: Joi.string().max(2000) }),
}, async (req, res) => {
  const c = await load(req.params.id, req.user);
  const { d, i } = deliverable(c, req.params.deliverableId);
  if (d.status !== 'draft_submitted') throw E.conflict(`Deliverable is ${d.status}`);
  const side = isAdmin(req.user) ? 'league' : 'brand';
  const set = {};
  if (req.body.decision === 'request_changes') {
    set[`deliverables.${i}.status`] = 'changes_requested';
    set[`deliverables.${i}.approvals`] = {};
  } else {
    const approvals = { ...(d.approvals || {}), [side]: { by: req.user._id, at: now() } };
    set[`deliverables.${i}.approvals`] = approvals;
    if (approvals.brand && approvals.league) set[`deliverables.${i}.status`] = 'approved';
  }
  const after = await col('campaigns').findOneAndUpdate({ _id: c._id }, { $set: set, $push: { [`deliverables.${i}.comments`]: { at: now(), by: req.user._id, side, decision: req.body.decision, comment: req.body.comment || null } } });
  res.json(after.deliverables[i]);
});

r.get('/:id/report', { summary: 'Campaign delivery report with proof links and metrics', roles: ['brand', 'admin'], params: S.idParam }, async (req, res) => {
  const c = await load(req.params.id, req.user);
  const totals = { views: 0, reach: 0, engagements: 0 };
  for (const d of c.deliverables) for (const k of Object.keys(totals)) totals[k] += (d.metrics && d.metrics[k]) || 0;
  const counts = {};
  for (const d of c.deliverables) counts[d.status] = (counts[d.status] || 0) + 1;
  res.json({
    campaign: pick(c, ['_id', 'ref', 'title', 'status', 'startDate', 'endDate']), deliverableCounts: counts, totals,
    deliverables: c.deliverables.map((d) => pick(d, ['_id', 'type', 'platform', 'creatorId', 'franchiseId', 'dueDate', 'status', 'liveUrl', 'disclosure', 'publishedAt', 'metrics'])),
    milestones: c.milestones.map((m) => pick(m, ['label', 'amountPaise', 'dueDate', 'status', 'invoiceNo'])),
    note: 'Metrics are as reported by platform insights on the date shown; reach is not de-duplicated across creators.',
  });
});

r.post('/:id/feedback', { summary: 'Brand feedback after closure', roles: ['brand'], params: S.idParam, body: Joi.object({ rating: Joi.number().integer().min(1).max(5).required(), comment: Joi.string().max(2000) }) }, async (req, res) => {
  const c = await load(req.params.id, req.user);
  if (c.status !== 'completed') throw E.conflict('Feedback opens when the campaign is closed');
  const after = await col('campaigns').findOneAndUpdate({ _id: c._id }, { $set: { feedback: { ...req.body, by: req.user._id, at: now() } } });
  res.json(after.feedback);
});

/* ---------------- League side ---------------- */
const deliverableSchema = Joi.object({
  type: Joi.string().valid(...DELIVERABLE_TYPES).required(), platform: Joi.string().max(40), creatorId: S.id, franchiseId: S.id,
  quantity: Joi.number().integer().min(1).default(1), dueDate: Joi.date().iso().required(), description: Joi.string().max(1000),
  requiresCreatorApproval: Joi.boolean().default(true),
});

admin.post('/:id/proposal', {
  summary: 'Send a proposal for a brief (checks inventory, exclusivity and creator bookings)', roles: ['admin'], params: S.idParam,
  body: Joi.object({
    pricePaise: S.paise.required(), gstRatePct: Joi.number().min(0).max(28).required(), deliverables: Joi.array().items(deliverableSchema).min(1).required(),
    milestones: Joi.array().items(Joi.object({ label: Joi.string().max(120).required(), amountPaise: S.paise.min(1).required(), dueDate: Joi.date().iso().required(), requiredForConfirmation: Joi.boolean().default(false) })).min(1).required(),
    usageLicence: Joi.object({ platforms: Joi.array().items(Joi.string()).min(1).required(), territory: Joi.string().required(), expiresAt: Joi.date().iso().required(), paidMediaAllowed: Joi.boolean().default(false), rawFootageIncluded: Joi.boolean().default(false) }).required(),
    cancellationTerms: Joi.string().max(2000).required(), termsVersion: Joi.string().max(40).required(), validUntil: Joi.date().iso().required(),
    overrideConflicts: Joi.boolean().default(false), overrideReason: Joi.string().max(300).when('overrideConflicts', { is: true, then: Joi.required() }),
  }),
}, async (req, res) => {
  const c = await load(req.params.id);
  if (!['brief_submitted', 'proposal_sent', 'declined'].includes(c.status)) throw E.conflict(`Campaign is ${c.status}`);
  const b = req.body;
  const gst = Math.round(b.pricePaise * b.gstRatePct / 100);
  const msTotal = b.milestones.reduce((a, m) => a + m.amountPaise, 0);
  if (msTotal !== b.pricePaise + gst) throw E.unprocessable(`Milestones must add up to the total including GST (${b.pricePaise + gst} paise)`);
  const proposal = { ...b, gstPaise: gst, totalPaise: b.pricePaise + gst, deliverables: b.deliverables.map((d) => ({ _id: newId(), ...d })), sentBy: req.user._id, sentAt: now() };
  delete proposal.overrideConflicts;
  const conflicts = await checkConflicts(c, proposal);
  if (conflicts.length && !b.overrideConflicts) throw E.conflict('Conflicts found', conflicts);
  const deliverables = proposal.deliverables.map((d) => ({ ...d, status: 'planned', creatorApproval: d.requiresCreatorApproval ? 'pending' : 'not_required', approvals: {}, comments: [] }));
  const after = await col('campaigns').findOneAndUpdate({ _id: c._id }, { $set: { status: 'proposal_sent', proposal, deliverables, conflictsOverridden: conflicts.length ? conflicts : null }, $push: { history: { at: now(), status: 'proposal_sent', by: req.user._id } } });
  await audit(req.user, 'campaign.proposal', 'campaign', c._id, { after: proposal, reason: b.overrideReason });
  await sendMessage({ userId: c.createdBy, subject: `Proposal ready: ${c.title}`, body: `A proposal for ${c.ref} is ready to review.`, category: 'campaign' });
  res.json(after);
});

async function maybeConfirm(id) {
  const c = await col('campaigns').findOne({ _id: id });
  if (c.status !== 'accepted') return c;
  const creatorsOk = c.deliverables.every((d) => d.creatorApproval !== 'pending' && d.creatorApproval !== 'declined');
  const payOk = c.milestones.filter((m) => m.requiredForConfirmation).every((m) => m.status === 'paid') && c.milestones.some((m) => m.status === 'paid');
  if (creatorsOk && payOk) {
    return col('campaigns').findOneAndUpdate({ _id: id }, { $set: { status: 'confirmed', confirmedAt: now() }, $push: { history: { at: now(), status: 'confirmed', by: 'system' } } });
  }
  return c;
}

admin.post('/:id/creator-approvals', {
  summary: 'Record a creator or franchise approval for a deliverable', roles: ['admin'], params: S.idParam,
  body: Joi.object({ deliverableId: S.id.required(), decision: Joi.string().valid('approved', 'declined').required(), evidence: Joi.string().max(500).required() }),
}, async (req, res) => {
  const c = await load(req.params.id);
  const { d, i } = deliverable(c, req.body.deliverableId);
  if (d.creatorApproval === 'not_required') throw E.conflict('This deliverable needs no creator approval');
  await col('campaigns').updateOne({ _id: c._id }, { $set: { [`deliverables.${i}.creatorApproval`]: req.body.decision, [`deliverables.${i}.creatorApprovalEvidence`]: req.body.evidence } });
  await audit(req.user, 'campaign.creator_approval', 'campaign', c._id, { after: { deliverableId: d._id, decision: req.body.decision } });
  res.json(await maybeConfirm(c._id));
});

admin.post('/:id/milestones/:milestoneId/mark-paid', {
  summary: 'Mark a sponsorship invoice milestone as paid (finance)', roles: ['finance', 'admin'], params: Joi.object({ id: S.id.required(), milestoneId: S.id.required() }),
  body: Joi.object({ paymentReference: Joi.string().max(120).required(), receivedAt: Joi.date().iso().required(), amountPaise: S.paise.required() }),
}, async (req, res) => {
  const c = await load(req.params.id);
  const i = c.milestones.findIndex((m) => m._id === req.params.milestoneId);
  if (i < 0) throw E.notFound('Milestone');
  if (c.milestones[i].status === 'paid') throw E.conflict('Milestone is already paid');
  if (req.body.amountPaise !== c.milestones[i].amountPaise) throw E.unprocessable('Amount does not match the milestone; record a part payment through finance reconciliation');
  await col('campaigns').updateOne({ _id: c._id }, { $set: { [`milestones.${i}.status`]: 'paid', [`milestones.${i}.payment`]: { ...req.body, recordedBy: req.user._id } } });
  await audit(req.user, 'campaign.milestone.paid', 'campaign', c._id, { after: { milestoneId: req.params.milestoneId, ...req.body } });
  res.json(await maybeConfirm(c._id));
});

admin.post('/:id/deliverables/:deliverableId/drafts', {
  summary: 'Submit a creator draft for brand and league review', roles: ['admin', 'media'], params: Joi.object({ id: S.id.required(), deliverableId: S.id.required() }),
  body: Joi.object({ assetId: S.id, previewUrl: Joi.string().uri(), caption: Joi.string().max(2200), notes: Joi.string().max(1000) }).or('assetId', 'previewUrl'),
}, async (req, res) => {
  const c = await load(req.params.id);
  if (!['confirmed', 'in_delivery'].includes(c.status)) throw E.conflict('Drafts open once the campaign is confirmed');
  const { d, i } = deliverable(c, req.params.deliverableId);
  if (!['planned', 'changes_requested'].includes(d.status)) throw E.conflict(`Deliverable is ${d.status}`);
  const after = await col('campaigns').findOneAndUpdate({ _id: c._id }, {
    $set: { status: 'in_delivery', [`deliverables.${i}.status`]: 'draft_submitted', [`deliverables.${i}.approvals`]: {} },
    $push: { [`deliverables.${i}.drafts`]: { ...req.body, by: req.user._id, at: now() } },
  });
  await sendMessage({ userId: c.createdBy, subject: `Draft ready for review: ${c.title}`, body: `A ${d.type} draft for ${c.ref} is waiting for your review.`, category: 'campaign' });
  res.json(after.deliverables[i]);
});

admin.post('/:id/deliverables/:deliverableId/publish', {
  summary: 'Record a published deliverable (needs both approvals and a paid-partnership disclosure)', roles: ['admin', 'media'], params: Joi.object({ id: S.id.required(), deliverableId: S.id.required() }),
  body: Joi.object({ liveUrl: Joi.string().uri().required(), disclosure: Joi.string().valid('paid_partnership_label', 'branded_content_tag', 'ad_hashtag').required(), publishedAt: Joi.date().iso().required() }),
}, async (req, res) => {
  const c = await load(req.params.id);
  const { d, i } = deliverable(c, req.params.deliverableId);
  if (d.status !== 'approved') throw E.conflict('Only approved drafts can be published');
  const after = await col('campaigns').findOneAndUpdate({ _id: c._id }, { $set: { [`deliverables.${i}.status`]: 'published', [`deliverables.${i}.liveUrl`]: req.body.liveUrl, [`deliverables.${i}.disclosure`]: req.body.disclosure, [`deliverables.${i}.publishedAt`]: req.body.publishedAt } });
  await audit(req.user, 'campaign.deliverable.publish', 'campaign', c._id, { after: { deliverableId: d._id, ...req.body } });
  res.json(after.deliverables[i]);
});

admin.post('/:id/deliverables/:deliverableId/metrics', {
  summary: 'Record performance metrics for a published deliverable', roles: ['admin', 'media'], params: Joi.object({ id: S.id.required(), deliverableId: S.id.required() }),
  body: Joi.object({ views: Joi.number().integer().min(0), reach: Joi.number().integer().min(0), engagements: Joi.number().integer().min(0), asOf: Joi.date().iso().required(), source: Joi.string().max(200).required() }),
}, async (req, res) => {
  const c = await load(req.params.id);
  const { d, i } = deliverable(c, req.params.deliverableId);
  if (d.status !== 'published') throw E.conflict('Metrics are recorded after publishing');
  const after = await col('campaigns').findOneAndUpdate({ _id: c._id }, { $set: { [`deliverables.${i}.metrics`]: req.body } });
  res.json(after.deliverables[i]);
});

admin.post('/:id/close', {
  summary: 'Close a campaign after reconciling deliverables', roles: ['admin'], params: S.idParam,
  body: Joi.object({ makeGoods: Joi.array().items(Joi.object({ deliverableId: S.id.required(), resolution: Joi.string().valid('make_good', 'credit', 'refund', 'waived').required(), note: Joi.string().max(500).required() })).default([]), summary: Joi.string().max(2000).required() }),
}, async (req, res) => {
  const c = await load(req.params.id);
  if (!['confirmed', 'in_delivery'].includes(c.status)) throw E.conflict(`Campaign is ${c.status}`);
  const resolved = new Set(req.body.makeGoods.map((m) => m.deliverableId));
  const open = c.deliverables.filter((d) => d.status !== 'published' && !resolved.has(d._id));
  if (open.length) throw E.unprocessable('Some deliverables are neither published nor resolved', open.map((d) => d._id));
  const after = await col('campaigns').findOneAndUpdate({ _id: c._id }, { $set: { status: 'completed', closure: { ...req.body, by: req.user._id, at: now() } }, $push: { history: { at: now(), status: 'completed', by: req.user._id } } });
  await audit(req.user, 'campaign.close', 'campaign', c._id, { after: after.closure });
  res.json(after);
});

module.exports = { routers: [r.router, admin.router], ACTIVE, hasRole };
