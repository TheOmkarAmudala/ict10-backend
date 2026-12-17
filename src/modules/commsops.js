'use strict';
const crypto = require('crypto');
const Joi = require('joi');
const { col } = require('../db');
const config = require('../config');
const { createRouter } = require('../lib/registry');
const { now, newId, paginate, pick } = require('../lib/util');
const S = require('../lib/schemas');
const E = require('../lib/errors');
const { audit } = require('../lib/audit');
const { sendMessage, render, providers } = require('../lib/notify');
const { resolveRecipients, CHANNELS, CATEGORIES } = require('./comms');
const { safeEqual } = require('../services/gateway');

const notif = createRouter('/notifications', 'Notifications & Support');
const support = createRouter('/support', 'Notifications & Support');
const admin = createRouter('/admin', 'Admin: Content & Communication');

const UNSUB_TOPICS = ['marketing', 'match_alerts', 'whatsapp'];
const MAX_DEVICES = 10;
const audienceSchema = Joi.object({ roles: Joi.array().items(Joi.string()).max(12), seasonId: S.id, franchiseId: S.id, favouriteFranchiseId: S.id }).min(1);

/* ---------------- Push devices ---------------- */
notif.post('/devices', {
  summary: 'Register this device for push notifications',
  description: 'Registering the same token again refreshes it. A token moves to the newest account that registers it, so a shared phone never gets someone else\'s alerts. Up to 10 devices per account; the oldest is dropped.',
  auth: true,
  body: Joi.object({ token: Joi.string().min(20).max(4096).required(), platform: Joi.string().valid('android', 'ios', 'web').required(), appVersion: Joi.string().max(30), locale: Joi.string().valid('en', 'te') }),
}, async (req, res) => {
  const tokenHash = crypto.createHash('sha256').update(req.body.token).digest('hex');
  await col('device_tokens').deleteMany({ tokenHash, userId: { $ne: req.user._id } });
  const doc = await col('device_tokens').findOneAndUpdate(
    { tokenHash, userId: req.user._id },
    { $set: { ...req.body, lastSeenAt: now() }, $setOnInsert: { _id: newId(), userId: req.user._id, tokenHash, createdAt: now() } },
    { upsert: true },
  );
  const mine = await col('device_tokens').find({ userId: req.user._id }, { sort: { lastSeenAt: -1 } });
  if (mine.length > MAX_DEVICES) await col('device_tokens').deleteMany({ _id: { $in: mine.slice(MAX_DEVICES).map((d) => d._id) } });
  res.status(201).json(pick(doc, ['_id', 'platform', 'appVersion', 'locale', 'createdAt', 'lastSeenAt']));
});

notif.get('/devices', { summary: 'My registered devices (tokens are never returned)', auth: true }, async (req, res) => {
  const items = await col('device_tokens').find({ userId: req.user._id }, { sort: { lastSeenAt: -1 } });
  res.json({ items: items.map((d) => pick(d, ['_id', 'platform', 'appVersion', 'locale', 'createdAt', 'lastSeenAt'])) });
});

notif.delete('/devices/:id', { summary: 'Stop push notifications to a device (for example on sign-out)', auth: true, params: S.idParam }, async (req, res) => {
  const r = await col('device_tokens').deleteOne({ _id: req.params.id, userId: req.user._id });
  if (!r.deletedCount) throw E.notFound('Device');
  res.status(204).end();
});

/* ---------------- One-click unsubscribe ---------------- */
const unsubSig = (userId, topic) => crypto.createHmac('sha256', config.jwtSecret).update(`unsubscribe:${userId}:${topic}`).digest('base64url');

notif.get('/unsubscribe-link', {
  summary: 'A signed one-click unsubscribe link for a topic, for the footer of marketing emails and messages', auth: true,
  query: Joi.object({ topic: Joi.string().valid(...UNSUB_TOPICS).required() }),
}, async (req, res) => {
  const { topic } = req.query;
  res.json({ topic, uid: req.user._id, sig: unsubSig(req.user._id, topic), url: `/api/v1/notifications/unsubscribe?uid=${req.user._id}&topic=${topic}&sig=${unsubSig(req.user._id, topic)}` });
});

notif.post('/unsubscribe', {
  summary: 'Unsubscribe from a topic with a signed link (no sign-in needed)',
  description: 'Works without signing in, so a recipient can opt out from any email. The signature ties the link to one account and one topic. Recorded as a consent change.',
  body: Joi.object({ uid: S.id.required(), topic: Joi.string().valid(...UNSUB_TOPICS).required(), sig: Joi.string().max(100).required() }),
}, async (req, res) => {
  const { uid, topic, sig } = req.body;
  if (!safeEqual(unsubSig(uid, topic), sig)) throw E.forbidden('This unsubscribe link is not valid');
  const u = await col('users').findOne({ _id: uid });
  if (!u) throw E.notFound('Account');
  const field = topic === 'match_alerts' ? 'matchAlerts' : topic;
  await col('users').updateOne({ _id: uid }, { $set: { [`preferences.${field}`]: false } });
  await col('consent_records').insertOne({ _id: newId(), userId: uid, type: topic, granted: false, grantedBy: 'unsubscribe_link', at: now(), ip: req.ip });
  res.json({ topic, unsubscribed: true });
});

/* ---------------- Delivery log ---------------- */
admin.get('/messages', {
  summary: 'Message delivery log across channels (support and audit)', roles: ['admin'],
  query: Joi.object({ userId: S.id, channel: Joi.string().valid(...CHANNELS), category: Joi.string().valid(...CATEGORIES), status: Joi.string().valid('sent', 'delivered', 'failed'), templateKey: Joi.string().max(80), from: Joi.date().iso(), to: Joi.date().iso(), ...S.paging }),
}, async (req, res) => {
  const q = req.query; const f = {};
  for (const k of ['userId', 'channel', 'category', 'status']) if (q[k]) f[k] = q[k];
  if (q.templateKey) f['meta.templateKey'] = q.templateKey;
  if (q.from || q.to) f.createdAt = { ...(q.from ? { $gte: q.from } : {}), ...(q.to ? { $lte: q.to } : {}) };
  res.json(await paginate(col('messages'), f, q, { createdAt: -1 }));
});

admin.get('/messages/summary', {
  summary: 'Delivery counts by channel and status for a period', roles: ['admin'],
  query: Joi.object({ from: Joi.date().iso(), to: Joi.date().iso() }),
}, async (req, res) => {
  const f = {};
  if (req.query.from || req.query.to) f.createdAt = { ...(req.query.from ? { $gte: req.query.from } : {}), ...(req.query.to ? { $lte: req.query.to } : {}) };
  const rows = await col('messages').find(f);
  const byChannel = {};
  for (const m of rows) {
    byChannel[m.channel] = byChannel[m.channel] || { total: 0, sent: 0, delivered: 0, failed: 0 };
    byChannel[m.channel].total++;
    if (byChannel[m.channel][m.status] !== undefined) byChannel[m.channel][m.status]++;
  }
  res.json({ total: rows.length, byChannel });
});

admin.post('/messages/:id/retry', { summary: 'Resend a message that failed to deliver', roles: ['admin'], params: S.idParam }, async (req, res) => {
  const m = await col('messages').findOne({ _id: req.params.id });
  if (!m) throw E.notFound('Message');
  if (m.status !== 'failed') throw E.conflict('Only failed messages can be resent');
  if ((m.attempts || 1) >= 5) throw E.unprocessable('This message has already been tried 5 times');
  const result = await providers[m.channel]({ userId: m.userId, subject: m.subject, body: m.body });
  const after = await col('messages').findOneAndUpdate({ _id: m._id }, { $set: { status: result.status, provider: result.provider, retriedAt: now(), attempts: (m.attempts || 1) + 1 } });
  await audit(req.user, 'message.retry', 'message', m._id, { before: 'failed', after: result.status });
  res.json(after);
});

/* ---------------- Ticket rating and SLA ---------------- */
support.post('/tickets/:id/rating', {
  summary: 'Rate how a closed ticket was handled (once)', auth: true, params: S.idParam,
  body: Joi.object({ score: Joi.number().integer().min(1).max(5).required(), comment: Joi.string().max(1000) }),
}, async (req, res) => {
  const t = await col('support_tickets').findOne({ _id: req.params.id, userId: req.user._id });
  if (!t) throw E.notFound('Ticket');
  if (t.status !== 'closed') throw E.conflict('A ticket can be rated once it is closed');
  if (t.rating) throw E.conflict('This ticket has already been rated');
  const after = await col('support_tickets').findOneAndUpdate({ _id: t._id }, { $set: { rating: { ...req.body, at: now() } } });
  res.json(pick(after, ['_id', 'ref', 'status', 'rating']));
});

admin.get('/support/report', {
  summary: 'Support performance: first-response time, open backlog, ratings', roles: ['admin'],
  query: Joi.object({ from: Joi.date().iso(), to: Joi.date().iso(), slaHours: Joi.number().integer().min(1).max(168).default(24) }),
}, async (req, res) => {
  const f = {};
  if (req.query.from || req.query.to) f.createdAt = { ...(req.query.from ? { $gte: req.query.from } : {}), ...(req.query.to ? { $lte: req.query.to } : {}) };
  const tickets = await col('support_tickets').find(f);
  const slaMs = req.query.slaHours * 3600000;
  const firstResponse = []; let breached = 0;
  const byCategory = {}; const ratings = [];
  for (const t of tickets) {
    byCategory[t.category] = (byCategory[t.category] || 0) + 1;
    const reply = (t.messages || []).find((m) => m.staff);
    const created = new Date(t.createdAt).getTime();
    if (reply) {
      const ms = new Date(reply.at).getTime() - created;
      firstResponse.push(ms);
      if (ms > slaMs) breached++;
    } else if (t.status !== 'closed' && Date.now() - created > slaMs) breached++;
    if (t.rating) ratings.push(t.rating.score);
  }
  const avg = (xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);
  res.json({
    total: tickets.length,
    open: tickets.filter((t) => t.status !== 'closed').length,
    byCategory,
    avgFirstResponseMinutes: firstResponse.length ? Math.round(avg(firstResponse) / 60000) : null,
    slaHours: req.query.slaHours,
    slaBreached: breached,
    avgRating: ratings.length ? Math.round(avg(ratings) * 100) / 100 : null,
    ratedCount: ratings.length,
  });
});

/* ---------------- Audience segments and scheduled announcements ---------------- */
admin.post('/segments', {
  summary: 'Save an audience segment to reuse for announcements', roles: ['admin'],
  body: Joi.object({ name: Joi.string().max(120).required(), description: Joi.string().max(500), audience: audienceSchema.required() }),
}, async (req, res) => {
  if (await col('audience_segments').findOne({ name: req.body.name })) throw E.conflict('A segment with this name already exists');
  const doc = await col('audience_segments').insertOne({ _id: newId(), ...req.body, createdBy: req.user._id, createdAt: now() });
  res.status(201).json(doc);
});

admin.get('/segments', { summary: 'Saved audience segments', roles: ['admin'] }, async (req, res) => {
  res.json({ items: await col('audience_segments').find({}, { sort: { name: 1 } }) });
});

admin.get('/segments/:id/preview', {
  summary: 'How many people a template would reach in a segment, after opt-outs and the minors rule', roles: ['admin'], params: S.idParam,
  query: Joi.object({ templateKey: Joi.string().required() }),
}, async (req, res) => {
  const seg = await col('audience_segments').findOne({ _id: req.params.id });
  if (!seg) throw E.notFound('Segment');
  const t = await col('notification_templates').findOne({ key: req.query.templateKey });
  if (!t) throw E.notFound('Template');
  const { recipients, skipped } = await resolveRecipients(t, seg.audience);
  res.json({ segmentId: seg._id, templateKey: t.key, channel: t.channel, category: t.category, recipients: recipients.length, skipped });
});

admin.delete('/segments/:id', { summary: 'Delete a segment that no pending send uses', roles: ['admin'], params: S.idParam }, async (req, res) => {
  if (await col('scheduled_announcements').findOne({ segmentId: req.params.id, status: 'scheduled' })) throw E.conflict('A scheduled announcement still uses this segment');
  const r = await col('audience_segments').deleteOne({ _id: req.params.id });
  if (!r.deletedCount) throw E.notFound('Segment');
  res.status(204).end();
});

admin.post('/scheduled-announcements', {
  summary: 'Schedule an announcement to a segment', roles: ['admin'],
  description: 'Marketing sends can only be scheduled between 9 AM and 9 PM India time. The audience is worked out when it is sent, so opt-outs made in between are respected.',
  body: Joi.object({ templateKey: Joi.string().required(), segmentId: S.id.required(), sendAt: Joi.date().iso().required(), vars: Joi.object().pattern(Joi.string(), Joi.alternatives(Joi.string(), Joi.number())).default({}) }),
}, async (req, res) => {
  const t = await col('notification_templates').findOne({ key: req.body.templateKey });
  if (!t) throw E.notFound('Template');
  if (!(await col('audience_segments').findOne({ _id: req.body.segmentId }))) throw E.badRequest('Unknown segment');
  const at = new Date(req.body.sendAt);
  if (at.getTime() < Date.now() + 60000) throw E.badRequest('sendAt must be at least a minute from now');
  const istHour = new Date(at.getTime() + 5.5 * 3600000).getUTCHours();
  if (t.category === 'marketing' && (istHour < 9 || istHour >= 21)) throw E.unprocessable('Marketing messages can only go out between 9 AM and 9 PM India time');
  const doc = await col('scheduled_announcements').insertOne({ _id: newId(), ...req.body, sendAt: at, status: 'scheduled', createdBy: req.user._id, createdAt: now() });
  await audit(req.user, 'announcement.schedule', 'scheduled_announcement', doc._id, { after: pick(doc, ['templateKey', 'segmentId', 'sendAt']) });
  res.status(201).json(doc);
});

admin.get('/scheduled-announcements', {
  summary: 'Scheduled, sent and cancelled announcements', roles: ['admin'],
  query: Joi.object({ status: Joi.string().valid('scheduled', 'sent', 'cancelled', 'failed'), ...S.paging }),
}, async (req, res) => {
  const f = req.query.status ? { status: req.query.status } : {};
  res.json(await paginate(col('scheduled_announcements'), f, req.query, { sendAt: 1 }));
});

admin.post('/scheduled-announcements/:id/cancel', { summary: 'Cancel a scheduled announcement before it goes out', roles: ['admin'], params: S.idParam }, async (req, res) => {
  const after = await col('scheduled_announcements').findOneAndUpdate({ _id: req.params.id, status: 'scheduled' }, { $set: { status: 'cancelled', cancelledBy: req.user._id, cancelledAt: now() } });
  if (!after) {
    if (await col('scheduled_announcements').findOne({ _id: req.params.id })) throw E.conflict('Only a scheduled announcement can be cancelled');
    throw E.notFound('Scheduled announcement');
  }
  await audit(req.user, 'announcement.cancel', 'scheduled_announcement', after._id, {});
  res.json(after);
});

/** Sends every scheduled announcement that is due. Claims each one first so two runners never send it twice. */
async function runDue(at = new Date()) {
  const due = await col('scheduled_announcements').find({ status: 'scheduled', sendAt: { $lte: at } }, { sort: { sendAt: 1 } });
  const results = [];
  for (const d of due) {
    const claimed = await col('scheduled_announcements').findOneAndUpdate({ _id: d._id, status: 'scheduled' }, { $set: { status: 'sending', startedAt: now() } });
    if (!claimed) continue;
    const t = await col('notification_templates').findOne({ key: d.templateKey });
    const seg = await col('audience_segments').findOne({ _id: d.segmentId });
    if (!t || !seg) {
      await col('scheduled_announcements').updateOne({ _id: d._id }, { $set: { status: 'failed', error: !t ? 'Template no longer exists' : 'Segment no longer exists' } });
      results.push({ _id: d._id, status: 'failed' });
      continue;
    }
    const { recipients, skipped } = await resolveRecipients(t, seg.audience);
    for (const u of recipients) await sendMessage({ userId: u._id, channel: t.channel, subject: render(t.subject, d.vars), body: render(t.body, d.vars), category: t.category, meta: { templateKey: t.key, scheduledId: d._id } });
    await col('scheduled_announcements').updateOne({ _id: d._id }, { $set: { status: 'sent', sentAt: now(), recipients: recipients.length, skipped } });
    results.push({ _id: d._id, status: 'sent', recipients: recipients.length, skipped });
  }
  return results;
}

admin.post('/scheduled-announcements/run-due', {
  summary: 'Send every announcement that is due (called by the scheduler every minute; safe to call twice)', roles: ['admin'],
}, async (req, res) => {
  res.json({ processed: await runDue() });
});

module.exports = { routers: [notif.router, support.router, admin.router], runDue, unsubSig };
