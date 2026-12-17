'use strict';
const h = require('./helpers');

const { get, post, expectStatus } = h;

beforeAll(() => h.start());
afterAll(() => h.stop('devtools'));

describe('demo sign-in for browser testing (non-production)', () => {
  test('signs in as any role, reuses the same account and links franchises and brands', async () => {
    const a = expectStatus(await post('/dev/login', { body: { role: 'super_admin' } }), 200).body;
    expect(a.user).toMatchObject({ roles: ['super_admin'], email: 'demo-super-admin@ict10.demo', mobile: '+919000000012', demo: true });
    expect(a.user).not.toHaveProperty('passwordHash');
    expectStatus(await get('/admin/users', { token: a.token }), 200);

    const again = expectStatus(await post('/dev/login', { body: { role: 'super_admin', name: 'Renamed Admin' } }), 200).body;
    expect(again.user._id).toBe(a.user._id);
    expect(again.user.name).toBe('Renamed Admin');

    const fan = expectStatus(await post('/dev/login', { body: { role: 'fan' } }), 200).body;
    expect(fan.user).toMatchObject({ roles: ['fan'], name: 'Demo fan', mobile: '+919000000001' });
    expect((await get('/admin/users', { token: fan.token })).status).toBe(403);

    const seeded = expectStatus(await post('/dev/seed'), 201).body;
    const fid = seeded.franchises[0]._id;
    const owner = expectStatus(await post('/dev/login', { body: { role: 'franchise_owner', franchiseIds: [fid] } }), 200).body;
    expect(owner.user.franchiseIds).toEqual([fid]);
    const relinked = expectStatus(await post('/dev/login', { body: { role: 'franchise_owner', brandIds: [fid] } }), 200).body;
    expect(relinked.user).toMatchObject({ franchiseIds: [fid], brandIds: [fid], name: 'Demo franchise owner' });
    const unlinked = expectStatus(await post('/dev/login', { body: { role: 'franchise_owner', franchiseIds: [] } }), 200).body;
    expect(unlinked.user.franchiseIds).toEqual([]);
  });

  test('rejects unknown roles', async () => {
    expect((await post('/dev/login', { body: { role: 'wizard' } })).status).toBe(400);
    expect((await post('/dev/login', { body: {} })).status).toBe(400);
  });

  test('sample data is added once and is usable by the public API', async () => {
    const first = (await post('/dev/seed')).body;
    // The first test already seeded; a second call returns the same records.
    const again = expectStatus(await post('/dev/seed'), 200).body;
    expect(again.created).toBe(false);
    expect(again.season._id).toBe(first.season._id);
    expect(again.franchises).toHaveLength(2);
    expect(again.districts).toHaveLength(2);
    expect(again).toMatchObject({ state: { code: 'DEMO-TS' }, hub: { code: 'DEMO-HUB' }, venue: { name: 'Demo Ground' }, product: { sku: 'DEMO-KIT', pricePaise: 99900 } });
    const products = expectStatus(await get('/products'), 200).body.items;
    expect(products.map((p) => p.sku)).toContain('DEMO-KIT');
    expect(products.find((p) => p.sku === 'DEMO-KIT').kitVariants).toContainEqual({ size: 'M', inStock: true });
  });
});

describe('production build', () => {
  test('the demo routes are not mounted when NODE_ENV=production', async () => {
    await jest.isolateModulesAsync(async () => {
      jest.doMock('../src/config', () => ({ ...jest.requireActual('../src/config'), isProd: true }));
      const { createApp } = require('../src/app'); // eslint-disable-line global-require
      const app = createApp();
      await h.request(app).post('/api/v1/dev/login').send({ role: 'super_admin' }).expect(404);
      const spec = (await h.request(app).get('/api/openapi.json')).body;
      expect(Object.keys(spec.paths).some((p) => p.startsWith('/dev/'))).toBe(false);
    });
  });
});
