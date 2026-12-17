'use strict';
const Joi = require('joi');
const { col } = require('../db');
const { createRouter } = require('../lib/registry');
const { paginate, toCsv } = require('../lib/util');
const S = require('../lib/schemas');
const { verifyChain } = require('../lib/audit');

const admin = createRouter('/admin', 'Admin: Dashboard, Reports & Audit');

admin.get('/dashboard', { summary: 'Overview widgets: registrations, payments, kit, matches, brand pipeline, campaigns, revenue and alerts', roles: ['admin', 'finance'], query: Joi.object({ seasonId: S.id }) }, async (req, res) => {
  const s = req.query.seasonId ? { seasonId: req.query.seasonId } : {};
  const count = (c, f) => col(c).countDocuments({ ...s, ...f });
  const [regTotal, regPaid, regPending, regMinorsUnverified, kitAwaiting, kitDispatched, kitIssues] = await Promise.all([
    count('registrations', {}), count('registrations', { 'status.payment': 'paid' }), count('registrations', { 'status.application': 'submitted' }),
    count('registrations', { isMinor: true, 'guardian.verified': false }),
    count('orders', { 'fulfilment.status': { $in: ['paid_pending_dispatch', 'packed', 'backorder', 'collection_ready'] } }), count('orders', { 'fulfilment.status': 'dispatched' }), count('orders', { 'fulfilment.status': { $in: ['delivery_exception', 'exchange_requested', 'backorder'] } }),
  ]);
  const upcoming = await col('fixtures').find({ ...s, status: { $in: ['scheduled', 'confirmed', 'toss_pending'] }, startTime: { $gte: new Date() } }, { sort: { startTime: 1 }, limit: 5 });
  const live = await col('fixtures').countDocuments({ ...s, status: { $in: ['live', 'innings_break'] } });
  const pendingResults = await col('fixtures').countDocuments({ ...s, status: 'result_pending_approval' });
  const paidOrders = await col('orders').find({ ...s, paymentStatus: { $in: ['paid', 'partially_refunded'] } });
  const revenuePaise = paidOrders.reduce((a, o) => a + o.amountPaise - (o.refundedPaise || 0), 0);
  const campaigns = await col('campaigns').find({});
  const pipeline = {};
  for (const c of campaigns) pipeline[c.status] = (pipeline[c.status] || 0) + 1;
  const overdueDeliverables = campaigns.flatMap((c) => (c.deliverables || []).filter((d) => d.status !== 'published' && d.dueDate && new Date(d.dueDate) < new Date())).length;
  const leads = await col('enquiries').countDocuments({ stage: { $in: ['new', 'contacted'] } });
  const alerts = [];
  const exceptions = await col('reconciliation_exceptions').countDocuments({ status: 'open' });
  if (exceptions) alerts.push({ type: 'payment_exception', count: exceptions });
  const refundsPending = await col('refunds').countDocuments({ status: 'pending_approval' });
  if (refundsPending) alerts.push({ type: 'refund_approval', count: refundsPending });
  const openIncidents = await col('incidents').countDocuments({ status: 'open', severity: 'high' });
  if (openIncidents) alerts.push({ type: 'high_severity_incident', count: openIncidents });
  const casesUnacked = await col('cases').countDocuments({ status: 'submitted', submittedAt: { $lt: new Date(Date.now() - 48 * 3600000) } });
  if (casesUnacked) alerts.push({ type: 'case_acknowledgement_overdue', count: casesUnacked });
  if (pendingResults) alerts.push({ type: 'results_awaiting_approval', count: pendingResults });
  res.json({
    registrations: { total: regTotal, paid: regPaid, awaitingReview: regPending, minorsAwaitingGuardian: regMinorsUnverified },
    kit: { awaitingDispatch: kitAwaiting, dispatched: kitDispatched, exceptions: kitIssues },
    matches: { live, awaitingResultApproval: pendingResults, upcoming: upcoming.map((f) => ({ _id: f._id, matchNo: f.matchNo, startTime: f.startTime, status: f.status })) },
    commercial: { openLeads: leads, campaignsByStatus: pipeline, overdueDeliverables },
    revenue: { registrationAndKitPaise: revenuePaise },
    alerts,
  });
});

admin.get('/audit-logs', {
  summary: 'Search the audit trail', roles: ['admin'],
  query: Joi.object({ actorId: S.id, entity: Joi.string().max(60), entityId: Joi.string().max(64), action: Joi.string().max(80), from: Joi.date().iso(), to: Joi.date().iso(), ...S.paging }),
}, async (req, res) => {
  const q = req.query; const f = {};
  for (const k of ['actorId', 'entity', 'entityId', 'action']) if (q[k]) f[k] = q[k];
  if (q.from || q.to) f.at = { ...(q.from ? { $gte: q.from } : {}), ...(q.to ? { $lte: q.to } : {}) };
  res.json(await paginate(col('audit_logs'), f, q, { seq: -1 }));
});

admin.get('/audit-logs/verify', { summary: 'Check the audit log hash chain for tampering', roles: ['super_admin'] }, async (req, res) => {
  res.json(await verifyChain());
});

const REPORTS = {
  registrations: {
    columns: ['registrationNo', 'fullName', 'district', 'franchise', 'application', 'payment', 'kit', 'sporting', 'createdAt'],
    rows: async (seasonId) => {
      const regs = await col('registrations').find(seasonId ? { seasonId } : {}, { sort: { createdAt: 1 } });
      const fr = Object.fromEntries((await col('franchises').find({})).map((f) => [f._id, f.name]));
      return regs.map((r) => ({ registrationNo: r.registrationNo || '', fullName: r.profile.fullName, district: r.location ? r.location.city : '', franchise: r.allocation && r.allocation.franchiseId ? fr[r.allocation.franchiseId] : '', application: r.status.application, payment: r.status.payment, kit: r.status.kit, sporting: r.status.sporting, createdAt: r.createdAt }));
    },
  },
  payments: {
    columns: ['orderNo', 'receiptNo', 'paymentStatus', 'taxablePaise', 'gstPaise', 'amountPaise', 'paidAt', 'refundedPaise', 'kitStatus'],
    rows: async (seasonId) => (await col('orders').find(seasonId ? { seasonId } : {}, { sort: { createdAt: 1 } })).map((o) => ({ orderNo: o.orderNo, receiptNo: o.receiptNo || '', paymentStatus: o.paymentStatus, taxablePaise: o.tax ? o.tax.taxablePaise : '', gstPaise: o.tax ? o.tax.gstPaise : '', amountPaise: o.amountPaise, paidAt: o.paidAt || '', refundedPaise: o.refundedPaise || 0, kitStatus: o.fulfilment ? o.fulfilment.status : '' })),
  },
  fixtures: {
    columns: ['matchNo', 'stage', 'startTime', 'status', 'result'],
    rows: async (seasonId) => (await col('fixtures').find(seasonId ? { seasonId } : {}, { sort: { startTime: 1 } })).map((f) => ({ matchNo: f.matchNo, stage: f.stage, startTime: f.startTime, status: f.status, result: f.result ? f.result.summary : '' })),
  },
  campaigns: {
    columns: ['ref', 'title', 'status', 'totalPaise', 'paidPaise', 'deliverables', 'published'],
    rows: async () => (await col('campaigns').find({})).map((c) => ({ ref: c.ref, title: c.title, status: c.status, totalPaise: c.proposal ? c.proposal.totalPaise : 0, paidPaise: (c.milestones || []).filter((m) => m.status === 'paid').reduce((a, m) => a + m.amountPaise, 0), deliverables: (c.deliverables || []).length, published: (c.deliverables || []).filter((d) => d.status === 'published').length })),
  },
};

admin.get('/reports/:name', {
  summary: 'Download an operational, sporting, financial or commercial report as CSV or JSON', roles: ['admin', 'finance'],
  params: Joi.object({ name: Joi.string().valid(...Object.keys(REPORTS)).required() }), query: Joi.object({ seasonId: S.id, format: Joi.string().valid('csv', 'json').default('csv') }),
  responses: { 200: { description: 'Report', content: { 'text/csv': { schema: { type: 'string' } }, 'application/json': { schema: { type: 'object' } } } } },
}, async (req, res) => {
  const rep = REPORTS[req.params.name];
  const rows = await rep.rows(req.query.seasonId);
  if (req.query.format === 'json') return res.json({ items: rows });
  res.type('text/csv').set('Content-Disposition', `attachment; filename="${req.params.name}.csv"`).send(toCsv(rows, rep.columns));
});

module.exports = { routers: [admin.router] };
