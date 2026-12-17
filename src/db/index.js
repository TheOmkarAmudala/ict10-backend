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

module.exports = { connect, col, disconnect, getDb };
