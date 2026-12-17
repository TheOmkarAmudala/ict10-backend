'use strict';
const Joi = require('joi');
const crypto = require('crypto');
const config = require('../config');
const { col } = require('../db');
const { createRouter } = require('../lib/registry');
const { now, newId, nextRef, paginate, pick } = require('../lib/util');
const S = require('../lib/schemas');
const E = require('../lib/errors');
const { audit } = require('../lib/audit');
const { isAdmin, hasRole } = require('../lib/auth');
const { sendMessage } = require('../lib/notify');
const gateway = require('../services/gateway');

const checkout = createRouter('/registrations', 'Payments & Orders');
const pay = createRouter('/payments', 'Payments & Orders');
const orders = createRouter('/orders', 'Payments & Orders');
const admin = createRouter('/admin', 'Admin: Finance & Fulfilment');

const LEGAL_ENTITY = {
  name: process.env.LEGAL_ENTITY_NAME || 'ICL T10 League (legal entity to be confirmed)',
  gstin: process.env.LEGAL_ENTITY_GSTIN || null,
  address: process.env.LEGAL_ENTITY_ADDRESS || null,
  grievanceContact: process.env.GRIEVANCE_CONTACT || null,
};

function taxBreakdown(pricePaise, ratePercent, inclusive) {
  if (inclusive) {
    const taxable = Math.round((pricePaise * 100) / (100 + ratePercent));
    return { ratePercent, taxablePaise: taxable, gstPaise: pricePaise - taxable, totalPaise: pricePaise };
  }
  const gst = Math.round((pricePaise * ratePercent) / 100);
  return { ratePercent, taxablePaise: pricePaise, gstPaise: gst, totalPaise: pricePaise + gst };
}

async function exception(type, details) {
  return col('reconciliation_exceptions').insertOne({ _id: newId(), type, details, status: 'open', createdAt: now() });
}

async function syncRegistration(order, set) {
  if (order.registrationId) await col('registrations').updateOne({ _id: order.registrationId }, { $set: set });
}

/* ---------------- Checkout ---------------- */
checkout.post('/:id/checkout', {
  summary: 'Start payment for the registration package (hosted checkout)',
  description: 'Requires an `Idempotency-Key` header; repeating the same key returns the first response. The order is marked paid only after server-side verification (signed callback or signed webhook).',
  auth: true, params: S.idParam,
  headers: { 'Idempotency-Key': { required: true, schema: { type: 'string', minLength: 8, maxLength: 100 } } },
}, async (req, res) => {
  const key = req.get('Idempotency-Key');
  if (!key || !/^[A-Za-z0-9_-]{8,100}$/.test(key)) throw E.badRequest('Idempotency-Key header (8-100 letters, digits, - or _) is required');
  const scope = `checkout:${req.user._id}`;
  const prior = await col('idempotency_keys').findOne({ scope, key });
  if (prior) {
    if (prior.registrationId !== req.params.id) throw E.conflict('Idempotency-Key was already used for another request');
    return res.set('Idempotent-Replay', 'true').status(prior.status).json(prior.response);
  }
  const r = await col('registrations').findOne({ _id: req.params.id, userId: req.user._id });
  if (!r) throw E.notFound('Registration');
  if (!r.kit) throw E.unprocessable('This registration has no package to pay for');
  if (['rejected', 'draft'].includes(r.status.application)) throw E.unprocessable(`Payment is not possible while the application is ${r.status.application}`);
  if (!['unpaid', 'failed', 'initiated', 'pending'].includes(r.status.payment)) throw E.conflict(`Payment is already ${r.status.payment}`);
  if (!r.kit.size) throw E.unprocessable('Choose a kit size before paying');
  const product = await col('products').findOne({ _id: r.kit.productId });
  if (!product || !product.active) throw E.unprocessable('This package is no longer on sale');
  const variant = product.kitVariants.find((v) => v.size === r.kit.size);
  if (!variant || variant.stock <= 0) throw E.conflict(`Size ${r.kit.size} is out of stock. Choose another size.`);
  const tax = taxBreakdown(product.pricePaise, product.gstRatePercent, product.priceIncludesGst !== false);
  const orderNo = await nextRef('ORD', 'order');
  const gw = await gateway.createOrder({ amount: tax.totalPaise, receipt: orderNo });
  const order = await col('orders').insertOne({
    _id: newId(), orderNo, type: 'registration_kit', registrationId: r._id, seasonId: r.seasonId, userId: r.userId,
    productId: product._id, sku: product.sku, size: r.kit.size, amountPaise: tax.totalPaise, currency: 'INR', tax,
    gatewayOrderId: gw.id, status: 'created', paymentStatus: 'initiated', payments: [], refundedPaise: 0,
    fulfilment: { status: 'awaiting_payment', method: r.kit.fulfilmentMethod, address: r.kit.address || null, history: [] },
    createdAt: now(),
  });
  await syncRegistration(order, { 'status.payment': 'initiated' });
  const response = {
    order: pick(order, ['_id', 'orderNo', 'amountPaise', 'currency', 'tax', 'paymentStatus']),
    checkout: { gateway: 'mock', keyId: config.gateway.keyId, gatewayOrderId: gw.id, amount: tax.totalPaise, currency: 'INR', description: product.name },
    note: 'Payment confirms the package only, not squad selection.',
  };
  await col('idempotency_keys').insertOne({ scope, key, registrationId: r._id, status: 201, response, createdAt: now() });
  await audit(req.user, 'order.create', 'order', order._id, { after: pick(order, ['orderNo', 'amountPaise', 'gatewayOrderId']) });
  res.status(201).json(response);
});

/* ---------------- Payment state machine ---------------- */
async function decrementStock(order) {
  const product = await col('products').findOne({ _id: order.productId });
  const i = product.kitVariants.findIndex((v) => v.size === order.size);
  if (i < 0) return false;
  const r = await col('products').findOneAndUpdate(
    { _id: product._id, [`kitVariants.${i}.size`]: order.size, [`kitVariants.${i}.stock`]: { $gt: 0 } },
    { $inc: { [`kitVariants.${i}.stock`]: -1 } },
  );
  return !!r;
}

async function applyCaptured(order, paymentId, amount, source) {
  if (amount !== undefined && amount !== order.amountPaise) {
    await exception('amount_mismatch', { orderId: order._id, paymentId, expected: order.amountPaise, received: amount, source });
    return { outcome: 'amount_mismatch' };
  }
  if ((order.payments || []).some((p) => p.id === paymentId)) return { outcome: 'already_recorded' };
  const receiptNo = await nextRef('RCPT', 'receipt');
  const paid = await col('orders').findOneAndUpdate(
    { _id: order._id, paymentStatus: { $nin: ['paid', 'refunded', 'partially_refunded'] } },
    { $set: { paymentStatus: 'paid', status: 'paid', paidAt: now(), receiptNo, invoiceNo: receiptNo.replace('RCPT', 'INV') }, $push: { payments: { id: paymentId, status: 'captured', amountPaise: order.amountPaise, at: now(), source } } },
  );
  if (!paid) {
    // A second captured payment for an order that is already paid: record it and queue a refund for finance approval.
    await col('orders').updateOne({ _id: order._id }, { $push: { payments: { id: paymentId, status: 'captured', amountPaise: order.amountPaise, at: now(), source, duplicate: true } } });
    await exception('duplicate_payment', { orderId: order._id, paymentId });
    await col('refunds').insertOne({
      _id: newId(), refundNo: await nextRef('RFD', 'refund'), orderId: order._id, paymentId, duplicatePayment: true, amountPaise: order.amountPaise,
      reason: 'Duplicate payment for an order that was already paid', status: 'pending_approval', requestedBy: 'system', createdAt: now(),
    });
    return { outcome: 'duplicate_payment' };
  }
  const inStock = await decrementStock(paid);
  const kitStatus = inStock ? 'paid_pending_dispatch' : 'backorder';
  if (!inStock) await exception('kit_out_of_stock', { orderId: paid._id, sku: paid.sku, size: paid.size });
  await col('orders').updateOne({ _id: paid._id }, { $set: { 'fulfilment.status': kitStatus }, $push: { 'fulfilment.history': { at: now(), to: kitStatus, by: 'system' } } });
  const reg = await col('registrations').findOne({ _id: paid.registrationId });
  const set = { 'status.payment': 'paid', 'status.kit': kitStatus };
  if (!reg.registrationNo) {
    const season = await col('seasons').findOne({ _id: reg.seasonId });
    set.registrationNo = await nextRef(`ICL-${season.code}`, `regno:${season._id}`);
  }
  await col('registrations').updateOne({ _id: reg._id }, { $set: set });
  await sendMessage({ userId: paid.userId, subject: 'Payment received', body: `We received your payment for order ${paid.orderNo}. Receipt ${receiptNo}. Your registration number is ${set.registrationNo || reg.registrationNo}.` });
  await audit(null, 'payment.captured', 'order', paid._id, { after: { paymentId, receiptNo, source } });
  return { outcome: 'paid', receiptNo };
}

async function applyNonCaptured(order, paymentId, status, source) {
  if (['paid', 'refunded', 'partially_refunded'].includes(order.paymentStatus)) return { outcome: 'ignored_already_paid' };
  await col('orders').updateOne({ _id: order._id }, { $set: { paymentStatus: status }, $push: { payments: { id: paymentId, status, at: now(), source } } });
  await syncRegistration(order, { 'status.payment': status });
  await audit(null, `payment.${status}`, 'order', order._id, { after: { paymentId, source } });
  return { outcome: status };
}

pay.post('/verify', {
  summary: 'Verify the signed checkout callback and confirm the payment server-side', auth: true,
  body: Joi.object({ gatewayOrderId: Joi.string().max(100).required(), gatewayPaymentId: Joi.string().max(100).required(), signature: Joi.string().hex().length(64).required() }),
}, async (req, res) => {
  const { gatewayOrderId, gatewayPaymentId, signature } = req.body;
  const order = await col('orders').findOne({ gatewayOrderId });
  if (!order || (order.userId !== req.user._id && !isAdmin(req.user))) throw E.notFound('Order');
  if (!gateway.verifyCheckoutSignature(gatewayOrderId, gatewayPaymentId, signature)) {
    await exception('bad_checkout_signature', { orderId: order._id, gatewayPaymentId });
    throw E.badRequest('Payment signature is invalid');
  }
  const p = await gateway.fetchPayment(gatewayPaymentId);
  const result = p.status === 'captured' ? await applyCaptured(order, p.id, undefined, 'verify') : await applyNonCaptured(order, p.id, p.status === 'failed' ? 'failed' : 'pending', 'verify');
  const fresh = await col('orders').findOne({ _id: order._id });
  res.json({ ...result, order: pick(fresh, ['_id', 'orderNo', 'paymentStatus', 'receiptNo', 'fulfilment']) });
});

pay.post('/webhook', {
  summary: 'Payment gateway webhook (HMAC-SHA256 signed in the X-Gateway-Signature header)',
  description: 'Idempotent by event id. Handles payment.captured, payment.failed, payment.pending and refund.processed.',
  headers: { 'X-Gateway-Signature': { required: true, schema: { type: 'string' } } },
  body: Joi.object({
    id: Joi.string().max(100).required(), event: Joi.string().valid('payment.captured', 'payment.failed', 'payment.pending', 'refund.processed').required(),
    payload: Joi.object({
      payment: Joi.object({ id: Joi.string().max(100).required(), orderId: Joi.string().max(100).required(), amount: Joi.number().integer().min(0) }),
      refund: Joi.object({ id: Joi.string().max(100).required(), paymentId: Joi.string().max(100), amount: Joi.number().integer().min(0) }),
    }).required(),
  }),
}, async (req, res) => {
  if (!gateway.verifyWebhookSignature(req.rawBody || '', req.get('X-Gateway-Signature'))) throw E.unauthorized('Invalid webhook signature');
  try {
    await col('gateway_events').insertOne({ _id: newId(), eventId: req.body.id, event: req.body.event, payload: req.body.payload, receivedAt: now() });
  } catch (e) {
    if (e.code === 11000) return res.json({ received: true, duplicate: true });
    throw e;
  }
  let result = { outcome: 'ignored' };
  const { payment, refund } = req.body.payload;
  if (payment) {
    const order = await col('orders').findOne({ gatewayOrderId: payment.orderId });
    if (!order) {
      await exception('unknown_order', { eventId: req.body.id, gatewayOrderId: payment.orderId, paymentId: payment.id });
      result = { outcome: 'unknown_order' };
    } else if (req.body.event === 'payment.captured') result = await applyCaptured(order, payment.id, payment.amount, 'webhook');
    else result = await applyNonCaptured(order, payment.id, req.body.event === 'payment.failed' ? 'failed' : 'pending', 'webhook');
  } else if (refund && req.body.event === 'refund.processed') {
    const rf = await col('refunds').findOne({ gatewayRefundId: refund.id });
    if (rf && rf.status !== 'processed') await col('refunds').updateOne({ _id: rf._id }, { $set: { status: 'processed', processedAt: now() } });
    result = { outcome: rf ? 'refund_confirmed' : 'unknown_refund' };
    if (!rf) await exception('unknown_refund', { eventId: req.body.id, refundId: refund.id });
  }
  await col('gateway_events').updateOne({ eventId: req.body.id }, { $set: { result } });
  res.json({ received: true, ...result });
});

/* ---------------- Orders ---------------- */
function canSeeOrder(user, o) { return o.userId === user._id || hasRole(user, 'admin', 'finance'); }

orders.get('/me', { summary: 'My orders', auth: true }, async (req, res) => {
  res.json({ items: await col('orders').find({ userId: req.user._id }, { sort: { createdAt: -1 } }) });
});

orders.get('/:id', { summary: 'Order details, payment and kit status', auth: true, params: S.idParam }, async (req, res) => {
  const o = await col('orders').findOne({ _id: req.params.id });
  if (!o || !canSeeOrder(req.user, o)) throw E.notFound('Order');
  if (o.userId !== req.user._id && o.fulfilment) delete o.fulfilment.collectionCode;
  res.json(o);
});

orders.get('/:id/receipt', { summary: 'Tax receipt for a paid order', auth: true, params: S.idParam }, async (req, res) => {
  const o = await col('orders').findOne({ _id: req.params.id });
  if (!o || !canSeeOrder(req.user, o)) throw E.notFound('Order');
  if (!o.receiptNo) throw E.unprocessable('A receipt is issued once payment is confirmed');
  const reg = await col('registrations').findOne({ _id: o.registrationId });
  const refunds = await col('refunds').find({ orderId: o._id, status: 'processed' });
  res.json({
    receiptNo: o.receiptNo, invoiceNo: o.invoiceNo, issuedAt: o.paidAt, seller: LEGAL_ENTITY,
    buyer: { name: reg.profile.fullName, registrationNo: reg.registrationNo },
    lines: [{ sku: o.sku, description: `Registration package (size ${o.size})`, quantity: 1, taxablePaise: o.tax.taxablePaise, gstRatePercent: o.tax.ratePercent, gstPaise: o.tax.gstPaise, totalPaise: o.tax.totalPaise }],
    totalPaise: o.amountPaise, currency: o.currency, paymentStatus: o.paymentStatus,
    creditNotes: refunds.map((x) => ({ refundNo: x.refundNo, amountPaise: x.amountPaise, processedAt: x.processedAt })),
  });
});

orders.post('/:id/exchange-request', {
  summary: 'Request a kit size exchange after delivery or collection', auth: true, params: S.idParam,
  body: Joi.object({ newSize: Joi.string().max(10).required(), reason: Joi.string().max(500).required() }),
}, async (req, res) => {
  const o = await col('orders').findOne({ _id: req.params.id, userId: req.user._id });
  if (!o) throw E.notFound('Order');
  if (!['delivered', 'collected'].includes(o.fulfilment.status)) throw E.unprocessable('Exchanges can be requested after the kit is delivered or collected');
  const after = await col('orders').findOneAndUpdate({ _id: o._id }, {
    $set: { 'fulfilment.status': 'exchange_requested', 'fulfilment.exchange': { newSize: req.body.newSize, reason: req.body.reason, requestedAt: now() } },
    $push: { 'fulfilment.history': { at: now(), from: o.fulfilment.status, to: 'exchange_requested', by: req.user._id } },
  });
  await syncRegistration(o, { 'status.kit': 'exchange_requested' });
  res.json(after);
});

/* ---------------- Admin: fulfilment ---------------- */
const KIT_FLOW = {
  paid_pending_dispatch: ['packed'],
  backorder: ['paid_pending_dispatch'],
  packed: ['dispatched', 'collection_ready'],
  dispatched: ['delivered', 'delivery_exception'],
  delivery_exception: ['dispatched', 'packed'],
  collection_ready: ['collected'],
  exchange_requested: ['packed', 'delivered', 'collected'],
};

admin.get('/orders', {
  summary: 'Orders with payment and fulfilment filters', roles: ['admin', 'finance'],
  query: Joi.object({ seasonId: S.id, paymentStatus: Joi.string(), fulfilment: Joi.string(), ...S.paging }),
}, async (req, res) => {
  const f = {};
  if (req.query.seasonId) f.seasonId = req.query.seasonId;
  if (req.query.paymentStatus) f.paymentStatus = req.query.paymentStatus;
  if (req.query.fulfilment) f['fulfilment.status'] = req.query.fulfilment;
  res.json(await paginate(col('orders'), f, req.query));
});

admin.patch('/orders/:id/fulfilment', {
  summary: 'Move a kit order through packing, dispatch, delivery or collection', roles: ['admin'], params: S.idParam,
  body: Joi.object({
    status: Joi.string().valid('paid_pending_dispatch', 'packed', 'dispatched', 'delivered', 'delivery_exception', 'collection_ready', 'collected').required(),
    courier: Joi.string().max(100), trackingNumber: Joi.string().max(100), collectionPoint: Joi.string().max(200),
    collectionCode: Joi.string().pattern(/^\d{6}$/), proofOfDelivery: Joi.string().max(500), note: Joi.string().max(500),
  }),
}, async (req, res) => {
  const o = await col('orders').findOne({ _id: req.params.id });
  if (!o) throw E.notFound('Order');
  const from = o.fulfilment.status; const to = req.body.status;
  if (!(KIT_FLOW[from] || []).includes(to)) throw E.conflict(`Kit cannot move from ${from} to ${to}`);
  const set = { 'fulfilment.status': to };
  if (to === 'dispatched') {
    if (o.fulfilment.method !== 'delivery') throw E.unprocessable('This order is for collection, not delivery');
    if (!req.body.courier || !req.body.trackingNumber) throw E.badRequest('Courier and tracking number are required to dispatch');
    Object.assign(set, { 'fulfilment.courier': req.body.courier, 'fulfilment.trackingNumber': req.body.trackingNumber, 'fulfilment.dispatchedAt': now() });
  }
  if (to === 'collection_ready') {
    if (o.fulfilment.method !== 'collection') throw E.unprocessable('This order is for delivery, not collection');
    if (!req.body.collectionPoint) throw E.badRequest('collectionPoint is required');
    Object.assign(set, { 'fulfilment.collectionPoint': req.body.collectionPoint, 'fulfilment.collectionCode': String(crypto.randomInt(100000, 1000000)) });
  }
  if (to === 'collected') {
    if (!req.body.collectionCode || !gateway.safeEqual(req.body.collectionCode, o.fulfilment.collectionCode || '')) throw E.badRequest('Collection code does not match');
    set['fulfilment.collectedAt'] = now();
  }
  if (to === 'delivered') Object.assign(set, { 'fulfilment.deliveredAt': now(), 'fulfilment.proofOfDelivery': req.body.proofOfDelivery || null });
  if (to === 'packed' && from === 'exchange_requested') set.size = o.fulfilment.exchange.newSize;
  const after = await col('orders').findOneAndUpdate({ _id: o._id }, { $set: set, $push: { 'fulfilment.history': { at: now(), from, to, by: req.user._id, note: req.body.note || null } } });
  await syncRegistration(o, { 'status.kit': to });
  if (['dispatched', 'collection_ready'].includes(to)) {
    await sendMessage({ userId: o.userId, subject: 'Kit update', body: to === 'dispatched' ? `Your kit is on the way with ${req.body.courier}, tracking ${req.body.trackingNumber}.` : `Your kit is ready to collect at ${req.body.collectionPoint}. Show your collection code from the order page.` });
  }
  await audit(req.user, 'order.fulfilment', 'order', o._id, { before: { status: from }, after: { status: to } });
  delete after.fulfilment.collectionCode;
  res.json(after);
});

/* ---------------- Admin: refunds (maker-checker) ---------------- */
async function processRefund(rf, actor) {
  const order = await col('orders').findOne({ _id: rf.orderId });
  const paymentId = rf.paymentId || (order.payments.find((p) => p.status === 'captured' && !p.duplicate) || {}).id;
  const g = await gateway.refund({ paymentId, amount: rf.amountPaise });
  const after = await col('refunds').findOneAndUpdate({ _id: rf._id, status: { $in: ['requested', 'approved', 'pending_approval'] } }, { $set: { status: 'processed', gatewayRefundId: g.id, processedAt: now(), processedBy: actor ? actor._id : 'system' } });
  if (!after) throw E.conflict('Refund was already processed');
  if (!rf.duplicatePayment) {
    const updated = await col('orders').findOneAndUpdate({ _id: order._id }, { $inc: { refundedPaise: rf.amountPaise } });
    const status = updated.refundedPaise >= updated.amountPaise ? 'refunded' : 'partially_refunded';
    await col('orders').updateOne({ _id: order._id }, { $set: { paymentStatus: status } });
    await syncRegistration(order, { 'status.payment': status });
  }
  await sendMessage({ userId: order.userId, subject: 'Refund processed', body: `A refund of ₹${(rf.amountPaise / 100).toFixed(2)} for order ${order.orderNo} has been processed.` });
  await audit(actor, 'refund.processed', 'refund', rf._id, { after });
  return after;
}

admin.post('/orders/:id/refunds', {
  summary: 'Request a full or partial refund',
  description: `Refunds below the approval threshold are processed at once. Larger ones wait for a different admin or finance user to approve (maker-checker).`,
  roles: ['admin', 'finance'], params: S.idParam,
  body: Joi.object({ amountPaise: Joi.number().integer().min(1).required(), reason: Joi.string().max(500).required() }),
}, async (req, res) => {
  const o = await col('orders').findOne({ _id: req.params.id });
  if (!o) throw E.notFound('Order');
  if (!['paid', 'partially_refunded'].includes(o.paymentStatus)) throw E.unprocessable('Only paid orders can be refunded');
  const pending = await col('refunds').find({ orderId: o._id, duplicatePayment: { $ne: true }, status: { $in: ['pending_approval', 'approved'] } });
  const reserved = pending.reduce((s, x) => s + x.amountPaise, 0);
  if (req.body.amountPaise > o.amountPaise - o.refundedPaise - reserved) throw E.unprocessable('Refund exceeds the refundable amount');
  const needsApproval = req.body.amountPaise >= config.refundApprovalThresholdPaise;
  const rf = await col('refunds').insertOne({
    _id: newId(), refundNo: await nextRef('RFD', 'refund'), orderId: o._id, amountPaise: req.body.amountPaise, reason: req.body.reason,
    status: needsApproval ? 'pending_approval' : 'requested', requestedBy: req.user._id, createdAt: now(),
  });
  await audit(req.user, 'refund.request', 'refund', rf._id, { after: rf, reason: req.body.reason });
  if (!needsApproval) return res.status(201).json(await processRefund(rf, req.user));
  res.status(201).json(rf);
});

admin.get('/refunds', {
  summary: 'Refund requests', roles: ['admin', 'finance'], query: Joi.object({ status: Joi.string().valid('pending_approval', 'requested', 'processed', 'rejected'), ...S.paging }),
}, async (req, res) => {
  res.json(await paginate(col('refunds'), req.query.status ? { status: req.query.status } : {}, req.query));
});

admin.post('/refunds/:id/decision', {
  summary: 'Approve or reject a refund awaiting approval (must be a different user from the requester)', roles: ['admin', 'finance'], params: S.idParam,
  body: Joi.object({ decision: Joi.string().valid('approve', 'reject').required(), reason: Joi.string().max(500) }),
}, async (req, res) => {
  const rf = await col('refunds').findOne({ _id: req.params.id });
  if (!rf) throw E.notFound('Refund');
  if (rf.status !== 'pending_approval') throw E.conflict(`Refund is ${rf.status}`);
  if (rf.requestedBy === req.user._id) throw E.forbidden('A different user must approve this refund');
  if (req.body.decision === 'reject') {
    const after = await col('refunds').findOneAndUpdate({ _id: rf._id }, { $set: { status: 'rejected', decidedBy: req.user._id, decidedAt: now(), decisionReason: req.body.reason || null } });
    await audit(req.user, 'refund.reject', 'refund', rf._id, { before: rf, after, reason: req.body.reason });
    return res.json(after);
  }
  await col('refunds').updateOne({ _id: rf._id }, { $set: { approvedBy: req.user._id, approvedAt: now() } });
  res.json(await processRefund(rf, req.user));
});

/* ---------------- Admin: finance ---------------- */
admin.get('/finance/summary', {
  summary: 'Collections, GST, refunds and net receipts', roles: ['admin', 'finance'], query: Joi.object({ seasonId: S.id }),
}, async (req, res) => {
  const f = req.query.seasonId ? { seasonId: req.query.seasonId } : {};
  const all = await col('orders').find(f);
  const paidOrders = all.filter((o) => ['paid', 'refunded', 'partially_refunded'].includes(o.paymentStatus));
  const duplicateCaptures = all.flatMap((o) => (o.payments || []).filter((p) => p.duplicate && p.status === 'captured'));
  const refunds = await col('refunds').find({ orderId: { $in: all.map((o) => o._id) } });
  const processed = refunds.filter((x) => x.status === 'processed');
  const gross = paidOrders.reduce((s, o) => s + o.amountPaise, 0) + duplicateCaptures.reduce((s, p) => s + (p.amountPaise || 0), 0);
  const refunded = processed.reduce((s, x) => s + x.amountPaise, 0);
  const byStatus = {};
  for (const o of all) byStatus[o.paymentStatus] = (byStatus[o.paymentStatus] || 0) + 1;
  res.json({
    currency: 'INR', grossCollectedPaise: gross, gstCollectedPaise: paidOrders.reduce((s, o) => s + o.tax.gstPaise, 0),
    refundedPaise: refunded, netReceiptsPaise: gross - refunded, ordersByPaymentStatus: byStatus,
    refundsPendingApproval: refunds.filter((x) => x.status === 'pending_approval').length,
    openExceptions: await col('reconciliation_exceptions').countDocuments({ status: 'open' }),
    note: 'Gateway fees and settlements are added when the live gateway settlement report is connected.',
  });
});

admin.get('/finance/reconciliation', {
  summary: 'Reconciliation exceptions and orders stuck without a gateway outcome', roles: ['admin', 'finance'],
  query: Joi.object({ status: Joi.string().valid('open', 'resolved').default('open'), staleMinutes: Joi.number().integer().min(1).default(30) }),
}, async (req, res) => {
  const exceptions = await col('reconciliation_exceptions').find({ status: req.query.status }, { sort: { createdAt: -1 } });
  const cutoff = new Date(Date.now() - req.query.staleMinutes * 60000);
  const stale = await col('orders').find({ paymentStatus: { $in: ['initiated', 'pending'] }, createdAt: { $lt: cutoff } });
  res.json({ exceptions, staleOrders: stale.map((o) => pick(o, ['_id', 'orderNo', 'paymentStatus', 'amountPaise', 'createdAt'])) });
});

admin.post('/finance/reconciliation/:id/resolve', {
  summary: 'Mark a reconciliation exception as resolved', roles: ['admin', 'finance'], params: S.idParam,
  body: Joi.object({ note: Joi.string().max(1000).required() }),
}, async (req, res) => {
  const after = await col('reconciliation_exceptions').findOneAndUpdate({ _id: req.params.id, status: 'open' }, { $set: { status: 'resolved', resolvedBy: req.user._id, resolvedAt: now(), note: req.body.note } });
  if (!after) throw E.notFound('Open exception');
  await audit(req.user, 'reconciliation.resolve', 'reconciliation_exception', after._id, { after, reason: req.body.note });
  res.json(after);
});

module.exports = { routers: [checkout.router, pay.router, orders.router, admin.router], taxBreakdown };
