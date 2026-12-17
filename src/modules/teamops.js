'use strict';
const Joi = require('joi');
const { col } = require('../db');
const { createRouter } = require('../lib/registry');
const { now, newId, pick } = require('../lib/util');
const S = require('../lib/schemas');
const E = require('../lib/errors');
const { audit } = require('../lib/audit');
const { assertFranchiseAccess, hasRole } = require('../lib/auth');
const standings = require('../services/standings');

const portal = createRouter('/franchise', 'Franchise Portal');
const admin = createRouter('/admin', 'Admin: Franchises & Squads');
const regAdmin = createRouter('/admin/registrations', 'Admin: Registrations');

const FR_ROLES = ['franchise_owner', 'team_manager', 'admin'];
const frParam = Joi.object({ franchiseId: S.id.required() });
const seasonQ = Joi.object({ seasonId: S.id.required() });
const DOC_TYPES = ['franchise_agreement', 'sponsor_contract', 'nda', 'kit_order', 'insurance', 'policy', 'invoice', 'other'];

const teamFilter = (franchiseId) => ({ $or: [{ teamAId: franchiseId }, { teamBId: franchiseId }] });

portal.get('/:franchiseId/fixtures', {
  summary: 'My team\'s fixtures and results for a season', roles: FR_ROLES, params: frParam,
  query: Joi.object({ seasonId: S.id.required(), status: Joi.string().valid('upcoming', 'completed') }),
}, async (req, res) => {
  const { franchiseId } = req.params;
  assertFranchiseAccess(req.user, franchiseId);
  const f = { seasonId: req.query.seasonId, ...teamFilter(franchiseId) };
  if (req.query.status === 'upcoming') f.status = { $in: ['scheduled', 'confirmed', 'toss_pending', 'live', 'innings_break'] };
  if (req.query.status === 'completed') f.status = { $in: ['completed', 'result_pending_approval', 'finalised', 'abandoned'] };
  const fixtures = await col('fixtures').find(f, { sort: { startTime: 1 } });
  const teamIds = new Set(fixtures.flatMap((x) => [x.teamAId, x.teamBId]));
  const teams = await col('franchises').find({ _id: { $in: [...teamIds] } });
  const name = Object.fromEntries(teams.map((t) => [t._id, t.name]));
  const sheets = await col('team_sheets').find({ fixtureId: { $in: fixtures.map((x) => x._id) }, franchiseId });
  const sheetFor = Object.fromEntries(sheets.map((s) => [s.fixtureId, s.status]));
  res.json({
    items: fixtures.map((x) => {
      const opp = x.teamAId === franchiseId ? x.teamBId : x.teamAId;
      let outcome = null;
      if (x.result) outcome = x.result.winnerId ? (x.result.winnerId === franchiseId ? 'won' : 'lost') : x.result.type;
      return { ...pick(x, ['_id', 'matchNo', 'stage', 'startTime', 'venueId', 'status']), opponentId: opp, opponentName: name[opp] || null, home: x.teamAId === franchiseId, teamSheet: sheetFor[x._id] || 'not_submitted', result: x.result ? x.result.summary : null, outcome };
    }),
  });
});

portal.get('/:franchiseId/performance', { summary: 'Team performance: table position, results, runs for and against, recent form', roles: FR_ROLES, params: frParam, query: seasonQ }, async (req, res) => {
  const { franchiseId } = req.params;
  assertFranchiseAccess(req.user, franchiseId);
  const [tbl, stats] = await Promise.all([standings.table(req.query.seasonId), standings.teamStats(req.query.seasonId, franchiseId)]);
  const idx = tbl.rows.findIndex((r) => r.franchiseId === franchiseId);
  res.json({ franchiseId, seasonId: req.query.seasonId, position: idx >= 0 ? idx + 1 : null, teams: tbl.rows.length, tableRow: idx >= 0 ? tbl.rows[idx] : null, ...stats });
});

portal.get('/:franchiseId/player-stats', { summary: 'Batting, bowling and fielding stats for every player in my squad', roles: FR_ROLES, params: frParam, query: seasonQ }, async (req, res) => {
  const { franchiseId } = req.params;
  assertFranchiseAccess(req.user, franchiseId);
  const roster = await col('rosters').find({ franchiseId, seasonId: req.query.seasonId, status: { $in: ['active', 'reserve'] } }, { sort: { jerseyNumber: 1 } });
  const items = [];
  for (const r of roster) items.push({ registrationId: r.registrationId, name: r.name, jerseyNumber: r.jerseyNumber, playingRole: r.playingRole, ...(await standings.playerStats(req.query.seasonId, r.registrationId)) });
  res.json({ items });
});

portal.get('/:franchiseId/staff', { summary: 'Franchise staff and their roles', roles: FR_ROLES, params: frParam }, async (req, res) => {
  assertFranchiseAccess(req.user, req.params.franchiseId);
  const fr = await col('franchises').findOne({ _id: req.params.franchiseId });
  if (!fr) throw E.notFound('Franchise');
  const users = await col('users').find({ _id: { $in: (fr.staff || []).map((s) => s.userId) } });
  const active = Object.fromEntries(users.map((u) => [u._id, u.status]));
  res.json({ items: (fr.staff || []).map((s) => ({ ...s, accountStatus: active[s.userId] || 'missing' })) });
});

admin.delete('/franchises/:id/staff/:userId', {
  summary: 'Remove a staff member from a franchise (their access to the portal ends at once)', roles: ['admin'],
  params: Joi.object({ id: S.id.required(), userId: S.id.required() }), query: Joi.object({ reason: Joi.string().max(300).required() }),
}, async (req, res) => {
  const fr = await col('franchises').findOne({ _id: req.params.id });
  if (!fr) throw E.notFound('Franchise');
  if (!(fr.staff || []).some((s) => s.userId === req.params.userId)) throw E.notFound('Staff member');
  const staff = fr.staff.filter((s) => s.userId !== req.params.userId);
  const after = await col('franchises').findOneAndUpdate({ _id: fr._id }, { $set: { staff } });
  const u = await col('users').findOne({ _id: req.params.userId });
  if (u) await col('users').updateOne({ _id: u._id }, { $set: { franchiseIds: (u.franchiseIds || []).filter((x) => x !== fr._id) }, $inc: { tokenVersion: 1 } });
  await audit(req.user, 'franchise.staff.remove', 'franchise', fr._id, { before: fr.staff, after: staff, reason: req.query.reason });
  res.json(after);
});

/* ---------- Documents ---------- */
portal.get('/:franchiseId/documents', { summary: 'Franchise documents (agreements, contracts, insurance)', roles: FR_ROLES, params: frParam, query: Joi.object({ type: Joi.string().valid(...DOC_TYPES) }) }, async (req, res) => {
  assertFranchiseAccess(req.user, req.params.franchiseId);
  const f = { franchiseId: req.params.franchiseId, status: 'active' };
  if (req.query.type) f.type = req.query.type;
  if (!hasRole(req.user, 'franchise_owner', 'admin')) f.visibility = 'all_staff';
  res.json({ items: await col('franchise_documents').find(f, { sort: { createdAt: -1 } }) });
});

portal.post('/:franchiseId/documents', {
  summary: 'Add a document to the franchise file (owner or admin)', roles: ['franchise_owner', 'admin'], params: frParam,
  body: Joi.object({ title: Joi.string().max(200).required(), type: Joi.string().valid(...DOC_TYPES).required(), assetId: S.id.required(), visibility: Joi.string().valid('owners', 'all_staff').default('owners'), expiresOn: Joi.date().iso() }),
}, async (req, res) => {
  assertFranchiseAccess(req.user, req.params.franchiseId);
  const a = await col('media_assets').findOne({ _id: req.body.assetId });
  if (!a || !a.scan || a.scan.status !== 'clean') throw E.badRequest('Upload the file first; it must pass the virus scan');
  const doc = await col('franchise_documents').insertOne({ _id: newId(), franchiseId: req.params.franchiseId, ...req.body, status: 'active', uploadedBy: req.user._id, createdAt: now() });
  await audit(req.user, 'franchise.document.add', 'franchise', req.params.franchiseId, { after: doc });
  res.status(201).json(doc);
});

/* ---------- Commercial view ---------- */
portal.get('/:franchiseId/commercial', { summary: 'Sponsor campaigns that involve my team and their deliverables', roles: ['franchise_owner', 'admin'], params: frParam }, async (req, res) => {
  const { franchiseId } = req.params;
  assertFranchiseAccess(req.user, franchiseId);
  const campaigns = await col('campaigns').find({ $or: [{ 'deliverables.franchiseId': franchiseId }, { preferredFranchiseIds: franchiseId }] }, { sort: { startDate: 1 } });
  const items = campaigns.map((c) => {
    const mine = (c.deliverables || []).filter((d) => d.franchiseId === franchiseId);
    return {
      ...pick(c, ['_id', 'ref', 'title', 'category', 'status', 'startDate', 'endDate']),
      deliverables: mine.map((d) => pick(d, ['_id', 'type', 'description', 'dueDate', 'status'])),
      deliverablesDue: mine.filter((d) => !['approved', 'published', 'completed'].includes(d.status)).length,
    };
  });
  res.json({ items, activeCampaigns: items.filter((c) => ['accepted', 'confirmed', 'in_delivery'].includes(c.status)).length });
});

/* ---------- Duplicate check ---------- */
regAdmin.get('/:id/duplicates', { summary: 'Possible duplicates of a registration (same name and date of birth, email, mobile or guardian)', roles: ['admin'], params: S.idParam }, async (req, res) => {
  const r = await col('registrations').findOne({ _id: req.params.id });
  if (!r) throw E.notFound('Registration');
  const user = await col('users').findOne({ _id: r.userId });
  const or = [];
  if (r.profile.dateOfBirth) or.push({ 'profile.fullName': new RegExp(`^${r.profile.fullName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i'), 'profile.dateOfBirth': r.profile.dateOfBirth });
  if (r.profile.email) or.push({ 'profile.email': r.profile.email });
  if (r.guardian && r.guardian.mobile) or.push({ 'guardian.mobile': r.guardian.mobile });
  const sameMobileUsers = user && user.mobile ? await col('users').find({ mobile: user.mobile, _id: { $ne: user._id } }) : [];
  if (sameMobileUsers.length) or.push({ userId: { $in: sameMobileUsers.map((u) => u._id) } });
  const found = or.length ? await col('registrations').find({ _id: { $ne: r._id }, seasonId: r.seasonId, $or: or }) : [];
  const items = found.map((x) => {
    const reasons = [];
    if (x.profile.fullName.toLowerCase() === r.profile.fullName.toLowerCase() && String(x.profile.dateOfBirth) === String(r.profile.dateOfBirth)) reasons.push('same_name_and_dob');
    if (r.profile.email && x.profile.email === r.profile.email) reasons.push('same_email');
    if (r.guardian && x.guardian && r.guardian.mobile && x.guardian.mobile === r.guardian.mobile) reasons.push('same_guardian_mobile');
    if (sameMobileUsers.some((u) => u._id === x.userId)) reasons.push('same_mobile');
    return { registrationId: x._id, registrationNo: x.registrationNo || null, fullName: x.profile.fullName, application: x.status.application, reasons };
  });
  res.json({ registrationId: r._id, flags: r.duplicateFlags || [], resolution: r.duplicateResolution || null, candidates: items });
});

regAdmin.post('/:id/duplicates/resolve', {
  summary: 'Record the outcome of a duplicate check', roles: ['admin'], params: S.idParam,
  body: Joi.object({ decision: Joi.string().valid('not_duplicate', 'duplicate').required(), duplicateOfId: S.id.when('decision', { is: 'duplicate', then: Joi.required() }), reason: Joi.string().max(500).required() }),
}, async (req, res) => {
  const r = await col('registrations').findOne({ _id: req.params.id });
  if (!r) throw E.notFound('Registration');
  if (req.body.duplicateOfId && !(await col('registrations').findOne({ _id: req.body.duplicateOfId }))) throw E.badRequest('Unknown original registration');
  const resolution = { decision: req.body.decision, duplicateOfId: req.body.duplicateOfId || null, reason: req.body.reason, by: req.user._id, at: now() };
  const set = { duplicateResolution: resolution, duplicateFlags: [] };
  if (req.body.decision === 'duplicate') set['status.application'] = 'rejected_duplicate';
  else if (r.status.application === 'verification_pending' && !(r.isMinor && !(r.guardian && r.guardian.verified))) set['status.application'] = 'submitted';
  const after = await col('registrations').findOneAndUpdate({ _id: r._id }, { $set: set, $push: { history: { at: now(), field: 'duplicate_check', to: req.body.decision, by: req.user._id, reason: req.body.reason } } });
  await audit(req.user, 'registration.duplicate.resolve', 'registration', r._id, { before: { flags: r.duplicateFlags }, after: resolution, reason: req.body.reason });
  res.json(after);
});

module.exports = { routers: [portal.router, admin.router, regAdmin.router] };
