'use strict';
const config = require('../config');
const { MemoryDb } = require('./memory');
const { MongoDb } = require('./mongo');

let db = null;

const INDEXES = [
  ['users', { mobile: 1 }, { unique: true, partialFilterExpression: { mobile: { $type: 'string' } } }],
  ['users', { email: 1 }, { unique: true, partialFilterExpression: { email: { $type: 'string' } } }],
  ['registrations', { userId: 1, seasonId: 1 }, { unique: true }],
  ['geo_states', { code: 1 }, { unique: true }],
  ['geo_districts', { code: 1 }, { unique: true }],
  ['geo_hubs', { code: 1 }, { unique: true }],
  ['franchises', { code: 1 }, { unique: true }],
  ['seasons', { code: 1 }, { unique: true }],
  ['products', { sku: 1 }, { unique: true }],
  ['gateway_events', { eventId: 1 }, { unique: true }],
  ['idempotency_keys', { scope: 1, key: 1 }, { unique: true }],
  ['news', { slug: 1 }, { unique: true }],
  ['notification_templates', { key: 1 }, { unique: true }],
  ['policies', { key: 1, version: 1 }, { unique: true }],
  ['brand_accounts', { legalName: 1 }, { unique: true }],
  ['ball_events', { fixtureId: 1, seq: 1 }, { unique: true }],
  ['team_sheets', { fixtureId: 1, franchiseId: 1 }, { unique: true }],
  ['shortlists', { userId: 1, creatorId: 1 }, { unique: true }],
  // Unique keys that upserts rely on, so two concurrent requests cannot create duplicates.
  ['partner_keys', { keyHash: 1 }, { unique: true }],
  ['match_reports', { fixtureId: 1 }, { unique: true }],
  ['official_profiles', { userId: 1 }, { unique: true }],
  ['official_fees', { seasonId: 1, role: 1, stage: 1 }, { unique: true }],
  ['learning_progress', { userId: 1, moduleId: 1 }, { unique: true }],
  ['media_collections', { slug: 1 }, { unique: true }],
  ['audience_segments', { name: 1 }, { unique: true }],
  ['device_tokens', { tokenHash: 1, userId: 1 }, { unique: true }],
  ['settlements', { settlementId: 1 }, { unique: true }],
  // Query indexes for the hot read paths.
  ['fixtures', { seasonId: 1, startTime: 1 }, {}],
  ['fixtures', { 'officials.userId': 1 }, {}],
  ['registrations', { seasonId: 1, status: 1 }, {}],
  ['registrations', { 'allocation.franchiseId': 1 }, {}],
  ['orders', { userId: 1, createdAt: -1 }, {}],
  ['messages', { userId: 1, channel: 1, read: 1 }, {}],
  ['messages', { createdAt: -1 }, {}],
  ['audit_logs', { seq: 1 }, { unique: true }],
  ['audit_logs', { entity: 1, entityId: 1, seq: -1 }, {}],
  ['media_assets', { status: 1, visibility: 1, publishedAt: -1 }, {}],
  ['media_assets', { storageKey: 1 }, {}],
  ['media_usages', { assetId: 1, usedOn: -1 }, {}],
  ['cases', { status: 1, createdAt: 1 }, {}],
  ['case_hearings', { caseId: 1, scheduledAt: 1 }, {}],
  ['case_hearings', { convenorId: 1, scheduledAt: 1 }, {}],
  ['disciplinary_actions', { subjectType: 1, subjectId: 1, status: 1 }, {}],
  ['benefit_holds', { benefitId: 1, status: 1, expiresAt: 1 }, {}],
  ['scheduled_announcements', { status: 1, sendAt: 1 }, {}],
  ['support_tickets', { userId: 1, createdAt: -1 }, {}],
  ['disputes', { orderId: 1 }, {}],
  ['official_bank_details', { userId: 1, status: 1 }, {}],
  ['analytics_events', { name: 1, occurredAt: -1 }, {}],
  // Expired one-time codes are removed by MongoDB automatically (the code still checks expiry itself).
  ['otp_codes', { expiresAt: 1 }, { expireAfterSeconds: 3600 }],
  ['mfa_challenges', { expiresAt: 1 }, { expireAfterSeconds: 3600 }],
  ['email_codes', { expiresAt: 1 }, { expireAfterSeconds: 86400 }],
];

async function connect(uri = config.mongoUri) {
  if (db) return db;
  db = uri ? await MongoDb.connect(uri, config.dbName) : new MemoryDb();
  for (const [name, keys, opts] of INDEXES) await db.collection(name).createIndex(keys, opts);
  return db;
}

function col(name) {
  if (!db) throw new Error('Database not connected');
  return db.collection(name);
}

async function disconnect() {
  if (db) await db.close();
  db = null;
}

function getDb() { return db; }

module.exports = { connect, col, disconnect, getDb, INDEXES };
