'use strict';
const Joi = require('joi');
const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const config = require('../config');
const { col } = require('../db');
const { createRouter } = require('../lib/registry');
const { signToken, publicUser, ROLES, STAFF_ROLES } = require('../lib/auth');
const { now, newId, paginate } = require('../lib/util');
const S = require('../lib/schemas');
const E = require('../lib/errors');
const { audit } = require('../lib/audit');

const r = createRouter('/auth', 'Auth');
const MFA_ROLES = ['admin', 'super_admin', 'finance'];
const hashOtp = (mobile, code) => crypto.createHash('sha256').update(`${mobile}:${code}`).digest('hex');
const bcryptRounds = config.isTest ? 4 : 11;

async function issueOtp(mobile, purpose) {
  const since = new Date(Date.now() - 3600 * 1000);
  const recent = await col('otp_codes').countDocuments({ mobile, createdAt: { $gte: since } });
  if (recent >= config.otp.maxRequestsPerHour) throw E.tooMany('Too many OTP requests for this number. Try again later.');
  const code = String(crypto.randomInt(100000, 1000000));
  await col('otp_codes').insertOne({
    mobile, purpose, codeHash: hashOtp(mobile, code), attempts: 0, used: false,
    createdAt: now(), expiresAt: new Date(Date.now() + config.otp.ttlSeconds * 1000),
  });
  // SMS provider call goes here. OTP messages never carry marketing content.
  return code;
}

async function consumeOtp(mobile, code, purpose) {
  const rec = await col('otp_codes').findOne({ mobile, purpose, used: false }, { sort: { createdAt: -1 } });
  if (!rec || new Date(rec.expiresAt) < new Date()) throw E.unauthorized('OTP expired or not requested');
  if (rec.attempts >= config.otp.maxAttempts) throw E.tooMany('Too many wrong attempts. Request a new OTP.');
  if (rec.codeHash !== hashOtp(mobile, code)) {
    await col('otp_codes').updateOne({ _id: rec._id }, { $inc: { attempts: 1 } });
    throw E.unauthorized('Incorrect OTP');
  }
  await col('otp_codes').updateOne({ _id: rec._id }, { $set: { used: true, usedAt: now() } });
}

async function logLogin(user, req, method, success, reason) {
  await col('login_events').insertOne({
    userId: user ? user._id : null, identifier: req.body.mobile || req.body.email || null, method, success, reason: reason || null,
    ip: req.ip, userAgent: req.headers['user-agent'] || null, at: now(),
  });
}

r.post('/otp/request', {
  summary: 'Request a one-time password by SMS',
  description: 'Rate limited per mobile number. Outside production the OTP is returned as `devOtp` so the flow can be tested without an SMS provider.',
  body: Joi.object({ mobile: S.mobile.required(), purpose: Joi.string().valid('login').default('login') }),
}, async (req, res) => {
  const code = await issueOtp(req.body.mobile, 'login');
  res.json({ sent: true, expiresInSeconds: config.otp.ttlSeconds, ...(config.otp.exposeInResponse ? { devOtp: code } : {}) });
});

r.post('/otp/verify', {
  summary: 'Verify OTP and sign in (creates a player, fan or brand account on first sign-in)',
  body: Joi.object({
    mobile: S.mobile.required(), otp: Joi.string().pattern(/^\d{6}$/).required(),
    accountType: Joi.string().valid('player', 'fan', 'brand').default('fan'),
    name: Joi.string().max(120), email: Joi.string().email().lowercase(),
    preferredLanguage: Joi.string().valid('en', 'te').default('en'),
  }),
}, async (req, res) => {
  const { mobile, otp, accountType, name, email, preferredLanguage } = req.body;
  await consumeOtp(mobile, otp, 'login');
  let user = await col('users').findOne({ mobile });
  let isNewUser = false;
  if (!user) {
    isNewUser = true;
    user = await col('users').insertOne({
      _id: newId(), mobile, mobileVerified: true, email: email || null, emailVerified: false, name: name || null,
      roles: [accountType], status: 'active', franchiseIds: [], brandIds: [], preferredLanguage,
      preferences: { marketing: false, whatsapp: false, favouriteFranchiseIds: [] }, createdAt: now(),
    });
    if (user.email === null) await col('users').updateOne({ _id: user._id }, { $unset: { email: '' } });
  } else if (user.status === 'suspended') {
    await logLogin(user, req, 'otp', false, 'suspended');
    throw E.forbidden('Account suspended');
  }
  if (user.roles.some((x) => MFA_ROLES.includes(x))) {
    await logLogin(user, req, 'otp', false, 'staff_must_use_password_and_mfa');
    throw E.forbidden('Staff accounts sign in with email, password and OTP');
  }
  await logLogin(user, req, 'otp', true);
  res.json({ token: signToken(user), user: publicUser(user), isNewUser });
});

r.post('/login', {
  summary: 'Staff sign-in with email and password (admins, finance and other staff)',
  description: 'Admin, super admin and finance accounts get `mfaRequired: true` and an OTP on their mobile; finish with POST /auth/mfa/verify.',
  body: Joi.object({ email: Joi.string().email().lowercase().required(), password: Joi.string().max(200).required() }),
}, async (req, res) => {
  const { email, password } = req.body;
  const user = await col('users').findOne({ email });
  const since = new Date(Date.now() - 15 * 60 * 1000);
  if (user) {
    const fails = await col('login_events').countDocuments({ userId: user._id, method: 'password', success: false, at: { $gte: since } });
    if (fails >= 5) throw E.tooMany('Too many failed sign-ins. Try again in 15 minutes.');
  }
  if (!user || !user.passwordHash || !(await bcrypt.compare(password, user.passwordHash))) {
    await logLogin(user, req, 'password', false, 'bad_credentials');
    throw E.unauthorized('Email or password is incorrect');
  }
  if (user.status === 'suspended') {
    await logLogin(user, req, 'password', false, 'suspended');
    throw E.forbidden('Account suspended');
  }
  if (user.roles.some((x) => MFA_ROLES.includes(x))) {
    if (!user.mobile) throw E.forbidden('This staff account has no mobile number for MFA. Ask a super admin to add one.');
    const code = await issueOtp(user.mobile, 'mfa');
    const mfaToken = crypto.randomBytes(24).toString('hex');
    await col('mfa_challenges').insertOne({ _id: mfaToken, userId: user._id, createdAt: now(), expiresAt: new Date(Date.now() + 300000) });
    return res.json({ mfaRequired: true, mfaToken, ...(config.otp.exposeInResponse ? { devOtp: code } : {}) });
  }
  await logLogin(user, req, 'password', true);
  res.json({ token: signToken(user), user: publicUser(user) });
});

r.post('/mfa/verify', {
  summary: 'Complete staff sign-in with the MFA OTP',
  body: Joi.object({ mfaToken: Joi.string().hex().length(48).required(), otp: Joi.string().pattern(/^\d{6}$/).required() }),
}, async (req, res) => {
  const ch = await col('mfa_challenges').findOne({ _id: req.body.mfaToken });
  if (!ch || new Date(ch.expiresAt) < new Date()) throw E.unauthorized('MFA challenge expired');
  const user = await col('users').findOne({ _id: ch.userId });
  await consumeOtp(user.mobile, req.body.otp, 'mfa');
  await col('mfa_challenges').deleteOne({ _id: ch._id });
  await logLogin(user, req, 'password+mfa', true);
  res.json({ token: signToken(user), user: publicUser(user) });
});

r.get('/me', { summary: 'Current user profile', auth: true }, async (req, res) => {
  res.json(publicUser(req.user));
});

r.patch('/me', {
  summary: 'Update own basic profile',
  auth: true,
  body: Joi.object({ name: Joi.string().max(120), email: Joi.string().email().lowercase(), preferredLanguage: Joi.string().valid('en', 'te') }).min(1),
}, async (req, res) => {
  const set = { ...req.body, updatedAt: now() };
  if (req.body.email && req.body.email !== req.user.email) set.emailVerified = false;
  const u = await col('users').findOneAndUpdate({ _id: req.user._id }, { $set: set });
  res.json(publicUser(u));
});

r.post('/logout', { summary: 'Sign out everywhere (revokes existing tokens)', auth: true }, async (req, res) => {
  await col('users').updateOne({ _id: req.user._id }, { $inc: { tokenVersion: 1 } });
  res.json({ ok: true });
});

/* ---------------- Admin user management ---------------- */
const admin = createRouter('/admin/users', 'Admin: Users');
const PRIVILEGED = ['admin', 'super_admin', 'finance'];

function assertCanGrant(actor, roles) {
  if (roles.some((x) => PRIVILEGED.includes(x)) && !actor.roles.includes('super_admin')) {
    throw E.forbidden('Only a super admin can grant admin, super admin or finance roles');
  }
}

admin.get('', {
  summary: 'List users', roles: ['admin'],
  query: Joi.object({ role: Joi.string().valid(...ROLES), status: Joi.string().valid('active', 'suspended'), q: Joi.string().max(100), ...S.paging }),
}, async (req, res) => {
  const f = {};
  if (req.query.role) f.roles = req.query.role;
  if (req.query.status) f.status = req.query.status;
  if (req.query.q) {
    const rx = new RegExp(req.query.q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
    f.$or = [{ name: rx }, { email: rx }, { mobile: rx }];
  }
  const p = await paginate(col('users'), f, req.query);
  p.items = p.items.map(publicUser);
  res.json(p);
});

const userBody = {
  name: Joi.string().max(120), email: Joi.string().email().lowercase(), mobile: S.mobile,
  password: Joi.string().min(10).max(200), roles: Joi.array().items(Joi.string().valid(...ROLES)).min(1),
  franchiseIds: Joi.array().items(S.id), brandIds: Joi.array().items(S.id), delegatedSquadRequests: Joi.boolean(),
};

admin.post('', {
  summary: 'Create a staff, official, franchise or brand user', roles: ['admin'],
  body: Joi.object({ ...userBody, name: userBody.name.required(), roles: userBody.roles.required() }).or('email', 'mobile'),
}, async (req, res) => {
  assertCanGrant(req.user, req.body.roles);
  if (req.body.roles.some((x) => MFA_ROLES.includes(x)) && !req.body.mobile) throw E.badRequest('Admin and finance users need a mobile number for MFA');
  const { password, ...rest } = req.body;
  const doc = {
    _id: newId(), franchiseIds: [], brandIds: [], ...rest, status: 'active', createdAt: now(), createdBy: req.user._id,
    preferences: { marketing: false, whatsapp: false, favouriteFranchiseIds: [] },
  };
  if (password) doc.passwordHash = await bcrypt.hash(password, bcryptRounds);
  const u = await col('users').insertOne(doc);
  await audit(req.user, 'user.create', 'user', u._id, { after: publicUser(u) });
  res.status(201).json(publicUser(u));
});

admin.patch('/:id', {
  summary: 'Change roles, status, scopes or password of a user', roles: ['admin'],
  params: S.idParam,
  body: Joi.object({ ...userBody, status: Joi.string().valid('active', 'suspended'), reason: Joi.string().max(500) }).min(1),
}, async (req, res) => {
  const before = await col('users').findOne({ _id: req.params.id });
  if (!before) throw E.notFound('User');
  if (req.body.status === 'suspended' && req.params.id === req.user._id) throw E.badRequest('You cannot suspend yourself');
  if (before.roles.some((x) => PRIVILEGED.includes(x))) assertCanGrant(req.user, before.roles);
  if (req.body.roles) assertCanGrant(req.user, req.body.roles);
  const { password, reason, ...set } = req.body;
  if (password) set.passwordHash = await bcrypt.hash(password, bcryptRounds);
  if (set.status === 'suspended' || set.roles || password) set.tokenVersion = (before.tokenVersion || 0) + 1;
  set.updatedAt = now();
  const after = await col('users').findOneAndUpdate({ _id: req.params.id }, { $set: set });
  await audit(req.user, 'user.update', 'user', after._id, { before: publicUser(before), after: publicUser(after), reason });
  res.json(publicUser(after));
});

admin.get('/:id/login-history', {
  summary: 'Sign-in history for a user', roles: ['admin'], params: S.idParam, query: Joi.object(S.paging),
}, async (req, res) => {
  res.json(await paginate(col('login_events'), { userId: req.params.id }, req.query, { at: -1 }));
});

module.exports = { routers: [r.router, admin.router], issueOtp, consumeOtp };
