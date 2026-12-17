'use strict';
const express = require('express');
const crypto = require('crypto');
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

const MAX_BYTES = 25 * 1024 * 1024;
const ASSET_TYPES = ['match_footage', 'highlight', 'reel', 'photo', 'interview', 'sponsor_creative', 'logo', 'press_kit', 'graphic', 'thumbnail', 'document'];
const ALLOWED_MIME = ['image/jpeg', 'image/png', 'image/webp', 'video/mp4', 'video/quicktime', 'application/pdf', 'text/plain'];
const FLOW = {
  uploaded: ['tagged'], tagged: ['in_edit', 'in_review'], in_edit: ['in_review'], in_review: ['approved', 'in_edit'],
  approved: ['published', 'in_edit'], published: ['archived'], archived: ['published'], taken_down: [],
};

function canSee(user, a) {
  if (a.status === 'published' && a.visibility === 'public') return true;
  if (!user) return false;
  if (isAdmin(user) || hasRole(user, 'media')) return true;
  if (a.uploadedBy === user._id) return true;
  if (!['published', 'approved'].includes(a.status)) return false;
  if (a.visibility === 'franchise') return (a.franchiseIds || []).some((f) => (user.franchiseIds || []).includes(f));
  if (a.visibility === 'brand') return !!a.brandId && (user.brandIds || []).includes(a.brandId);
  return false;
}

async function loadVisible(id, user) {
  const a = await col('media_assets').findOne({ _id: id });
  if (!a || !canSee(user, a)) throw E.notFound('Asset');
  return a;
}

r.post('/uploads', {
  summary: 'Start an upload: creates the asset record and returns a signed upload URL',
  description: 'Then PUT the raw bytes to `uploadUrl` with the same Content-Type. Files are virus-scanned on arrival and stay private until tagged, reviewed and published.',
  auth: true,
  body: Joi.object({
    fileName: Joi.string().max(200).required(), contentType: Joi.string().valid(...ALLOWED_MIME).required(), sizeBytes: Joi.number().integer().min(1).max(MAX_BYTES).required(),
    type: Joi.string().valid(...ASSET_TYPES).default('document'), title: Joi.string().max(200),
  }),
}, async (req, res) => {
  const staff = isAdmin(req.user) || hasRole(req.user, 'media');
  if (!staff && req.body.type !== 'document') throw E.forbidden('Only the media team uploads library content; other users can upload documents');
  const key = `${new Date().getUTCFullYear()}/${newId()}`;
  const doc = await col('media_assets').insertOne({
    _id: newId(), storageKey: key, ...req.body, title: req.body.title || req.body.fileName, status: 'awaiting_upload', visibility: 'internal',
    franchiseIds: [], playerIds: [], tags: [], uploadedBy: req.user._id, createdAt: now(),
  });
  res.status(201).json({ asset: doc, upload: storage.signedUrl(key, 'put') });
});

const fileParams = Joi.object({ key: Joi.string().max(200).required() });
const sigQuery = Joi.object({ action: Joi.string().valid('get', 'put').required(), expires: Joi.number().integer().required(), sig: Joi.string().hex().length(64).required() });

r.put('/files/:key(*)', {
  summary: 'Upload file bytes to a signed URL', params: fileParams, query: sigQuery,
  description: 'Body is the raw file (not JSON). The URL comes from POST /media/uploads and expires.',
  requestBody: { content: { 'application/octet-stream': { schema: { type: 'string', format: 'binary' } } } },
}, express.raw({ type: () => true, limit: MAX_BYTES }), async (req, res) => {
  const { key } = req.params;
  if (req.query.action !== 'put') throw E.forbidden('This link is not an upload link');
  const v = storage.verify(key, req.query.expires, 'put', req.query.sig);
  if (v !== 'ok') throw E.forbidden(v === 'expired' ? 'Upload link has expired' : 'Invalid signature');
  const a = await col('media_assets').findOne({ storageKey: key });
  if (!a || a.status !== 'awaiting_upload') throw E.conflict('Nothing is waiting for this upload');
  const buf = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
  if (!buf.length) throw E.badRequest('Empty file');
  if (buf.length > a.sizeBytes) throw E.badRequest('File is larger than declared');
  if (req.get('content-type') !== a.contentType) throw E.badRequest(`Content-Type must be ${a.contentType}`);
  const scan = await storage.virusScan(buf);
  await col('file_blobs').insertOne({ _id: key, data: buf.toString('base64'), contentType: a.contentType, size: buf.length });
  const status = scan.status === 'clean' ? 'uploaded' : 'quarantined';
  const sha256 = crypto.createHash('sha256').update(buf).digest('hex');
  const after = await col('media_assets').findOneAndUpdate({ _id: a._id }, { $set: { status, scan, sha256, sizeBytes: buf.length, uploadedAt: now() } });
  res.json(pick(after, ['_id', 'status', 'scan', 'sha256', 'sizeBytes']));
});

r.get('/files/:key(*)', {
  summary: 'Download a file through a signed URL', params: fileParams, query: sigQuery,
  responses: { 200: { description: 'File bytes', content: { 'application/octet-stream': { schema: { type: 'string', format: 'binary' } } } } },
}, async (req, res) => {
  const { key } = req.params;
  if (req.query.action !== 'get') throw E.forbidden('This link is not a download link');
  const v = storage.verify(key, req.query.expires, 'get', req.query.sig);
  if (v !== 'ok') throw E.forbidden(v === 'expired' ? 'Download link has expired' : 'Invalid signature');
  const blob = await col('file_blobs').findOne({ _id: key });
  if (!blob) throw E.notFound('File');
  res.set('Content-Disposition', 'attachment').type(blob.contentType).send(Buffer.from(blob.data, 'base64'));
});

r.get('/public', { summary: 'Public gallery: published public assets', query: Joi.object({ type: Joi.string().valid(...ASSET_TYPES), seasonId: S.id, fixtureId: S.id, franchiseId: S.id, ...S.paging }) }, async (req, res) => {
  const q = req.query; const f = { status: 'published', visibility: 'public' };
  for (const k of ['type', 'seasonId', 'fixtureId']) if (q[k]) f[k] = q[k];
  if (q.franchiseId) f.franchiseIds = q.franchiseId;
  const p = await paginate(col('media_assets'), f, q, { publishedAt: -1 });
  p.items = p.items.map((a) => pick(a, ['_id', 'title', 'type', 'seasonId', 'fixtureId', 'franchiseIds', 'tags', 'language', 'publishedAt', 'thumbnailAssetId']));
  res.json(p);
});

r.get('/assets', {
  summary: 'Library listing scoped to my access (media/admin: all; franchise: own team; brand: licensed to the brand)', auth: true,
  query: Joi.object({ status: Joi.string(), type: Joi.string().valid(...ASSET_TYPES), brandId: S.id, campaignId: S.id, franchiseId: S.id, ...S.paging }),
}, async (req, res) => {
  const q = req.query; const u = req.user; const f = {};
  for (const k of ['status', 'type', 'brandId', 'campaignId']) if (q[k]) f[k] = q[k];
  if (q.franchiseId) f.franchiseIds = q.franchiseId;
  if (!(isAdmin(u) || hasRole(u, 'media'))) {
    f.$or = [
      { status: 'published', visibility: 'public' }, { uploadedBy: u._id },
      { status: { $in: ['approved', 'published'] }, visibility: 'franchise', franchiseIds: { $in: u.franchiseIds || [] } },
      { status: { $in: ['approved', 'published'] }, visibility: 'brand', brandId: { $in: u.brandIds || [] } },
    ];
  }
  res.json(await paginate(col('media_assets'), f, q));
});

r.get('/assets/:id', { summary: 'Asset details and licence', auth: true, params: S.idParam }, async (req, res) => {
  res.json(await loadVisible(req.params.id, req.user));
});

r.patch('/assets/:id', {
  summary: 'Tag an asset and set its rights (media team)', roles: ['media', 'admin'], params: S.idParam,
  body: Joi.object({
    title: Joi.string().max(200), type: Joi.string().valid(...ASSET_TYPES), seasonId: S.id, fixtureId: S.id, franchiseIds: Joi.array().items(S.id), playerIds: Joi.array().items(S.id),
    brandId: S.id.allow(null), campaignId: S.id.allow(null), creatorId: S.id, photographer: Joi.string().max(120), language: Joi.string().max(30), tags: Joi.array().items(Joi.string().max(40)).max(30),
    visibility: Joi.string().valid('public', 'franchise', 'brand', 'internal'), editorUserId: S.id,
    rights: Joi.object({ licence: Joi.string().max(200).required(), territory: Joi.string().max(100).required(), platforms: Joi.array().items(Joi.string()).min(1).required(), expiresAt: Joi.date().iso().allow(null).required(), permittedEdits: Joi.string().max(300), releasesObtained: Joi.boolean().required() }),
  }).min(1),
}, async (req, res) => {
  const before = await col('media_assets').findOne({ _id: req.params.id });
  if (!before) throw E.notFound('Asset');
  if (['taken_down', 'awaiting_upload', 'quarantined'].includes(before.status)) throw E.conflict(`Asset is ${before.status}`);
  const after = await col('media_assets').findOneAndUpdate({ _id: before._id }, { $set: { ...req.body, ...(before.status === 'uploaded' ? { status: 'tagged' } : {}), updatedAt: now() } });
  await audit(req.user, 'media.tag', 'media_asset', before._id, { before: pick(before, Object.keys(req.body)), after: pick(after, Object.keys(req.body)) });
  res.json(after);
});

r.post('/assets/:id/transition', {
  summary: 'Move an asset through edit, review, approval, publishing and archive', roles: ['media', 'admin'], params: S.idParam,
  body: Joi.object({ to: Joi.string().valid('in_edit', 'in_review', 'approved', 'published', 'archived').required(), note: Joi.string().max(1000) }),
}, async (req, res) => {
  const a = await col('media_assets').findOne({ _id: req.params.id });
  if (!a) throw E.notFound('Asset');
  if (!(FLOW[a.status] || []).includes(req.body.to)) throw E.conflict(`Asset cannot move from ${a.status} to ${req.body.to}`);
  if (req.body.to === 'approved' && a.lastSubmittedBy === req.user._id && !hasRole(req.user, 'super_admin')) throw E.forbidden('A different reviewer must approve');
  if (req.body.to === 'published') {
    if (!a.rights) throw E.unprocessable('Set the licence and rights before publishing');
    if (a.rights.expiresAt && new Date(a.rights.expiresAt) < new Date()) throw E.unprocessable('Rights have expired');
    if (a.visibility === 'public' && (a.playerIds || []).length) {
      if (!a.rights.releasesObtained) throw E.unprocessable('Player releases are needed before publishing publicly');
      const minors = await col('registrations').find({ _id: { $in: a.playerIds }, isMinor: true });
      const noConsent = minors.filter((m) => !(m.consents && m.consents.mediaRelease && m.guardian && m.guardian.verified));
      if (noConsent.length) throw E.unprocessable('Some tagged players are minors without verified guardian media consent', noConsent.map((m) => m._id));
    }
  }
  const set = { status: req.body.to, updatedAt: now() };
  if (req.body.to === 'in_review') set.lastSubmittedBy = req.user._id;
  if (req.body.to === 'published') set.publishedAt = now();
  const after = await col('media_assets').findOneAndUpdate({ _id: a._id }, { $set: set, $push: { workflow: { at: now(), by: req.user._id, from: a.status, to: req.body.to, note: req.body.note || null } } });
  await audit(req.user, 'media.transition', 'media_asset', a._id, { before: a.status, after: req.body.to });
  res.json(after);
});

r.post('/assets/:id/download', {
  summary: 'Get a short-lived download link after accepting the licence (logged)', auth: true, params: S.idParam,
  body: Joi.object({ acceptLicence: Joi.boolean().valid(true).required(), purpose: Joi.string().max(300) }),
}, async (req, res) => {
  const a = await loadVisible(req.params.id, req.user);
  if (!['approved', 'published', 'uploaded', 'tagged'].includes(a.status) || !a.storageKey) throw E.conflict('This asset is not available for download');
  const staff = isAdmin(req.user) || hasRole(req.user, 'media') || a.uploadedBy === req.user._id;
  if (!staff && a.rights && a.rights.expiresAt && new Date(a.rights.expiresAt) < new Date()) throw E.forbidden('The licence for this asset has expired');
  await col('media_downloads').insertOne({ _id: newId(), assetId: a._id, userId: req.user._id, purpose: req.body.purpose || null, licence: a.rights || null, at: now(), ip: req.ip });
  res.json({ ...storage.signedUrl(a.storageKey, 'get'), licence: a.rights || null });
});

r.post('/assets/:id/takedown', {
  summary: 'Take an asset down (rights complaint, consent withdrawn, error)', roles: ['admin'], params: S.idParam,
  body: Joi.object({ reason: Joi.string().max(500).required() }),
}, async (req, res) => {
  const a = await col('media_assets').findOne({ _id: req.params.id });
  if (!a) throw E.notFound('Asset');
  const after = await col('media_assets').findOneAndUpdate({ _id: a._id }, { $set: { status: 'taken_down', visibility: 'internal', takedown: { reason: req.body.reason, by: req.user._id, at: now() } } });
  await audit(req.user, 'media.takedown', 'media_asset', a._id, { before: a.status, reason: req.body.reason });
  res.json(after);
});

admin.get('/rights-expiring', { summary: 'Assets whose licence expires soon', roles: ['admin', 'media'], query: Joi.object({ days: Joi.number().integer().min(1).max(365).default(30) }) }, async (req, res) => {
  const until = new Date(Date.now() + req.query.days * 86400000);
  res.json({ items: await col('media_assets').find({ 'rights.expiresAt': { $ne: null, $lte: until }, status: { $in: ['approved', 'published'] } }, { sort: { 'rights.expiresAt': 1 } }) });
});

admin.get('/downloads', { summary: 'Download log', roles: ['admin'], query: Joi.object({ assetId: S.id, ...S.paging }) }, async (req, res) => {
  const f = req.query.assetId ? { assetId: req.query.assetId } : {};
  res.json(await paginate(col('media_downloads'), f, req.query, { at: -1 }));
});

module.exports = { routers: [r.router, admin.router] };
