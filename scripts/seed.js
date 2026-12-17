'use strict';
/**
 * Creates the first super admin. Run once against a real database:
 *   MONGO_URI=... SEED_ADMIN_EMAIL=... SEED_ADMIN_MOBILE=+91XXXXXXXXXX SEED_ADMIN_PASSWORD=... npm run seed
 * With --demo it also adds a sample season, state, districts, hub, two franchises, a venue and a kit product.
 */
const bcrypt = require('bcryptjs');
const config = require('../src/config');
const db = require('../src/db');
const { newId, now } = require('../src/lib/util');

async function seedAdmin() {
  const { SEED_ADMIN_EMAIL: email, SEED_ADMIN_MOBILE: mobile, SEED_ADMIN_PASSWORD: password, SEED_ADMIN_NAME: name } = process.env;
  if (!email || !mobile || !password) throw new Error('Set SEED_ADMIN_EMAIL, SEED_ADMIN_MOBILE and SEED_ADMIN_PASSWORD');
  if (password.length < 12) throw new Error('Use a password of at least 12 characters');
  const existing = await db.col('users').findOne({ email: email.toLowerCase() });
  if (existing) { console.log('Super admin already exists'); return existing; } // eslint-disable-line no-console
  const u = await db.col('users').insertOne({
    _id: newId(), name: name || 'Super Admin', email: email.toLowerCase(), mobile, mobileVerified: true, roles: ['super_admin'], status: 'active',
    passwordHash: await bcrypt.hash(password, 11), franchiseIds: [], brandIds: [], preferences: { marketing: false, whatsapp: false, favouriteFranchiseIds: [] }, createdAt: now(),
  });
  console.log(`Created super admin ${u.email}`); // eslint-disable-line no-console
  return u;
}

async function seedDemo() {
  const state = await db.col('geo_states').insertOne({ _id: newId(), code: 'TS', name: 'Telangana', active: true, createdAt: now() });
  const d1 = await db.col('geo_districts').insertOne({ _id: newId(), code: 'HYD', name: 'Hyderabad', stateId: state._id, active: true, createdAt: now() });
  const d2 = await db.col('geo_districts').insertOne({ _id: newId(), code: 'RR', name: 'Rangareddy', stateId: state._id, active: true, createdAt: now() });
  const season = await db.col('seasons').insertOne({ _id: newId(), code: 'S1', name: 'ICL T10 Season 1', status: 'draft', squadMin: 11, squadMax: 18, eligibility: { minAge: 14, maxAge: 60 }, createdAt: now() });
  const hub = await db.col('geo_hubs').insertOne({ _id: newId(), code: 'HYD-HUB', name: 'Hyderabad Hub', stateId: state._id, districtIds: [d1._id, d2._id], createdAt: now() });
  for (const [code, name] of [['HYD', 'Hyderabad Hawks'], ['RR', 'Rangareddy Rangers']]) {
    await db.col('franchises').insertOne({ _id: newId(), code, name, region: 'Telangana', hubId: hub._id, seasonIds: [season._id], status: 'active', createdAt: now() });
  }
  await db.col('venues').insertOne({ _id: newId(), name: 'Demo Ground', city: 'Hyderabad', active: true, createdAt: now() });
  console.log('Demo data added. Map districts to franchises with POST /admin/geo/mappings before opening registration.'); // eslint-disable-line no-console
}

(async () => {
  await db.connect(config.mongoUri);
  if (!config.mongoUri) console.warn('MONGO_URI is empty: seeding the in-memory store, which is lost when this script exits.'); // eslint-disable-line no-console
  await seedAdmin();
  if (process.argv.includes('--demo')) await seedDemo();
  await db.disconnect();
})().catch((e) => { console.error(e.message); process.exit(1); }); // eslint-disable-line no-console
