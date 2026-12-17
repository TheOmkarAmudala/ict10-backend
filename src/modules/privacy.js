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
const { publicUser } = require('../lib/auth');
const { sendMessage } = require('../lib/notify');

const email = createRouter('/auth/email', 'Auth');
const me = createRouter('/me', 'Privacy & My Data');
const admin = createRouter('/admin/deletion-requests', 'Privacy & My Data');

const WITHDRAWABLE = ['marketing', 'whatsapp', 'publicProfile', 'mediaRelease'];
const EMAIL_CODE_TTL_MS = 30 * 60 * 1000;
const hashCode = (userId, code) => crypto.createHash('sha256').update(`${userId}:email:${code}`).digest('hex');

/* ---------- Email verification ---------- */
email.post('/verify/request', { summary: 'Send a code to verify the email address on my account', auth: true }, async (req, res) => {
  if (!req.user.email) throw E.unprocessable('Add an email address to your profile first');
  if (req.user.emailVerified === true) throw E.conflict('This email address is already verified');
  const since = new Date(Date.now() - 3600 * 1000);
  if (await col('email_codes').countDocuments({ userId: req.user._id, createdAt: { $gte: since } }) >= config.otp.maxRequestsPerHour) throw E.tooMany('Too many codes requested. Try again later.');
  const code = String(crypto.randomInt(100000, 1000000));
  await col('email_codes').insertOne({ _id: newId(), userId: req.user._id, email: req.user.email, codeHash: hashCode(req.user._id, code), attempts: 0, used: false, createdAt: now(), expiresAt: new Date(Date.now() + EMAIL_CODE_TTL_MS) });
  await sendMessage({ userId: req.user._id, channel: 'email', subject: 'Verify your email', body: `Your ICL T10 email verification code is ${code}. It expires in 30 minutes.`, category: 'transactional' });
  res.json({ sent: true, email: req.user.email, ...(config.otp.exposeInResponse ? { devCode: code } : {}) });
});

email.post('/verify', { summary: 'Confirm my email address with the code', auth: true, body: Joi.object({ code: Joi.string().pattern(/^\d{6}$/).required() }) }, async (req, res) => {
  const rec = await col('email_codes').findOne({ userId: req.user._id, used: false }, { sort: { createdAt: -1 } });
  if (!rec || new Date(rec.expiresAt) < new Date() || rec.email !== req.user.email) throw E.unauthorized('Code expired or not requested');
  if (rec.attempts >= config.otp.maxAttempts) throw E.tooMany('Too many wrong attempts. Request a new code.');
  if (rec.codeHash !== hashCode(req.user._id, req.body.code)) {
    await col('email_codes').updateOne({ _id: rec._id }, { $inc: { attempts: 1 } });
    throw E.unauthorized('Incorrect code');
  }
  await col('email_codes').updateOne({ _id: rec._id }, { $set: { used: true, usedAt: now() } });
  const user = await col('users').findOneAndUpdate({ _id: req.user._id }, { $set: { emailVerified: true, emailVerifiedAt: now() } });
  await audit(req.user, 'user.email.verify', 'user', req.user._id, { after: { email: user.email } });
  res.json({ verified: true, email: user.email, emailVerifiedAt: user.emailVerifiedAt });
});

/* ---------- Consents (DPDP) ---------- */
me.get('/consents', { summary: 'My consents: current state and full history', auth: true }, async (req, res) => {
  const history = await col('consent_records').find({ userId: req.user._id }, { sort: { at: -1 } });
  const regs = await col('registrations').find({ userId: req.user._id });
  const prefs = req.user.preferences || {};
  res.json({
    current: {
      marketing: !!prefs.marketing, whatsapp: !!prefs.whatsapp,
      registrations: regs.map((r) => ({ registrationId: r._id, seasonId: r.seasonId, ...pick(r.consents || {}, ['terms', 'privacy', 'refundPolicy', 'publicProfile', 'mediaRelease', 'marketing']) })),
    },
    history,
  });
});

me.post('/consents/withdraw', {
  summary: 'Withdraw a consent (marketing, WhatsApp, public profile or media release)',
  description: 'Takes effect at once. Withdrawing the public profile hides the player page; withdrawing the media release stops new use of the player\'s photos and video.',
  auth: true,
  body: Joi.object({ type: Joi.string().valid(...WITHDRAWABLE).required(), registrationId: S.id, reason: Joi.string().max(500) }),
}, async (req, res) => {
  const { type, registrationId } = req.body;
  const changed = [];
  if (type === 'marketing' || type === 'whatsapp') {
    await col('users').updateOne({ _id: req.user._id }, { $set: { [`preferences.${type}`]: false } });
    changed.push('account');
  } else {
    const f = { userId: req.user._id };
    if (registrationId) f._id = registrationId;
    const regs = await col('registrations').find(f);
    if (!regs.length) throw E.notFound('Registration');
    for (const r of regs) {
      const set = { [`consents.${type}`]: false, updatedAt: now() };
      if (type === 'publicProfile') set.publicProfile = false;
      await col('registrations').updateOne({ _id: r._id }, { $set: set });
      changed.push(r._id);
    }
  }
  const rec = await col('consent_records').insertOne({ _id: newId(), userId: req.user._id, registrationId: registrationId || null, type, granted: false, grantedBy: 'self', withdrawn: true, reason: req.body.reason || null, ip: req.ip, at: now() });
  await audit(req.user, 'consent.withdraw', 'user', req.user._id, { after: { type, changed }, reason: req.body.reason });
  res.json({ withdrawn: type, applied: changed, record: rec });
});

/* ---------- Access request: data export ---------- */
me.get('/data-export', { summary: 'Download a copy of my personal data (JSON)', auth: true }, async (req, res) => {
  const uid = req.user._id;
  const [registrations, orders, consents, messages, cases, tickets, logins, progress] = await Promise.all([
    col('registrations').find({ userId: uid }), col('orders').find({ userId: uid }), col('consent_records').find({ userId: uid }),
    col('messages').find({ userId: uid }, { sort: { createdAt: -1 }, limit: 500 }), col('cases').find({ submittedBy: uid }),
    col('support_tickets').find({ userId: uid }), col('login_events').find({ userId: uid }, { sort: { at: -1 }, limit: 200 }),
    col('learning_progress').find({ userId: uid }),
  ]);
  await audit(req.user, 'user.data_export', 'user', uid, {});
  res.set('Content-Disposition', `attachment; filename="icl-t10-my-data-${uid}.json"`);
  res.json({
    generatedAt: now(), account: publicUser(req.user), registrations,
    orders: orders.map((o) => pick(o, ['_id', 'orderNo', 'amountPaise', 'paymentStatus', 'receiptNo', 'invoiceNo', 'fulfilment', 'createdAt', 'paidAt'])),
    consents, messages: messages.map((m) => pick(m, ['_id', 'channel', 'subject', 'body', 'category', 'createdAt'])),
    cases: cases.map((c) => pick(c, ['_id', 'ref', 'type', 'subject', 'status', 'createdAt'])), supportTickets: tickets, loginHistory: logins, learningProgress: progress,
  });
});

/* ---------- Erasure request ---------- */
me.post('/deletion-requests', {
  summary: 'Ask for my account and personal data to be deleted',
  description: 'An admin reviews the request. Tax records (paid orders, invoices) are kept for the legal retention period with the name removed.',
  auth: true, body: Joi.object({ reason: Joi.string().max(1000) }),
}, async (req, res) => {
  if (await col('deletion_requests').findOne({ userId: req.user._id, status: 'pending' })) throw E.conflict('You already have a deletion request under review');
  const doc = await col('deletion_requests').insertOne({ _id: newId(), ref: await nextRef('DEL'), userId: req.user._id, reason: req.body.reason || null, status: 'pending', createdAt: now() });
  await audit(req.user, 'user.deletion.request', 'deletion_request', doc._id, { after: doc });
  res.status(201).json(doc);
});

me.get('/deletion-requests', { summary: 'My deletion requests and their status', auth: true }, async (req, res) => {
  res.json({ items: await col('deletion_requests').find({ userId: req.user._id }, { sort: { createdAt: -1 } }) });
});

admin.get('', { summary: 'Deletion requests to review', roles: ['admin'], query: Joi.object({ status: Joi.string().valid('pending', 'completed', 'rejected'), ...S.paging }) }, async (req, res) => {
  res.json(await paginate(col('deletion_requests'), req.query.status ? { status: req.query.status } : {}, req.query));
});

async function anonymise(userId) {
  await col('users').updateOne({ _id: userId }, {
    $set: { name: 'Deleted user', status: 'deleted', deletedAt: now(), preferences: { marketing: false, whatsapp: false } },
    $unset: { mobile: '', email: '', passwordHash: '', emailVerified: '', emailVerifiedAt: '' },
    $inc: { tokenVersion: 1 },
  });
  const regs = await col('registrations').find({ userId });
  for (const r of regs) {
    await col('registrations').updateOne({ _id: r._id }, {
      $set: { 'profile.fullName': 'Deleted user', publicProfile: false, 'consents.publicProfile': false, 'consents.mediaRelease': false, 'consents.marketing': false, anonymisedAt: now() },
      $unset: { 'profile.email': '', 'profile.dateOfBirth': '', emergencyContact: '', guardian: '', 'location.pincode': '', 'kit.address': '' },
    });
  }
  await col('orders').updateMany({ userId }, { $set: { customerName: 'Deleted user', 'fulfilment.address': null } });
  await col('device_tokens').deleteMany({ userId });
  return { registrations: regs.length };
}

admin.post('/:id/decision', {
  summary: 'Complete or reject a deletion request', roles: ['admin'], params: S.idParam,
  body: Joi.object({ decision: Joi.string().valid('complete', 'reject').required(), reason: Joi.string().max(1000).when('decision', { is: 'reject', then: Joi.required() }) }),
}, async (req, res) => {
  const dr = await col('deletion_requests').findOne({ _id: req.params.id });
  if (!dr) throw E.notFound('Deletion request');
  if (dr.status !== 'pending') throw E.conflict(`Request is ${dr.status}`);
  if (dr.userId === req.user._id) throw E.forbidden('You cannot decide your own deletion request');
  let summary = null;
  if (req.body.decision === 'complete') {
    const open = await col('orders').countDocuments({ userId: dr.userId, paymentStatus: { $in: ['initiated', 'pending'] } });
    const orderIds = (await col('orders').find({ userId: dr.userId })).map((o) => o._id);
    const openRefunds = await col('refunds').countDocuments({ orderId: { $in: orderIds }, status: { $in: ['requested', 'pending_approval'] } });
    if (open || openRefunds) throw E.unprocessable('Settle open payments and refunds before deleting this account');
    summary = await anonymise(dr.userId);
  }
  const after = await col('deletion_requests').findOneAndUpdate({ _id: dr._id }, { $set: { status: req.body.decision === 'complete' ? 'completed' : 'rejected', decidedBy: req.user._id, decidedAt: now(), decisionReason: req.body.reason || null, summary, retained: req.body.decision === 'complete' ? ['paid orders and invoices (tax law)', 'audit log'] : [] } });
  await audit(req.user, `user.deletion.${req.body.decision}`, 'deletion_request', dr._id, { before: dr, after, reason: req.body.reason });
  res.json(after);
});

module.exports = { routers: [email.router, me.router, admin.router], anonymise };
