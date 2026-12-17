'use strict';
const crypto = require('crypto');
const config = require('../config');

/**
 * Payment gateway adapter. This mock follows the common hosted-checkout pattern
 * (gateway order → client checkout → signed callback + signed webhooks). Swap in an
 * authorised payment aggregator's SDK behind the same functions for production.
 * Card data never touches this backend.
 */
const hmac = (secret, data) => crypto.createHmac('sha256', secret).update(data).digest('hex');

function safeEqual(a, b) {
  const x = Buffer.from(String(a)); const y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

async function createOrder({ amount, currency = 'INR', receipt }) {
  return { id: `gw_order_${crypto.randomBytes(8).toString('hex')}`, amount, currency, receipt, status: 'created' };
}

/** Mock lookup: ids starting pay_fail_ fail, pay_pending_ stay pending, others are captured. */
async function fetchPayment(paymentId) {
  if (paymentId.startsWith('pay_fail_')) return { id: paymentId, status: 'failed' };
  if (paymentId.startsWith('pay_pending_')) return { id: paymentId, status: 'pending' };
  return { id: paymentId, status: 'captured', method: 'upi' };
}

async function refund({ paymentId, amount }) {
  return { id: `rfnd_${crypto.randomBytes(8).toString('hex')}`, paymentId, amount, status: 'processed' };
}

const checkoutSignature = (orderId, paymentId) => hmac(config.gateway.keySecret, `${orderId}|${paymentId}`);
const verifyCheckoutSignature = (orderId, paymentId, sig) => safeEqual(checkoutSignature(orderId, paymentId), sig);
const webhookSignature = (raw) => hmac(config.gateway.webhookSecret, raw);
const verifyWebhookSignature = (raw, sig) => !!sig && safeEqual(webhookSignature(raw), sig);

module.exports = { createOrder, fetchPayment, refund, checkoutSignature, verifyCheckoutSignature, webhookSignature, verifyWebhookSignature, safeEqual };
