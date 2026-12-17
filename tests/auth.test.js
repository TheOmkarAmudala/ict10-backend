'use strict';
const h = require('./helpers');
const config = require('../src/config');

const { get, post, patch, expectStatus } = h;

beforeAll(h.start);
afterAll(() => h.stop('auth'));

describe('platform basics', () => {
  test('health reports the store', async () => {
    const r = expectStatus(await get('/health'), 200);
    expect(r.body.status).toBe('ok');
    expect(['memory', 'mongodb']).toContain(r.body.store);
  });

  test('OpenAPI document and Swagger UI are served', async () => {
    const spec = await h.request(h.getApp()).get('/api/openapi.json');
    expect(spec.status).toBe(200);
    expect(spec.body.openapi).toMatch(/^3\./);
    expect(Object.keys(spec.body.paths).length).toBeGreaterThan(150);
    expect(spec.body.components.securitySchemes.bearerAuth).toBeDefined();
    const ui = await h.request(h.getApp()).get('/api/docs/');
    expect(ui.status).toBe(200);
    expect(ui.text).toMatch(/swagger/i);
  });

  test('unknown routes return a JSON 404 and bad JSON a 400', async () => {
    const r = await get('/does-not-exist');
    expect(r.status).toBe(404);
    expect(r.body.error.code).toBe('NOT_FOUND');
    const bad = await h.request(h.getApp()).post(h.api('/auth/otp/request')).set('Content-Type', 'application/json').send('{"mobile":');
    expect(bad.status).toBe(400);
    expect(bad.body.error.code).toBe('BAD_JSON');
  });

  test('operator keys in bodies are stripped (NoSQL injection guard)', async () => {
    const r = await post('/auth/login', { body: { email: { $gt: '' }, password: 'x' } });
    expect(r.status).toBe(400);
  });
});

describe('OTP sign-in', () => {
  test('creates an account on first sign-in and signs in again later', async () => {
    const mobile = h.nextMobile();
    const r1 = expectStatus(await post('/auth/otp/request', { body: { mobile } }), 200);
    expect(r1.body.devOtp).toMatch(/^\d{6}$/);
    const v1 = expectStatus(await post('/auth/otp/verify', { body: { mobile, otp: r1.body.devOtp, accountType: 'player', name: 'Ravi Kumar' } }), 200);
    expect(v1.body.isNewUser).toBe(true);
    expect(v1.body.user.roles).toEqual(['player']);
    expect(v1.body.user.passwordHash).toBeUndefined();
    const r2 = expectStatus(await post('/auth/otp/request', { body: { mobile } }), 200);
    const v2 = expectStatus(await post('/auth/otp/verify', { body: { mobile, otp: r2.body.devOtp } }), 200);
    expect(v2.body.isNewUser).toBe(false);
    expect(v2.body.user._id).toBe(v1.body.user._id);
  });

  test('rejects a wrong OTP, a reused OTP and a bad mobile', async () => {
    const mobile = h.nextMobile();
    const r = expectStatus(await post('/auth/otp/request', { body: { mobile } }), 200);
    const wrong = r.body.devOtp === '111111' ? '222222' : '111111';
    expect((await post('/auth/otp/verify', { body: { mobile, otp: wrong } })).status).toBe(401);
    expectStatus(await post('/auth/otp/verify', { body: { mobile, otp: r.body.devOtp } }), 200);
    expect((await post('/auth/otp/verify', { body: { mobile, otp: r.body.devOtp } })).status).toBe(401);
    const v = await post('/auth/otp/request', { body: { mobile: '12345' } });
    expect(v.status).toBe(400);
    expect(v.body.error.details[0].path).toBe('mobile');
  });

  test('limits OTP requests per number per hour', async () => {
    const saved = config.otp.maxRequestsPerHour;
    config.otp.maxRequestsPerHour = 2;
    try {
      const mobile = h.nextMobile();
      expectStatus(await post('/auth/otp/request', { body: { mobile } }), 200);
      expectStatus(await post('/auth/otp/request', { body: { mobile } }), 200);
      expect((await post('/auth/otp/request', { body: { mobile } })).status).toBe(429);
    } finally { config.otp.maxRequestsPerHour = saved; }
  });

  test('profile read, update and sign-out everywhere', async () => {
    const u = await h.otpUser('fan');
    const me = expectStatus(await get('/auth/me', { token: u.token }), 200);
    expect(me.body.mobile).toBe(u.mobile);
    const up = expectStatus(await patch('/auth/me', { token: u.token, body: { name: 'New Name', email: 'Fan@Example.com', preferredLanguage: 'te' } }), 200);
    expect(up.body.email).toBe('fan@example.com');
    expect(up.body.emailVerified).toBe(false);
    expectStatus(await post('/auth/logout', { token: u.token }), 200);
    expect((await get('/auth/me', { token: u.token })).status).toBe(401);
    expect((await get('/auth/me')).status).toBe(401);
    expect((await get('/auth/me', { token: 'not-a-jwt' })).status).toBe(401);
  });
});

describe('staff sign-in and user administration', () => {
  let root; let admin;
  beforeAll(async () => {
    root = await h.createSuperAdmin();
    admin = await h.createStaff(root.token, ['admin']);
  });

  test('admins sign in with password and MFA; wrong passwords are refused', async () => {
    const r = expectStatus(await post('/auth/login', { body: { email: admin.email, password: admin.password } }), 200);
    expect(r.body.mfaRequired).toBe(true);
    expect(r.body.token).toBeUndefined();
    expect((await post('/auth/mfa/verify', { body: { mfaToken: r.body.mfaToken, otp: r.body.devOtp === '123456' ? '654321' : '123456' } })).status).toBe(401);
    expect((await post('/auth/login', { body: { email: admin.email, password: 'wrong-password' } })).status).toBe(401);
  });

  test('staff accounts cannot use OTP-only sign-in', async () => {
    const otp = expectStatus(await post('/auth/otp/request', { body: { mobile: admin.user.mobile } }), 200);
    expect((await post('/auth/otp/verify', { body: { mobile: admin.user.mobile, otp: otp.body.devOtp } })).status).toBe(403);
  });

  test('locks password sign-in after repeated failures', async () => {
    const victim = await h.createStaff(admin.token, ['umpire']);
    for (let i = 0; i < 5; i++) expect((await post('/auth/login', { body: { email: victim.email, password: 'nope-nope-nope' } })).status).toBe(401);
    expect((await post('/auth/login', { body: { email: victim.email, password: victim.password } })).status).toBe(429);
  });

  test('only a super admin grants admin or finance roles', async () => {
    const res = await post('/admin/users', { token: admin.token, body: { name: 'X', email: 'x@example.com', mobile: h.nextMobile(), password: 'Password-1234', roles: ['finance'] } });
    expect(res.status).toBe(403);
    const noMobile = await post('/admin/users', { token: root.token, body: { name: 'Y', email: 'y@example.com', password: 'Password-1234', roles: ['finance'] } });
    expect(noMobile.status).toBe(400);
    const fin = await h.createStaff(root.token, ['finance']);
    expect(fin.token).toBeTruthy();
  });

  test('non-admins cannot reach admin endpoints', async () => {
    const fan = await h.otpUser('fan');
    expect((await get('/admin/users', { token: fan.token })).status).toBe(403);
  });

  test('list, search, suspend (revokes sessions), reactivate and sign-in history', async () => {
    const ump = await h.createStaff(admin.token, ['umpire'], { name: 'Umpire Searchable' });
    const list = expectStatus(await get('/admin/users', { token: admin.token, query: { role: 'umpire', q: 'Searchable', limit: 5 } }), 200);
    expect(list.body.items.map((u) => u._id)).toContain(ump.user._id);
    expect(list.body.items[0].passwordHash).toBeUndefined();
    expect((await patch(`/admin/users/${admin.user._id}`, { token: admin.token, body: { status: 'suspended' } })).status).toBe(400);
    expectStatus(await patch(`/admin/users/${ump.user._id}`, { token: admin.token, body: { status: 'suspended', reason: 'Investigation' } }), 200);
    expect((await get('/auth/me', { token: ump.token })).status).toBe(403);
    expect((await post('/auth/login', { body: { email: ump.email, password: ump.password } })).status).toBe(403);
    expectStatus(await patch(`/admin/users/${ump.user._id}`, { token: admin.token, body: { status: 'active', roles: ['umpire', 'scorer'] } }), 200);
    const t = await h.staffLogin(ump.email, ump.password);
    expect(expectStatus(await get('/auth/me', { token: t }), 200).body.roles).toEqual(['umpire', 'scorer']);
    expect((await patch(`/admin/users/${root.user._id}`, { token: admin.token, body: { name: 'Hijack' } })).status).toBe(403);
    const hist = expectStatus(await get(`/admin/users/${ump.user._id}/login-history`, { token: admin.token }), 200);
    expect(hist.body.items.some((e) => e.success === false)).toBe(true);
    expect((await patch('/admin/users/missing-user', { token: admin.token, body: { name: 'x' } })).status).toBe(404);
  });
});
