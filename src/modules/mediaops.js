'use strict';
const Joi = require('joi');
const { col } = require('../db');
const { createRouter } = require('../lib/registry');
const { now, newId, paginate, pick } = require('../lib/util');
const S = require('../lib/schemas');
const E = require('../lib/errors');
const { audit } = require('../lib/audit');
const { isAdmin, hasRole } = require('../lib/auth');
const storage = require('../services/storage');

const r = createRouter('/media', 'Media Library');
const admin = createRouter('/admin/media', 'Media Library');

const RENDITIONS = ['thumbnail', 'web', 'hd', 'social_square', 'social_story', 'social_landscape', 'print'];
const EDITABLE = ['uploaded', 'tagged', 'in_edit'];
const MAX_VERSIONS = 20;
const isStaff = (u) => isAdmin(u) || hasRole(u, 'media');
const fileFields = ['storageKey', 'fileName', 'contentType', 'sizeBytes', 'sha256', 'scan'];

/** Same visibility rule as the library listing (media.js canSee). */
function canSee(user, a) {
  if (a.status === 'published' && a.visibility === 'public') return true;
  if (!user) return false;
  if (isStaff(user) || a.uploadedBy === user._id) return true;
  if (!['published', 'approved'].includes(a.status)) return false;
  if (a.visibility === 'franchise') return (a.franchiseIds || []).some((f) => (user.franchiseIds || []).includes(f));
  if (a.visibility === 'brand') return !!a.brandId && (user.brandIds || []).includes(a.brandId);
  return false;
}

async function loadAsset(id) {
  const a = await col('media_assets').findOne({ _id: id });
  if (!a) throw E.notFound('Asset');
  return a;
}

/** A freshly uploaded, virus-clean file record that will be folded into another asset. */
async function loadSourceFile(fileAssetId, user, targetId) {
  const f = await col('media_assets').findOne({ _id: fileAssetId });
  if (!f || f._id === targetId) throw E.badRequest('Unknown file upload');
  if (f.uploadedBy !== user._id && !isStaff(user)) throw E.badRequest('Unknown file upload');
  if (f.status !== 'uploaded' || !f.scan || f.scan.status !== 'clean') throw E.unprocessable('The file must be fully uploaded and virus-scanned clean');
  if (f.mergedInto) throw E.conflict('This file has already been used');
  return f;
}

/* ---------------- Versions ---------------- */
r.post('/assets/:id/versions', {
  summary: 'Replace an asset\'s file with a new version (earlier versions are kept)',
  description: 'Upload the new file with POST /media/uploads first, then pass its asset id here. Allowed while the asset is uploaded, tagged or in edit; approved or published assets must go back to edit first, so the new file is reviewed again.',
  roles: ['media', 'admin'], params: S.idParam,
  body: Joi.object({ fileAssetId: S.id.required(), note: Joi.string().max(500) }),
}, async (req, res) => {
  const a = await loadAsset(req.params.id);
  if (!EDITABLE.includes(a.status)) throw E.conflict(`Move the asset back to edit before replacing its file (it is ${a.status})`);
  if ((a.versions || []).length >= MAX_VERSIONS) throw E.unprocessable(`An asset keeps at most ${MAX_VERSIONS} versions`);
  const f = await loadSourceFile(req.body.fileAssetId, req.user, a._id);
  if (f.sha256 && f.sha256 === a.sha256) throw E.conflict('This file is identical to the current version');
  const current = a.version || 1;
  const previous = { version: current, ...pick(a, fileFields), archivedAt: now() };
  const set = { ...pick(f, fileFields), version: current + 1, updatedAt: now() };
  const after = await col('media_assets').findOneAndUpdate({ _id: a._id }, { $set: set, $push: { versions: previous, workflow: { at: now(), by: req.user._id, from: a.status, to: a.status, note: req.body.note || `New file version ${current + 1}` } } });
  await col('media_assets').updateOne({ _id: f._id }, { $set: { status: 'merged', mergedInto: a._id } });
  await audit(req.user, 'media.version', 'media_asset', a._id, { before: { version: current, sha256: a.sha256 }, after: { version: current + 1, sha256: f.sha256 } });
  res.status(201).json(pick(after, ['_id', 'version', 'sha256', 'sizeBytes', 'contentType', 'fileName', 'status']));
});

r.get('/assets/:id/versions', { summary: 'File versions of an asset', roles: ['media', 'admin'], params: S.idParam }, async (req, res) => {
  const a = await loadAsset(req.params.id);
  res.json({ current: { version: a.version || 1, ...pick(a, ['fileName', 'contentType', 'sizeBytes', 'sha256']) }, previous: (a.versions || []).map((v) => pick(v, ['version', 'fileName', 'contentType', 'sizeBytes', 'sha256', 'archivedAt'])).reverse() });
});

r.post('/assets/:id/versions/:version/restore', {
  summary: 'Make an earlier version current again (the current file is kept as a version)', roles: ['media', 'admin'],
  params: Joi.object({ id: S.id.required(), version: Joi.number().integer().min(1).required() }),
}, async (req, res) => {
  const a = await loadAsset(req.params.id);
  if (!EDITABLE.includes(a.status)) throw E.conflict(`Move the asset back to edit before restoring a version (it is ${a.status})`);
  const old = (a.versions || []).find((v) => v.version === req.params.version);
  if (!old) throw E.notFound('Version');
  const current = a.version || 1;
  const versions = (a.versions || []).filter((v) => v.version !== old.version).concat({ version: current, ...pick(a, fileFields), archivedAt: now() });
  const after = await col('media_assets').findOneAndUpdate({ _id: a._id }, { $set: { ...pick(old, fileFields), version: current + 1, restoredFrom: old.version, versions, updatedAt: now() } });
  await audit(req.user, 'media.version.restore', 'media_asset', a._id, { before: current, after: old.version });
  res.json(pick(after, ['_id', 'version', 'restoredFrom', 'sha256', 'fileName']));
});

/* ---------------- Renditions ---------------- */
r.put('/assets/:id/renditions/:kind', {
  summary: 'Attach a rendition (thumbnail, web, HD, social crops) to an asset',
  description: 'Upload the rendition with POST /media/uploads, then pass its asset id. Replacing a rendition keeps only the newest one.',
  roles: ['media', 'admin'],
  params: Joi.object({ id: S.id.required(), kind: Joi.string().valid(...RENDITIONS).required() }),
  body: Joi.object({ fileAssetId: S.id.required(), width: Joi.number().integer().min(1).max(10000), height: Joi.number().integer().min(1).max(10000), durationSeconds: Joi.number().min(0).max(86400) }),
}, async (req, res) => {
  const a = await loadAsset(req.params.id);
  if (['taken_down', 'awaiting_upload', 'quarantined'].includes(a.status)) throw E.conflict(`Asset is ${a.status}`);
  const f = await loadSourceFile(req.body.fileAssetId, req.user, a._id);
  if (req.params.kind === 'thumbnail' && !f.contentType.startsWith('image/')) throw E.unprocessable('A thumbnail must be an image');
  const rendition = { kind: req.params.kind, ...pick(f, ['storageKey', 'contentType', 'sizeBytes', 'sha256']), ...pick(req.body, ['width', 'height', 'durationSeconds']), createdBy: req.user._id, createdAt: now() };
  const renditions = (a.renditions || []).filter((x) => x.kind !== req.params.kind).concat(rendition);
  await col('media_assets').updateOne({ _id: a._id }, { $set: { renditions, updatedAt: now() } });
  await col('media_assets').updateOne({ _id: f._id }, { $set: { status: 'merged', mergedInto: a._id } });
  res.json({ assetId: a._id, renditions: renditions.map((x) => pick(x, ['kind', 'contentType', 'sizeBytes', 'width', 'height', 'durationSeconds'])) });
});

r.get('/assets/:id/renditions', {
  summary: 'Renditions of an asset with short-lived links',
  description: 'Anyone who can see the asset can get its renditions. Links expire like download links; full-resolution downloads still go through POST /media/assets/{id}/download so the licence is accepted and logged.',
  optionalAuth: true, params: S.idParam,
}, async (req, res) => {
  const a = await col('media_assets').findOne({ _id: req.params.id });
  if (!a || !canSee(req.user, a)) throw E.notFound('Asset');
  res.json({ assetId: a._id, items: (a.renditions || []).map((x) => ({ ...pick(x, ['kind', 'contentType', 'sizeBytes', 'width', 'height', 'durationSeconds']), ...storage.signedUrl(x.storageKey, 'get') })) });
});

r.delete('/assets/:id/renditions/:kind', {
  summary: 'Remove a rendition', roles: ['media', 'admin'],
  params: Joi.object({ id: S.id.required(), kind: Joi.string().valid(...RENDITIONS).required() }),
}, async (req, res) => {
  const a = await loadAsset(req.params.id);
  const renditions = (a.renditions || []).filter((x) => x.kind !== req.params.kind);
  if (renditions.length === (a.renditions || []).length) throw E.notFound('Rendition');
  await col('media_assets').updateOne({ _id: a._id }, { $set: { renditions, updatedAt: now() } });
  res.status(204).end();
});

/* ---------------- Collections (albums) ---------------- */
const slugify = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 80);

admin.post('/collections', {
  summary: 'Create a collection (album) of assets, for example a match gallery', roles: ['media', 'admin'],
  body: Joi.object({ title: Joi.string().max(200).required(), description: Joi.string().max(2000), seasonId: S.id, fixtureId: S.id, coverAssetId: S.id, assetIds: Joi.array().items(S.id).max(500).unique().default([]) }),
}, async (req, res) => {
  const slug = slugify(req.body.title);
  if (!slug) throw E.badRequest('Title needs letters or numbers');
  if (await col('media_collections').findOne({ slug })) throw E.conflict('A collection with this title already exists');
  const ids = req.body.assetIds;
  if (ids.length && (await col('media_assets').countDocuments({ _id: { $in: ids } })) !== ids.length) throw E.badRequest('Some assets do not exist');
  const doc = await col('media_collections').insertOne({ _id: newId(), slug, ...req.body, status: 'draft', createdBy: req.user._id, createdAt: now() });
  res.status(201).json(doc);
});

admin.patch('/collections/:id', {
  summary: 'Edit, add or remove assets, publish or unpublish a collection',
  description: 'Publishing needs every asset in it to be published publicly; the public view only ever shows assets that still are.',
  roles: ['media', 'admin'], params: S.idParam,
  body: Joi.object({ title: Joi.string().max(200), description: Joi.string().max(2000), coverAssetId: S.id.allow(null), add: Joi.array().items(S.id).max(500), remove: Joi.array().items(S.id).max(500), status: Joi.string().valid('draft', 'published') }).min(1),
}, async (req, res) => {
  const c = await col('media_collections').findOne({ _id: req.params.id });
  if (!c) throw E.notFound('Collection');
  const b = req.body;
  let ids = c.assetIds || [];
  if (b.add && b.add.length) {
    if ((await col('media_assets').countDocuments({ _id: { $in: b.add } })) !== new Set(b.add).size) throw E.badRequest('Some assets do not exist');
    ids = [...new Set([...ids, ...b.add])];
  }
  if (b.remove) ids = ids.filter((x) => !b.remove.includes(x));
  if (ids.length > 500) throw E.unprocessable('A collection holds at most 500 assets');
  const set = { ...pick(b, ['title', 'description', 'coverAssetId', 'status']), assetIds: ids, updatedAt: now() };
  if (b.status === 'published') {
    if (!ids.length) throw E.unprocessable('Add assets before publishing');
    const ok = await col('media_assets').countDocuments({ _id: { $in: ids }, status: 'published', visibility: 'public' });
    if (ok !== ids.length) throw E.unprocessable(`${ids.length - ok} asset(s) in this collection are not published publicly`);
    if (!c.publishedAt) set.publishedAt = now();
  }
  const after = await col('media_collections').findOneAndUpdate({ _id: c._id }, { $set: set });
  await audit(req.user, 'media.collection.update', 'media_collection', c._id, { before: pick(c, ['status']), after: pick(after, ['status']) });
  res.json(after);
});

admin.get('/collections', { summary: 'All collections, including drafts', roles: ['media', 'admin'], query: Joi.object({ status: Joi.string().valid('draft', 'published'), ...S.paging }) }, async (req, res) => {
  const f = req.query.status ? { status: req.query.status } : {};
  res.json(await paginate(col('media_collections'), f, req.query, { createdAt: -1 }));
});

r.get('/collections', { summary: 'Published collections (public galleries)', query: Joi.object({ seasonId: S.id, fixtureId: S.id, ...S.paging }) }, async (req, res) => {
  const f = { status: 'published' };
  for (const k of ['seasonId', 'fixtureId']) if (req.query[k]) f[k] = req.query[k];
  const p = await paginate(col('media_collections'), f, req.query, { publishedAt: -1 });
  p.items = p.items.map((c) => ({ ...pick(c, ['_id', 'slug', 'title', 'description', 'seasonId', 'fixtureId', 'coverAssetId', 'publishedAt']), assetCount: (c.assetIds || []).length }));
  res.json(p);
});

r.get('/collections/:slug', { summary: 'A published collection with its public assets', params: Joi.object({ slug: Joi.string().max(100).required() }) }, async (req, res) => {
  const c = await col('media_collections').findOne({ slug: req.params.slug, status: 'published' });
  if (!c) throw E.notFound('Collection');
  const assets = await col('media_assets').find({ _id: { $in: c.assetIds || [] }, status: 'published', visibility: 'public' });
  const byId = new Map(assets.map((a) => [a._id, a]));
  const items = (c.assetIds || []).filter((id) => byId.has(id)).map((id) => pick(byId.get(id), ['_id', 'title', 'type', 'tags', 'publishedAt']));
  res.json({ ...pick(c, ['_id', 'slug', 'title', 'description', 'seasonId', 'fixtureId', 'coverAssetId', 'publishedAt']), items });
});

/* ---------------- Usage register (where licensed media was used) ---------------- */
r.post('/assets/:id/usages', {
  summary: 'Record where an asset was used (post, ad, broadcast), for rights reporting',
  description: 'Anyone who can see the asset can log a use. Uses after the licence expiry, or on a platform the licence does not cover, are flagged.',
  auth: true, params: S.idParam,
  body: Joi.object({ platform: Joi.string().max(60).required(), url: Joi.string().uri({ scheme: ['https', 'http'] }).max(500), usedOn: Joi.date().iso().required(), brandId: S.id, campaignId: S.id, note: Joi.string().max(500) }),
}, async (req, res) => {
  const a = await col('media_assets').findOne({ _id: req.params.id });
  if (!a || !canSee(req.user, a)) throw E.notFound('Asset');
  if (req.body.brandId && !isStaff(req.user) && !(req.user.brandIds || []).includes(req.body.brandId)) throw E.forbidden('You can only log uses for your own brand');
  const flags = [];
  const rights = a.rights;
  if (!rights) flags.push('no_licence');
  else {
    if (rights.expiresAt && new Date(req.body.usedOn) > new Date(rights.expiresAt)) flags.push('after_expiry');
    if (rights.platforms && !rights.platforms.map((p) => p.toLowerCase()).includes(req.body.platform.toLowerCase()) && !rights.platforms.map((p) => p.toLowerCase()).includes('all')) flags.push('platform_not_licensed');
  }
  const doc = await col('media_usages').insertOne({ _id: newId(), assetId: a._id, ...req.body, usedOn: new Date(req.body.usedOn), flags, loggedBy: req.user._id, createdAt: now() });
  res.status(201).json(doc);
});

admin.get('/usages', {
  summary: 'Usage register with rights flags', roles: ['media', 'admin'],
  query: Joi.object({ assetId: S.id, brandId: S.id, flagged: Joi.boolean(), ...S.paging }),
}, async (req, res) => {
  const q = req.query; const f = {};
  if (q.assetId) f.assetId = q.assetId;
  if (q.brandId) f.brandId = q.brandId;
  if (q.flagged === true) f['flags.0'] = { $exists: true };
  if (q.flagged === false) f.flags = { $size: 0 };
  res.json(await paginate(col('media_usages'), f, q, { usedOn: -1 }));
});

module.exports = { routers: [r.router, admin.router], canSee, RENDITIONS };
