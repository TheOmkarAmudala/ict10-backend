import { describe, expect, test, beforeEach } from 'vitest';
import spec from '../spec/openapi.json';
import { apiPrefix, filterOperations, groupByTag, listOperations, parseAccess, resolveRef } from '../lib/spec.js';
import { describeSchema, sampleFor } from '../lib/example.js';
import { idsFor, latestId, rememberFromResponse, resourceForField, resourceForPath, singular } from '../lib/ids.js';
import { buildHeaders, buildUrl, fillPath, missingPathParams, toCurl } from '../lib/request.js';

const ops = listOperations(spec);
const byKey = (method, path) => ops.find((o) => o.method === method && o.path === path);

describe('reading the OpenAPI spec', () => {
  test('lists every operation in the backend spec', () => {
    let count = 0;
    for (const item of Object.values(spec.paths)) count += Object.keys(item).length;
    expect(ops).toHaveLength(count);
    expect(ops.length).toBeGreaterThanOrEqual(345);
    expect(new Set(ops.map((o) => o.id)).size).toBe(ops.length);
    expect(apiPrefix(spec)).toBe('/api/v1');
    expect(apiPrefix({})).toBe('/api/v1');
  });

  test('groups by area with demo tools and sign-in first and admin areas last', () => {
    const groups = groupByTag(ops);
    expect(groups.map((g) => g.tag).slice(0, 3)).toEqual(['Dev Tools (non-production)', 'Auth', 'Public Site']);
    const firstAdmin = groups.findIndex((g) => g.tag.startsWith('Admin'));
    expect(groups.slice(firstAdmin).every((g) => g.tag.startsWith('Admin'))).toBe(true);
    expect(groups.reduce((n, g) => n + g.ops.length, 0)).toBe(ops.length);
  });

  test('reads who may call each API', () => {
    expect(byKey('post', '/admin/products').access).toMatchObject({ kind: 'roles', roles: ['admin'] });
    expect(byKey('get', '/auth/me').access.kind).toBe('auth');
    expect(byKey('get', '/partner/v1/fixtures').access.kind).toBe('apiKey');
    expect(byKey('get', '/health').access.kind).toBe('public');
    expect(parseAccess({ security: [{}, { bearerAuth: [] }] }).kind).toBe('optional');
    expect(byKey('post', '/admin/products').description).not.toMatch(/Access:/);
  });

  test('reads parameters, body types and response types', () => {
    const checkout = byKey('post', '/registrations/{id}/checkout');
    expect(checkout.pathParams.map((p) => p.name)).toEqual(['id']);
    expect(checkout.headerParams.map((p) => p.name)).toContain('Idempotency-Key');
    expect(byKey('put', '/media/files/{key}').bodyType).toBe('application/octet-stream');
    expect(byKey('get', '/fixtures/{id}/live').responseTypes).toContain('text/event-stream');
    expect(byKey('post', '/admin/products').bodySchema.properties.sku).toBeTruthy();
  });

  test('resolves local references', () => {
    expect(resolveRef(spec, { $ref: '#/components/schemas/Error' }).properties.error).toBeTruthy();
    expect(resolveRef(spec, { $ref: '#/components/schemas/Nope' })).toEqual({});
  });

  test('search matches all words across method, path and summary', () => {
    expect(filterOperations(ops, '').length).toBe(ops.length);
    const hits = filterOperations(ops, 'post refund');
    expect(hits.length).toBeGreaterThan(0);
    expect(hits.every((o) => o.method === 'post' || /post/i.test(o.summary))).toBe(true);
    expect(filterOperations(ops, 'zzzz-nothing')).toEqual([]);
  });
});

describe('sample bodies', () => {
  beforeEach(() => localStorage.clear());

  test('fills required fields with values that match the API patterns', () => {
    const s = sampleFor(byKey('post', '/admin/products').bodySchema);
    expect(Object.keys(s).sort()).toEqual(['inclusions', 'name', 'pricePaise', 'seasonId', 'sku'].sort());
    expect(s.sku).toMatch(/^[A-Z0-9-]{3,30}$/);
    expect(s.pricePaise).toBe(10000);
    expect(s.inclusions).toEqual(['Demo inclusion']);
    expect(s.seasonId).toBe('');
  });

  test('"all" mode fills every property, and remembered ids fill id fields', () => {
    const ids = { season: [{ id: 'season-1', label: 'S1' }] };
    const s = sampleFor(byKey('post', '/admin/products').bodySchema, { mode: 'all', ids });
    expect(s.seasonId).toBe('season-1');
    expect(s).toHaveProperty('kitVariants');
    expect(s.kitVariants[0]).toEqual({ size: 'Demo size', stock: 1 });
    expect(typeof s.priceIncludesGst).toBe('boolean');
  });

  test('handles enums, formats, bounds and combinators', () => {
    expect(sampleFor({ type: 'string', enum: ['b', 'c'] })).toBe('b');
    expect(sampleFor({ type: 'string', format: 'email' })).toBe('demo@example.com');
    expect(sampleFor({ type: 'string', format: 'date-time' })).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    expect(sampleFor({ type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$' })).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(sampleFor({ type: 'string', pattern: '^\\+91[6-9]\\d{9}$' })).toBe('+919876543210');
    expect(sampleFor({ type: 'string', maxLength: 4 }, { name: 'longname' })).toHaveLength(4);
    expect(sampleFor({ type: 'integer', minimum: 5 })).toBe(5);
    expect(sampleFor({ type: 'integer', maximum: 0 })).toBe(0);
    expect(sampleFor({ type: 'number', default: 2.5 })).toBe(2.5);
    expect(sampleFor({ oneOf: [{ type: 'boolean' }] })).toBe(true);
    expect(sampleFor({ allOf: [{ properties: { a: { type: 'integer' } } }, { properties: { b: { type: 'boolean', default: false } } }] })).toEqual({ a: 1, b: false });
    expect(sampleFor({ type: 'array', items: { type: 'string', enum: ['x'] } })).toEqual(['x']);
    expect(sampleFor({ type: 'array', items: { type: 'string', pattern: '^[A-Za-z0-9_-]+$' } }, { name: 'franchiseIds' })).toEqual([]);
    expect(sampleFor({ example: { z: 1 } })).toEqual({ z: 1 });
    expect(sampleFor(null)).toBeNull();
  });

  test('describes parameter types briefly', () => {
    expect(describeSchema({ enum: ['a', 'b'] })).toBe('one of: a, b');
    expect(describeSchema({ type: 'integer', minimum: 1, maximum: 100 })).toBe('integer 1-100');
    expect(describeSchema({ type: 'string', maxLength: 10 })).toBe('string max 10');
  });
});

describe('remembered ids', () => {
  beforeEach(() => localStorage.clear());

  test('names resources from paths and fields', () => {
    expect(singular('matches')).toBe('match');
    expect(singular('categories')).toBe('category');
    expect(singular('status')).toBe('statu'); // single trailing s is dropped; ids never live under "status"
    expect(singular('class')).toBe('class');
    expect(resourceForPath('/admin/sponsorship-packages/{id}/approve')).toBe('sponsorshipPackage');
    expect(resourceForPath('/admin/seasons')).toBe('season');
    expect(resourceForField('franchiseIds')).toBe('franchise');
    expect(resourceForField('id')).toBeNull();
  });

  test('keeps ids from single records, lists and nested records', () => {
    rememberFromResponse('/admin/seasons', { _id: 's1', name: 'Season one' });
    rememberFromResponse('/admin/seasons', { items: [{ _id: 's2', code: 'S2' }, { _id: 's1', name: 'Season one' }] });
    const store = rememberFromResponse('/dev/seed', { franchises: [{ _id: 'f1', name: 'Hawks' }], venue: { _id: 'v1', name: 'Ground' } });
    expect(store.season.map((x) => x.id)).toEqual(['s2', 's1']);
    expect(latestId(store, 'franchise')).toBe('f1');
    expect(latestId(store, 'venue')).toBe('v1');
    expect(store.season[0].label).toBe('S2');
  });

  test('finds a resource by the end of its name', () => {
    const store = rememberFromResponse('/admin/sponsorship-packages', { _id: 'p1', name: 'Gold' });
    expect(idsFor(store, 'package')[0].id).toBe('p1');
    expect(idsFor(store, 'nothing')).toEqual([]);
    expect(idsFor(store, null)).toEqual([]);
    expect(rememberFromResponse('/x', null)).toEqual(store);
  });
});

describe('building requests', () => {
  test('fills the path, drops empty query values and repeats arrays', () => {
    expect(fillPath('/a/{id}/b/{key}', { id: 'x y', key: 'k' })).toBe('/a/x%20y/b/k');
    expect(missingPathParams('/a/{id}/b/{key}', { id: '1', key: ' ' })).toEqual(['key']);
    expect(buildUrl('https://h.example/', '/api/v1', '/s/{id}', { id: '1' }, { page: 2, q: '', tag: ['a', 'b'] }))
      .toBe('https://h.example/api/v1/s/1?page=2&tag=a&tag=b');
  });

  test('sends the bearer token, or the API key on partner routes', () => {
    const op = byKey('post', '/admin/products');
    expect(buildHeaders(op, { token: 't' })).toMatchObject({ Authorization: 'Bearer t', 'Content-Type': 'application/json' });
    const partner = byKey('get', '/partner/v1/fixtures');
    const h = buildHeaders(partner, { token: 't', apiKey: 'k' });
    expect(h['X-API-Key']).toBe('k');
    expect(h.Authorization).toBeUndefined();
    expect(buildHeaders(byKey('get', '/health'), { token: 't' }).Authorization).toBeUndefined();
    expect(buildHeaders(op, {}, { 'Idempotency-Key': 'abc', Empty: '' })).toMatchObject({ 'Idempotency-Key': 'abc' });
  });

  test('describes the call as a cURL command', () => {
    const c = toCurl({ method: 'post', url: 'https://h/api', headers: { Accept: 'x', Authorization: 'Bearer t' }, body: '{"a":"it\'s"}' });
    expect(c).toContain("curl -X POST 'https://h/api'");
    expect(c).toContain("-H 'Authorization: Bearer t'");
    expect(c).not.toContain('Accept');
    expect(c).toContain("--data '{\"a\":\"it'\\''s\"}'");
    expect(toCurl({ method: 'put', url: 'u', headers: {}, body: new Blob(['x']) })).toContain('--data-binary @file');
  });
});
