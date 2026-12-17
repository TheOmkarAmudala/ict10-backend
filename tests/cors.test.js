'use strict';
const h = require('./helpers');
const { corsOptions } = require('../src/app');

beforeAll(() => h.start());
afterAll(() => h.stop('cors'));

describe('browser frontends (CORS)', () => {
  test('a preflight from any website is allowed, with the API headers and a day of caching', async () => {
    const res = await h.request(h.getApp()).options('/api/v1/auth/me')
      .set('Origin', 'http://localhost:5173').set('Access-Control-Request-Method', 'PATCH').set('Access-Control-Request-Headers', 'authorization,content-type,idempotency-key');
    expect(res.status).toBe(204);
    expect(res.headers['access-control-allow-origin']).toBe('http://localhost:5173');
    expect(res.headers['access-control-allow-credentials']).toBe('true');
    expect(res.headers['access-control-allow-methods']).toContain('PATCH');
    expect(res.headers['access-control-allow-headers']).toMatch(/Authorization/);
    expect(res.headers['access-control-allow-headers']).toMatch(/Idempotency-Key/);
    expect(res.headers['access-control-max-age']).toBe('86400');
  });

  test('responses expose the request id and download headers, and files can be shown cross-site', async () => {
    const res = await h.request(h.getApp()).get('/api/v1/health').set('Origin', 'https://my-frontend.vercel.app');
    expect(res.headers['access-control-allow-origin']).toBe('https://my-frontend.vercel.app');
    expect(res.headers['access-control-expose-headers']).toMatch(/X-Request-Id/);
    expect(res.headers['access-control-expose-headers']).toMatch(/Content-Disposition/);
    expect(res.headers['cross-origin-resource-policy']).toBe('cross-origin');
    expect(res.headers['x-request-id']).toMatch(/[0-9a-f-]{36}/);
  });

  test('a caller can pass its own request id, which errors echo back', async () => {
    const res = await h.get('/auth/me', { headers: { 'X-Request-Id': 'web-123' } });
    expect(res.status).toBe(401);
    expect(res.headers['x-request-id']).toBe('web-123');
    expect(res.body.error.requestId).toBe('web-123');
    const bad = await h.get('/health', { headers: { 'X-Request-Id': 'bad id with spaces' } });
    expect(bad.headers['x-request-id']).not.toBe('bad id with spaces');
  });

  test('a list of origins locks it down', () => {
    expect(corsOptions([]).origin).toBe(true);
    expect(corsOptions(['https://iclt10.in']).origin).toEqual(['https://iclt10.in']);
  });
});
