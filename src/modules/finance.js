'use strict';
const Joi = require('joi');
const { col } = require('../db');
const { createRouter } = require('../lib/registry');
const { now, newId, nextRef, paginate, pick, toCsv } = require('../lib/util');
const S = require('../lib/schemas');
const E = require('../lib/errors');
const { audit } = require('../lib/audit');
const { sendMessage } = require('../lib/notify');

const fin = createRouter('/admin/finance', 'Admin: Finance & Fulfilment');
const ROLES = ['admin', 'finance'];
const PAYEE_TYPES = ['official', 'franchise', 'vendor', 'creator', 'player'];

function filterFrom(q, keys) {
  const f = {};
  for (const k of keys) if (q[k] !== undefined) f[k] = q[k];
  return f;
}

async function makerChecker(collection, id, user, decision, reason, onApprove) {
  const doc = await col(collection).findOne({ _id: id });
  if (!doc) throw E.notFound('Record');
  if (doc.status !== 'pending_approval') throw E.conflict(`This is ${doc.status}`);
  if (doc.requestedBy === user._id) throw E.forbidden('A different user must approve this');
  const set = { status: decision === 'approve' ? 'approved' : 'rejected', decidedBy: user._id, decidedAt: now(), decisionReason: reason || null };
  if (decision === 'approve' && onApprove) Object.assign(set, await onApprove(doc));
  const after = await col(collection).findOneAndUpdate({ _id: id }, { $set: set });
  return { before: doc, after };
}

/* ---------- Gateway settlements ---------- */
fin.post('/settlements/import', {
  summary: 'Import a gateway settlement report and match each line to a captured payment',
  description: 'Lines that match no payment, or whose gross differs from the payment, open reconciliation exceptions. A settlement id can be imported once.',
  roles: ROLES,
  body: Joi.object({
    settlementId: Joi.string().max(80).required(), settledOn: Joi.date().iso().required(), utr: Joi.string().max(40),
    rows: Joi.array().min(1).max(5000).items(Joi.object({
      paymentId: Joi.string().max(80).required(), grossPaise: S.paise.required(), feePaise: S.paise.required(), taxOnFeePaise: S.paise.default(0),
    })).required(),
  }),
}, async (req, res) => {
  if (await col('settlements').findOne({ settlementId: req.body.settlementId })) throw E.conflict('This settlement has already been imported');
  const orders = await col('orders').find({ 'payments.id': { $in: req.body.rows.map((r) => r.paymentId) } });
  const byPayment = {};
  for (const o of orders) for (const p of o.payments || []) if (p.status === 'captured') byPayment[p.id] = { order: o, payment: p };
  const lines = [];
  let exceptions = 0;
  for (const row of req.body.rows) {
    const netPaise = row.grossPaise - row.feePaise - row.taxOnFeePaise;
    const m = byPayment[row.paymentId];
    let status = 'matched';
    if (!m) status = 'unmatched';
    else if (m.payment.amountPaise !== row.grossPaise) status = 'amount_mismatch';
    if (status !== 'matched') {
      exceptions++;
      await col('reconciliation_exceptions').insertOne({ _id: newId(), type: `settlement_${status}`, settlementId: req.body.settlementId, paymentId: row.paymentId, orderId: m ? m.order._id : null, expected: m ? m.payment.amountPaise : null, received: row.grossPaise, status: 'open', createdAt: now() });
    }
    lines.push({ ...row, netPaise, orderId: m ? m.order._id : null, orderNo: m ? m.order.orderNo : null, status });
  }
  const totals = lines.reduce((t, l) => ({ grossPaise: t.grossPaise + l.grossPaise, feePaise: t.feePaise + l.feePaise, taxOnFeePaise: t.taxOnFeePaise + l.taxOnFeePaise, netPaise: t.netPaise + l.netPaise }), { grossPaise: 0, feePaise: 0, taxOnFeePaise: 0, netPaise: 0 });
  const doc = await col('settlements').insertOne({ _id: newId(), settlementId: req.body.settlementId, settledOn: req.body.settledOn, utr: req.body.utr || null, lines, totals, matched: lines.length - exceptions, exceptions, importedBy: req.user._id, createdAt: now() });
  for (const l of lines.filter((x) => x.orderId)) await col('orders').updateOne({ _id: l.orderId }, { $set: { settlement: { settlementId: req.body.settlementId, settledOn: req.body.settledOn, feePaise: l.feePaise, netPaise: l.netPaise } } });
  await audit(req.user, 'settlement.import', 'settlement', doc._id, { after: { settlementId: doc.settlementId, totals, exceptions } });
  res.status(201).json(doc);
});

fin.get('/settlements', { summary: 'Imported gateway settlements', roles: ROLES, query: Joi.object(S.paging) }, async (req, res) => {
  const p = await paginate(col('settlements'), {}, req.query);
  res.json({ ...p, items: p.items.map((s) => ({ ...s, lines: undefined, lineCount: s.lines.length })) });
});

/* ---------- Invoices and credit notes ---------- */
fin.get('/invoices', {
  summary: 'Tax invoices issued for paid orders', roles: ROLES, query: Joi.object({ seasonId: S.id, from: Joi.date().iso(), to: Joi.date().iso(), ...S.paging }),
}, async (req, res) => {
  const f = { invoiceNo: { $exists: true } };
  if (req.query.seasonId) f.seasonId = req.query.seasonId;
  if (req.query.from || req.query.to) f.paidAt = { ...(req.query.from ? { $gte: req.query.from } : {}), ...(req.query.to ? { $lte: req.query.to } : {}) };
  const p = await paginate(col('orders'), f, req.query, { paidAt: -1 });
  res.json({ ...p, items: p.items.map((o) => ({ ...pick(o, ['_id', 'orderNo', 'invoiceNo', 'receiptNo', 'paidAt', 'amountPaise', 'tax', 'refundedPaise', 'seasonId']) })) });
});

fin.post('/credit-notes', {
  summary: 'Issue a GST credit note for a processed refund (one per refund)', roles: ROLES,
  body: Joi.object({ refundId: S.id.required(), note: Joi.string().max(500) }),
}, async (req, res) => {
  const rf = await col('refunds').findOne({ _id: req.body.refundId });
  if (!rf) throw E.notFound('Refund');
  if (rf.status !== 'processed') throw E.unprocessable('A credit note is issued once the refund is processed');
  if (await col('credit_notes').findOne({ refundId: rf._id })) throw E.conflict('A credit note already exists for this refund');
  const o = await col('orders').findOne({ _id: rf.orderId });
  const rate = o && o.tax ? o.tax.gstRatePercent || 18 : 18;
  const taxable = Math.round((rf.amountPaise * 100) / (100 + rate));
  const doc = await col('credit_notes').insertOne({
    _id: newId(), creditNoteNo: await nextRef('CN', 'credit_note'), refundId: rf._id, orderId: rf.orderId, invoiceNo: o ? o.invoiceNo : null,
    amountPaise: rf.amountPaise, taxablePaise: taxable, gstPaise: rf.amountPaise - taxable, gstRatePercent: rate, note: req.body.note || null, issuedBy: req.user._id, issuedAt: now(),
  });
  await audit(req.user, 'credit_note.issue', 'credit_note', doc._id, { after: doc });
  res.status(201).json(doc);
});

fin.get('/credit-notes', { summary: 'Credit notes issued', roles: ROLES, query: Joi.object({ orderId: S.id, ...S.paging }) }, async (req, res) => {
  res.json(await paginate(col('credit_notes'), filterFrom(req.query, ['orderId']), req.query, { issuedAt: -1 }));
});

/* ---------- Disputes and chargebacks ---------- */
const DISPUTE_FLOW = { open: ['under_review', 'accepted'], under_review: ['evidence_submitted', 'accepted'], evidence_submitted: ['won', 'lost'], won: [], lost: [], accepted: [] };

fin.post('/disputes', {
  summary: 'Record a chargeback or payment dispute raised by the gateway', roles: ROLES,
  body: Joi.object({ orderId: S.id.required(), gatewayDisputeId: Joi.string().max(80).required(), amountPaise: S.paise.min(1).required(), reason: Joi.string().max(300).required(), respondBy: Joi.date().iso().required() }),
}, async (req, res) => {
  const o = await col('orders').findOne({ _id: req.body.orderId });
  if (!o) throw E.notFound('Order');
  if (req.body.amountPaise > o.amountPaise) throw E.badRequest('Dispute amount exceeds the order amount');
  if (await col('disputes').findOne({ gatewayDisputeId: req.body.gatewayDisputeId })) throw E.conflict('This dispute is already recorded');
  const doc = await col('disputes').insertOne({ _id: newId(), ref: await nextRef('DSP', 'dispute'), ...req.body, orderNo: o.orderNo, status: 'open', history: [{ at: now(), status: 'open', by: req.user._id }], createdBy: req.user._id, createdAt: now() });
  await col('orders').updateOne({ _id: o._id }, { $set: { disputed: true } });
  await audit(req.user, 'dispute.create', 'dispute', doc._id, { after: doc });
  res.status(201).json(doc);
});

fin.get('/disputes', { summary: 'Chargebacks and disputes', roles: ROLES, query: Joi.object({ status: Joi.string().valid(...Object.keys(DISPUTE_FLOW)), ...S.paging }) }, async (req, res) => {
  res.json(await paginate(col('disputes'), filterFrom(req.query, ['status']), req.query));
});

fin.patch('/disputes/:id', {
  summary: 'Move a dispute on: review, evidence submitted, accepted, won or lost', roles: ROLES, params: S.idParam,
  body: Joi.object({ status: Joi.string().valid(...Object.keys(DISPUTE_FLOW)).required(), note: Joi.string().max(1000), evidenceAssetIds: Joi.array().items(S.id).max(20) }),
}, async (req, res) => {
  const d = await col('disputes').findOne({ _id: req.params.id });
  if (!d) throw E.notFound('Dispute');
  if (!DISPUTE_FLOW[d.status].includes(req.body.status)) throw E.conflict(`A dispute cannot move from ${d.status} to ${req.body.status}`);
  if (req.body.status === 'evidence_submitted' && !(req.body.evidenceAssetIds || []).length) throw E.badRequest('Attach the evidence submitted');
  const set = { status: req.body.status, updatedAt: now() };
  if (req.body.evidenceAssetIds) set.evidenceAssetIds = req.body.evidenceAssetIds;
  if (['won', 'lost', 'accepted'].includes(req.body.status)) set.closedAt = now();
  const after = await col('disputes').findOneAndUpdate({ _id: d._id }, { $set: set, $push: { history: { at: now(), status: req.body.status, by: req.user._id, note: req.body.note || null } } });
  if (set.closedAt) await col('orders').updateOne({ _id: d.orderId }, { $set: { disputed: false, disputeOutcome: req.body.status } });
  await audit(req.user, 'dispute.update', 'dispute', d._id, { before: d, after, reason: req.body.note });
  res.json(after);
});

/* ---------- Payouts (maker-checker) ---------- */
fin.post('/payouts', {
  summary: 'Request a payout to an official, franchise, vendor or creator (needs a second approver)', roles: ROLES,
  body: Joi.object({ payeeType: Joi.string().valid(...PAYEE_TYPES).required(), payeeId: S.id.required(), amountPaise: S.paise.min(1).required(), purpose: Joi.string().max(300).required(), reference: Joi.string().max(120), fixtureIds: Joi.array().items(S.id).max(50) }),
}, async (req, res) => {
  if (req.body.payeeType === 'official') {
    const bank = await col('official_bank_details').findOne({ userId: req.body.payeeId, status: 'approved' });
    if (!bank) throw E.unprocessable('This official has no approved bank details');
  }
  const doc = await col('payouts').insertOne({ _id: newId(), payoutNo: await nextRef('PO', 'payout'), ...req.body, status: 'pending_approval', requestedBy: req.user._id, createdAt: now() });
  await audit(req.user, 'payout.request', 'payout', doc._id, { after: doc });
  res.status(201).json(doc);
});

fin.get('/payouts', {
  summary: 'Payouts and their approval status', roles: ROLES,
  query: Joi.object({ status: Joi.string().valid('pending_approval', 'approved', 'rejected', 'paid'), payeeType: Joi.string().valid(...PAYEE_TYPES), payeeId: S.id, ...S.paging }),
}, async (req, res) => {
  res.json(await paginate(col('payouts'), filterFrom(req.query, ['status', 'payeeType', 'payeeId']), req.query));
});

fin.post('/payouts/:id/decision', {
  summary: 'Approve or reject a payout (a different user from the requester)', roles: ROLES, params: S.idParam,
  body: Joi.object({ decision: Joi.string().valid('approve', 'reject').required(), reason: Joi.string().max(500) }),
}, async (req, res) => {
  const { before, after } = await makerChecker('payouts', req.params.id, req.user, req.body.decision, req.body.reason);
  await audit(req.user, `payout.${req.body.decision}`, 'payout', before._id, { before, after, reason: req.body.reason });
  res.json(after);
});

fin.post('/payouts/:id/mark-paid', {
  summary: 'Record the bank transfer for an approved payout', roles: ROLES, params: S.idParam,
  body: Joi.object({ utr: Joi.string().pattern(/^[A-Za-z0-9]{6,30}$/).required(), paidOn: Joi.date().iso().required() }),
}, async (req, res) => {
  const p = await col('payouts').findOne({ _id: req.params.id });
  if (!p) throw E.notFound('Payout');
  if (p.status !== 'approved') throw E.conflict(`Payout is ${p.status}`);
  const after = await col('payouts').findOneAndUpdate({ _id: p._id }, { $set: { status: 'paid', utr: req.body.utr, paidOn: req.body.paidOn, paidMarkedBy: req.user._id } });
  if (p.payeeType === 'official') await sendMessage({ userId: p.payeeId, subject: 'Payment sent', body: `Your payment ${p.payoutNo} has been sent. Bank reference ${req.body.utr}.` });
  await audit(req.user, 'payout.paid', 'payout', p._id, { before: p, after });
  res.json(after);
});

/* ---------- Ledger adjustments (maker-checker) ---------- */
fin.post('/adjustments', {
  summary: 'Propose a manual ledger adjustment (needs a second approver)', roles: ROLES,
  body: Joi.object({ orderId: S.id, amountPaise: Joi.number().integer().invalid(0).required(), category: Joi.string().valid('write_off', 'gateway_fee', 'bank_charge', 'correction', 'other').required(), reason: Joi.string().max(1000).required() }),
}, async (req, res) => {
  if (req.body.orderId && !(await col('orders').findOne({ _id: req.body.orderId }))) throw E.badRequest('Unknown order');
  const doc = await col('ledger_adjustments').insertOne({ _id: newId(), ref: await nextRef('ADJ', 'adjustment'), ...req.body, status: 'pending_approval', requestedBy: req.user._id, createdAt: now() });
  await audit(req.user, 'adjustment.request', 'ledger_adjustment', doc._id, { after: doc, reason: req.body.reason });
  res.status(201).json(doc);
});

fin.get('/adjustments', { summary: 'Ledger adjustments', roles: ROLES, query: Joi.object({ status: Joi.string().valid('pending_approval', 'approved', 'rejected'), ...S.paging }) }, async (req, res) => {
  res.json(await paginate(col('ledger_adjustments'), filterFrom(req.query, ['status']), req.query));
});

fin.post('/adjustments/:id/decision', {
  summary: 'Approve or reject a ledger adjustment (a different user from the requester)', roles: ROLES, params: S.idParam,
  body: Joi.object({ decision: Joi.string().valid('approve', 'reject').required(), reason: Joi.string().max(500) }),
}, async (req, res) => {
  const { before, after } = await makerChecker('ledger_adjustments', req.params.id, req.user, req.body.decision, req.body.reason, async () => ({ postedAt: now() }));
  await audit(req.user, `adjustment.${req.body.decision}`, 'ledger_adjustment', before._id, { before, after, reason: req.body.reason });
  res.json(after);
});

/* ---------- Exports ---------- */
fin.get('/reconciliation/export', {
  summary: 'Download reconciliation exceptions as CSV', roles: ROLES, query: Joi.object({ status: Joi.string().valid('open', 'resolved') }),
}, async (req, res) => {
  const rows = await col('reconciliation_exceptions').find(filterFrom(req.query, ['status']), { sort: { createdAt: -1 } });
  res.set('Content-Disposition', 'attachment; filename="reconciliation-exceptions.csv"');
  res.type('text/csv').send(toCsv(rows, ['_id', 'type', 'status', 'orderId', 'paymentId', 'settlementId', 'expected', 'received', 'createdAt', 'resolvedAt', 'note']));
});

module.exports = { routers: [fin.router], makerChecker, DISPUTE_FLOW };
