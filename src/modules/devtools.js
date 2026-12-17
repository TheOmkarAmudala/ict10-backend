'use strict';
/**
 * Demo helpers for testing the API from a browser (the API tester frontend, Swagger, Postman).
 * Loaded only outside production: src/app.js never mounts this module when NODE_ENV=production,
 * in the same way that OTPs are only returned in responses outside production.
 */
const Joi = require('joi');
const { col } = require('../db');
const { createRouter } = require('../lib/registry');
const { signToken, publicUser, ROLES } = require('../lib/auth');
const { now, newId } = require('../lib/util');
const S = require('../lib/schemas');

const CATEGORIES = ['player', 'fan', 'supporter', 'community'];
const r = createRouter('/dev', 'Dev Tools (non-production)');

/** Stable demo identity per role, so signing in twice as the same role gives the same account. */
function demoIdentity(role) {
  const n = ROLES.indexOf(role) + 1;
  return { email: `demo-${role.replace(/_/g, '-')}@ict10.demo`, mobile: `+9190000000${String(n).padStart(2, '0')}` };
}

r.post('/login', {
  summary: 'Sign in as a demo user of any role (non-production only)',
  description: 'Creates the demo account for the role on first use and returns a token, so every role-protected endpoint can be tried without the OTP or MFA steps. '
    + 'Pass `franchiseIds` or `brandIds` to link a franchise owner, team manager or brand user to records. This route does not exist when NODE_ENV=production.',
  body: Joi.object({
    role: Joi.string().valid(...ROLES).required(),
    name: Joi.string().max(120),
    franchiseIds: Joi.array().items(S.id),
    brandIds: Joi.array().items(S.id),
  }),
}, async (req, res) => {
  const { role, name, franchiseIds, brandIds } = req.body;
  const { email, mobile } = demoIdentity(role);
  let user = await col('users').findOne({ email });
  if (!user) {
    user = await col('users').insertOne({
      _id: newId(), name: name || `Demo ${role.replace(/_/g, ' ')}`, email, emailVerified: true, mobile, mobileVerified: true,
      roles: [role], status: 'active', franchiseIds: franchiseIds || [], brandIds: brandIds || [], demo: true,
      preferences: { marketing: false, whatsapp: false, favouriteFranchiseIds: [] }, createdAt: now(),
    });
  } else {
    const set = { status: 'active', roles: [role] };
    if (name) set.name = name;
    if (franchiseIds) set.franchiseIds = franchiseIds;
    if (brandIds) set.brandIds = brandIds;
    user = await col('users').findOneAndUpdate({ _id: user._id }, { $set: set });
  }
  res.json({ token: signToken(user), user: publicUser(user) });
});

r.post('/seed', {
  summary: 'Add sample league data (non-production only)',
  description: 'Adds a season, a state with two districts, a hub, two franchises, a venue and a kit product, the same sample data as `npm run seed:demo`. '
    + 'Running it again returns the records it made the first time instead of adding copies.',
}, async (req, res) => {
  const existing = await col('seasons').findOne({ code: 'DEMO' });
  if (existing) {
    const [state, districts, hub, franchises, venue, product] = await Promise.all([
      col('geo_states').findOne({ code: 'DEMO-TS' }), col('geo_districts').find({ code: { $in: ['DEMO-HYD', 'DEMO-RR'] } }),
      col('geo_hubs').findOne({ code: 'DEMO-HUB' }), col('franchises').find({ code: { $in: ['DEMO-HYD', 'DEMO-RR'] } }),
      col('venues').findOne({ name: 'Demo Ground' }), col('products').findOne({ sku: 'DEMO-KIT' }),
    ]);
    return res.json({ created: false, season: existing, state, districts, hub, franchises, venue, product });
  }
  const state = await col('geo_states').insertOne({ _id: newId(), code: 'DEMO-TS', name: 'Telangana (demo)', active: true, createdAt: now() });
  const districts = [];
  for (const [code, dname] of [['DEMO-HYD', 'Hyderabad'], ['DEMO-RR', 'Rangareddy']]) {
    districts.push(await col('geo_districts').insertOne({ _id: newId(), code, name: dname, stateId: state._id, active: true, createdAt: now() }));
  }
  const season = await col('seasons').insertOne({
    _id: newId(), code: 'DEMO', name: 'ICL T10 Demo Season', status: 'draft', squadMin: 11, squadMax: 18,
    paymentRequiredBeforeApproval: false, eligibility: { minAge: 14, maxAge: 60 }, createdAt: now(),
  });
  const hub = await col('geo_hubs').insertOne({ _id: newId(), code: 'DEMO-HUB', name: 'Hyderabad Hub (demo)', stateId: state._id, districtIds: districts.map((d) => d._id), createdAt: now() });
  const franchises = [];
  for (const [code, fname] of [['DEMO-HYD', 'Hyderabad Hawks'], ['DEMO-RR', 'Rangareddy Rangers']]) {
    franchises.push(await col('franchises').insertOne({ _id: newId(), code, name: fname, region: 'Telangana', hubId: hub._id, seasonIds: [season._id], status: 'active', createdAt: now() }));
  }
  const venue = await col('venues').insertOne({ _id: newId(), name: 'Demo Ground', city: 'Hyderabad', active: true, createdAt: now() });
  const product = await col('products').insertOne({
    _id: newId(), sku: 'DEMO-KIT', name: 'Demo player registration and kit', seasonId: season._id, pricePaise: 99900, gstRatePercent: 18, priceIncludesGst: true,
    inclusions: ['Registration', 'Playing kit'], kitVariants: ['S', 'M', 'L', 'XL'].map((size) => ({ size, stock: 50 })),
    fulfilment: { delivery: true, collection: true, dispatchSlaDays: 14 }, eligibleCategories: CATEGORIES, active: true, createdAt: now(),
  });
  res.status(201).json({ created: true, season, state, districts, hub, franchises, venue, product });
});

module.exports = { routers: [r.router] };
