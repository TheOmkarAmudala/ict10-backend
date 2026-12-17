'use strict';
const crypto = require('crypto');
const { MongoClient } = require('mongodb');

const withId = (d) => (d._id === undefined ? { _id: crypto.randomUUID(), ...d } : { ...d });

/** Upserts get a string UUID _id, matching the rest of the data model, unless the update sets one. */
function withUpsertId(update, opts) {
  if (!opts || !opts.upsert) return update;
  const soi = update.$setOnInsert || {};
  if (soi._id !== undefined || (update.$set && update.$set._id !== undefined)) return update;
  return { ...update, $setOnInsert: { _id: crypto.randomUUID(), ...soi } };
}

/** Thin adapter so the MongoDB driver exposes the same promise-returning API as the in-memory store. */
class MongoCollection {
  constructor(c) { this.c = c; }
  createIndex(keys, opts) { return this.c.createIndex(keys, opts); }
  async insertOne(doc) { const d = withId(doc); await this.c.insertOne(d); return d; }
  async insertMany(docs) { const ds = docs.map(withId); if (ds.length) await this.c.insertMany(ds); return ds; }
  find(filter = {}, opts = {}) { return this.c.find(filter, opts).toArray(); }
  findOne(filter = {}, opts = {}) { return this.c.findOne(filter, opts); }
  countDocuments(filter = {}) { return this.c.countDocuments(filter); }
  findOneAndUpdate(filter, update, opts = {}) {
    return this.c.findOneAndUpdate(filter, withUpsertId(update, opts), { returnDocument: 'after', ...opts });
  }
  updateOne(filter, update, opts) { return this.c.updateOne(filter, withUpsertId(update, opts), opts); }
  updateMany(filter, update) { return this.c.updateMany(filter, update); }
  deleteOne(filter) { return this.c.deleteOne(filter); }
  deleteMany(filter) { return this.c.deleteMany(filter); }
  aggregate(pipeline) { return this.c.aggregate(pipeline).toArray(); }
}

class MongoDb {
  constructor(client, dbName) {
    this.client = client;
    this.db = client.db(dbName);
    this.kind = 'mongodb';
    this.cache = new Map();
  }
  static async connect(uri, dbName) {
    const client = new MongoClient(uri);
    await client.connect();
    return new MongoDb(client, dbName);
  }
  collection(name) {
    if (!this.cache.has(name)) this.cache.set(name, new MongoCollection(this.db.collection(name)));
    return this.cache.get(name);
  }
  dropDatabase() { return this.db.dropDatabase(); }
  close() { return this.client.close(); }
}

module.exports = { MongoDb };
