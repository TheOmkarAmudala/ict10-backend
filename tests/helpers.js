'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const request = require('supertest');
const db = require('../src/db');
const { createApp, API_BASE } = require('../src/app');
const { registry, hits, routeKey } = require('../src/lib/registry');
const gateway = require('../src/services/gateway');

let app;
let mobileSeq = 0;
const runTag = crypto.randomBytes(2).toString('hex');

/** Unique Indian mobile numbers per test run. */
function nextMobile() {
  mobileSeq += 1;
  const base = (crypto.createHash('md5').update(`${process.pid}:${runTag}:${mobileSeq}`).digest().readUInt32BE(0) % 900000000) + 100000000;
  return `+919${String(base).padStart(9, '0')}`;
}

async function start() {
  await db.connect();
  await db.getDb().dropDatabase();
  app = createApp();
  return app;
}

async function stop(name) {
  const dir = process.env.ICT10_HITS_DIR;
  if (dir) {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, `${name}-${process.pid}-${Date.now()}.json`), JSON.stringify({
      routes: registry.map((r) => routeKey(r.method, r.path)), hits: [...hits],
    }));
  }
  await db.disconnect();
}

const api = (p) => `${API_BASE}${p}`;

/** Thin request wrapper: call(method, path, { token, body, query, headers }). */
function call(method, p, { token, body, query, headers = {} } = {}) {
  let r = request(app)[method](api(p));
  if (token) r = r.set('Authorization', `Bearer ${token}`);
  for (const [k, v] of Object.entries(headers)) r = r.set(k, v);
  if (query) r = r.query(query);
  if (body !== undefined) r = r.send(body);
  return r;
}
const get = (p, o) => call('get', p, o);
const post = (p, o) => call('post', p, o);
const put = (p, o) => call('put', p, o);
const patch = (p, o) => call('patch', p, o);
const del = (p, o) => call('delete', p, o);

function expectStatus(res, status) {
  if (res.status !== status) {
    throw new Error(`Expected ${status} but got ${res.status} for ${res.req.method} ${res.req.path}: ${JSON.stringify(res.body)}`);
  }
  return res;
}

/** Super admin inserted directly (as scripts/seed.js does), then signed in with password + MFA. */
async function createSuperAdmin() {
  const email = `root-${crypto.randomBytes(3).toString('hex')}@example.com`;
  const password = 'Sup3r-Secret-Pass';
  const mobile = nextMobile();
  await db.col('users').insertOne({
    _id: crypto.randomUUID(), name: 'Root Admin', email, mobile, roles: ['super_admin'], status: 'active',
    passwordHash: await bcrypt.hash(password, 4), franchiseIds: [], brandIds: [], createdAt: new Date(),
  });
  const token = await staffLogin(email, password);
  const me = expectStatus(await get('/auth/me', { token }), 200).body;
  return { token, user: me, email, password };
}

async function staffLogin(email, password) {
  const r = expectStatus(await post('/auth/login', { body: { email, password } }), 200);
  if (!r.body.mfaRequired) return r.body.token;
  const v = expectStatus(await post('/auth/mfa/verify', { body: { mfaToken: r.body.mfaToken, otp: r.body.devOtp } }), 200);
  return v.body.token;
}

/** Create a staff/official/brand/franchise user through the admin API and sign them in. */
async function createStaff(adminToken, roles, extra = {}) {
  const email = `${roles[0]}-${crypto.randomBytes(4).toString('hex')}@example.com`;
  const password = 'Staff-Password-123';
  const created = expectStatus(await post('/admin/users', {
    token: adminToken, body: { name: extra.name || `Test ${roles.join(' ')}`, email, mobile: nextMobile(), password, roles, ...extra },
  }), 201).body;
  const token = await staffLogin(email, password);
  return { token, user: created, email, password };
}

/** Player / fan / brand sign-in by OTP (creates the account on first sign-in). */
async function otpUser(accountType = 'player', name) {
  const mobile = nextMobile();
  const r = expectStatus(await post('/auth/otp/request', { body: { mobile } }), 200);
  const v = expectStatus(await post('/auth/otp/verify', { body: { mobile, otp: r.body.devOtp, accountType, name: name || `Test ${accountType} ${mobileSeq}` } }), 200);
  return { token: v.body.token, user: v.body.user, mobile };
}

function signCheckout(gatewayOrderId, paymentId) { return gateway.checkoutSignature(gatewayOrderId, paymentId); }

function signedWebhook(body) {
  const raw = JSON.stringify(body);
  return request(app).post(api('/payments/webhook')).set('Content-Type', 'application/json').set('X-Gateway-Signature', gateway.webhookSignature(raw)).send(raw);
}

const daysFromNow = (d) => new Date(Date.now() + d * 86400000);
const isoDate = (d) => daysFromNow(d).toISOString().slice(0, 10);

module.exports = {
  start, stop, get, post, put, patch, del, call, api, expectStatus, createSuperAdmin, createStaff, staffLogin, otpUser, nextMobile,
  signCheckout, signedWebhook, daysFromNow, isoDate, getApp: () => app, request,
};
