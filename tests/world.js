'use strict';
/**
 * Builds a small league through the public API: admins, geography, a season, two franchises
 * with approved territory mappings, a kit package, and approved players in both squads.
 */
const h = require('./helpers');

const { post, patch, expectStatus } = h;

function registrationBody({ seasonId, stateId, districtId, name, dob = '1998-05-10', category = 'player', kit, extra = {} }) {
  const body = {
    seasonId, category,
    profile: { fullName: name, dateOfBirth: dob, gender: 'male', email: `${name.toLowerCase().replace(/[^a-z0-9]+/g, '.')}@example.org` },
    location: { stateId, districtId, city: 'Hyderabad', pincode: '500001' },
    emergencyContact: { name: 'Next Of Kin', mobile: '+919000000001', relationship: 'parent' },
    consents: { terms: true, privacy: true, refundPolicy: true, publicProfile: true, mediaRelease: true },
    ...extra,
  };
  if (category === 'player') body.player = { playingRole: 'all_rounder', battingStyle: 'right_hand', bowlingStyle: 'right_arm_medium', experienceYears: 4 };
  if (kit) body.kit = kit;
  return body;
}

async function buildWorld({ playersPerTeam = 0, rules } = {}) {
  const root = await h.createSuperAdmin();
  const admin = await h.createStaff(root.token, ['admin'], { name: 'League Admin' });
  const state = expectStatus(await post('/admin/geo/states', { token: admin.token, body: { name: 'Telangana', code: `TS-${Math.floor(Math.random() * 1e4)}` } }), 201).body;
  const d1 = expectStatus(await post('/admin/geo/districts', { token: admin.token, body: { stateId: state._id, name: 'Hyderabad', code: `HYD-${Math.floor(Math.random() * 1e5)}` } }), 201).body;
  const d2 = expectStatus(await post('/admin/geo/districts', { token: admin.token, body: { stateId: state._id, name: 'Warangal', code: `WGL-${Math.floor(Math.random() * 1e5)}` } }), 201).body;
  const hub1 = expectStatus(await post('/admin/geo/hubs', { token: admin.token, body: { name: 'Central Hub', code: `CEN-${Math.floor(Math.random() * 1e5)}`, stateId: state._id, districtIds: [d1._id] } }), 201).body;
  const hub2 = expectStatus(await post('/admin/geo/hubs', { token: admin.token, body: { name: 'North Hub', code: `NOR-${Math.floor(Math.random() * 1e5)}`, stateId: state._id, districtIds: [d2._id] } }), 201).body;
  const season = expectStatus(await post('/admin/seasons', {
    token: admin.token,
    body: { name: 'ICL T10 Season 1', code: `S${Math.floor(Math.random() * 1e5)}`, startDate: h.isoDate(-30), endDate: h.isoDate(90), teamCount: 2, squadMin: 11, squadMax: 18, eligibility: { minAge: 12, maxAge: 45 } },
  }), 201).body;
  expectStatus(await patch(`/admin/seasons/${season._id}`, { token: admin.token, body: { status: 'registration_open' } }), 200);
  const teamA = expectStatus(await post('/admin/franchises', { token: admin.token, body: { name: 'Hyderabad Hawks', code: `HH${Math.floor(Math.random() * 1e4)}`, region: 'Central', seasonIds: [season._id], status: 'active' } }), 201).body;
  const teamB = expectStatus(await post('/admin/franchises', { token: admin.token, body: { name: 'Warangal Warriors', code: `WW${Math.floor(Math.random() * 1e4)}`, region: 'North', seasonIds: [season._id], status: 'active' } }), 201).body;
  for (const [district, hub, team] of [[d1, hub1, teamA], [d2, hub2, teamB]]) {
    const m = expectStatus(await post('/admin/geo/mappings', {
      token: admin.token, body: { seasonId: season._id, districtId: district._id, hubId: hub._id, franchiseId: team._id, effectiveFrom: h.isoDate(-60), reason: 'Season 1 territory plan' },
    }), 201).body;
    expectStatus(await post(`/admin/geo/mappings/${m._id}/decision`, { token: root.token, body: { decision: 'approve', reason: 'Checked' } }), 200);
  }
  const product = expectStatus(await post('/admin/products', {
    token: admin.token,
    body: { sku: `KIT-${Math.floor(Math.random() * 1e6)}`, name: 'Player registration + kit', seasonId: season._id, pricePaise: 299900, gstRatePercent: 18, priceIncludesGst: true, inclusions: ['Jersey', 'Cap', 'Trial entry'], kitVariants: [{ size: 'M', stock: 50 }, { size: 'L', stock: 1 }], eligibleCategories: ['player', 'fan'], active: true },
  }), 201).body;
  const ownerA = await h.createStaff(admin.token, ['franchise_owner'], { name: 'Owner A' });
  const ownerB = await h.createStaff(admin.token, ['franchise_owner'], { name: 'Owner B' });
  expectStatus(await post(`/admin/franchises/${teamA._id}/staff`, { token: admin.token, body: { userId: ownerA.user._id, staffRole: 'franchise_owner' } }), 200);
  expectStatus(await post(`/admin/franchises/${teamB._id}/staff`, { token: admin.token, body: { userId: ownerB.user._id, staffRole: 'franchise_owner' } }), 200);
  if (rules) {
    const v = expectStatus(await post(`/admin/seasons/${season._id}/rule-versions`, { token: admin.token, body: { rules, notes: 'Test rules' } }), 201).body;
    expectStatus(await post(`/admin/seasons/${season._id}/rule-versions/${v._id}/approve`, { token: root.token }), 200);
  }
  const world = { root, admin, state, d1, d2, hub1, hub2, season, teamA, teamB, product, ownerA, ownerB, players: { A: [], B: [] } };
  for (const [key, team, district, owner] of [['A', teamA, d1, ownerA], ['B', teamB, d2, ownerB]]) {
    for (let i = 0; i < playersPerTeam; i++) {
      // eslint-disable-next-line no-await-in-loop
      world.players[key].push(await addSquadPlayer(world, { team, district, owner, name: `Player ${key}${i + 1} Test`, jerseyNumber: i + 1 }));
    }
  }
  return world;
}

async function registerPlayer(world, { district, name, dob, kit }) {
  const u = await h.otpUser('player', name);
  const reg = expectStatus(await post('/registrations', { token: u.token, body: registrationBody({ seasonId: world.season._id, stateId: world.state._id, districtId: district._id, name, dob, kit }) }), 201).body;
  return { ...u, registration: reg };
}

async function addSquadPlayer(world, { team, district, owner, name, jerseyNumber }) {
  const p = await registerPlayer(world, { district, name });
  expectStatus(await post(`/admin/registrations/${p.registration._id}/review`, { token: world.admin.token, body: { action: 'approve' } }), 200);
  const rq = expectStatus(await post(`/franchise/${team._id}/squad-requests`, { token: owner.token, body: { seasonId: world.season._id, type: 'add', registrationId: p.registration._id, jerseyNumber, reason: 'Trial selection' } }), 201).body;
  expectStatus(await post(`/admin/squad-requests/${rq._id}/decision`, { token: world.admin.token, body: { decision: 'approve' } }), 200);
  return p;
}

module.exports = { buildWorld, registerPlayer, addSquadPlayer, registrationBody };

/**
 * Inserts a finalised league match straight into the store (for stats tests that do not
 * need to replay ball-by-ball scoring). Team A bats first.
 */
async function seedFinalisedMatch(world, { winner = 'A', runsA = 120, runsB = 100, batterA, bowlerB, startOffsetDays = -2, type = 'win' } = {}) {
  const db = require('../src/db'); // eslint-disable-line global-require
  const crypto = require('crypto'); // eslint-disable-line global-require
  const A = world.teamA._id; const B = world.teamB._id;
  const fid = crypto.randomUUID();
  const winnerId = winner === 'A' ? A : B;
  const batting = batterA ? { [batterA]: { runs: 45, balls: 20, fours: 4, sixes: 3, out: true, howOut: { kind: 'caught', fielderId: bowlerB } } } : {};
  const bowling = bowlerB ? { [bowlerB]: { legalBalls: 12, runs: 18, wickets: 2 } } : {};
  const result = type === 'win' ? { type: 'win', winnerId, loserId: winnerId === A ? B : A, summary: 'won' } : { type, winnerId: null, summary: type };
  await db.col('fixtures').insertOne({
    _id: fid, seasonId: world.season._id, stage: 'league', teamAId: A, teamBId: B, startTime: h.daysFromNow(startOffsetDays), status: 'finalised', locked: true,
    matchNo: Math.floor(Math.random() * 1e6), officials: [], result, finalisedAt: new Date(), completedAt: new Date(),
    finalInnings: [
      { number: 1, battingTeamId: A, bowlingTeamId: B, runs: runsA, wickets: 4, legalBalls: 60, batting, bowling: {} },
      { number: 2, battingTeamId: B, bowlingTeamId: A, runs: runsB, wickets: 7, legalBalls: 60, batting: {}, bowling },
    ],
  });
  const xi = (ids) => ids.filter(Boolean);
  await db.col('team_sheets').insertOne({ _id: crypto.randomUUID(), fixtureId: fid, franchiseId: A, playingXI: xi([batterA]), status: 'verified' });
  await db.col('team_sheets').insertOne({ _id: crypto.randomUUID(), fixtureId: fid, franchiseId: B, playingXI: xi([bowlerB]), status: 'verified' });
  return fid;
}

module.exports.seedFinalisedMatch = seedFinalisedMatch;
