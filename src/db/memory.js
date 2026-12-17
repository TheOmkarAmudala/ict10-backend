'use strict';
/**
 * In-memory MongoDB-compatible store used for local development and the test suite
 * when MONGO_URI is not set. It implements the subset of the collection API that the
 * application uses, with MongoDB query/update/aggregation semantics provided by mingo.
 */
const { Query, Aggregator, update: applyUpdate } = require('mingo');
const crypto = require('crypto');

/**
 * Deep copy that keeps Dates as Dates of this realm (structuredClone returns Dates from another
 * realm under test runners, which breaks date equality in queries).
 */
function clone(v) {
  if (v === null || typeof v !== 'object') return v;
  if (Object.prototype.toString.call(v) === '[object Date]') return new Date(v.getTime());
  if (Buffer.isBuffer(v)) return Buffer.from(v);
  if (Object.prototype.toString.call(v) === '[object RegExp]') return new RegExp(v.source, v.flags);
  if (Array.isArray(v)) return v.map(clone);
  const out = {};
  for (const [k, val] of Object.entries(v)) if (val !== undefined) out[k] = clone(val);
  return out;
}

function dupError(index) {
  const e = new Error(`E11000 duplicate key error index: ${index}`);
  e.code = 11000;
  return e;
}

function getPath(obj, path) {
  return path.split('.').reduce((o, k) => (o == null ? undefined : o[k]), obj);
}

function equalityFields(filter) {
  const out = {};
  for (const [k, v] of Object.entries(filter || {})) {
    if (k.startsWith('$')) continue;
    if (v !== null && typeof v === 'object' && !(v instanceof Date) && !Array.isArray(v) && Object.keys(v).some((x) => x.startsWith('$'))) continue;
    out[k] = v;
  }
  return out;
}

function setPath(obj, path, value) {
  const parts = path.split('.');
  let o = obj;
  for (let i = 0; i < parts.length - 1; i++) {
    if (o[parts[i]] == null || typeof o[parts[i]] !== 'object') o[parts[i]] = {};
    o = o[parts[i]];
  }
  o[parts[parts.length - 1]] = value;
}

class MemoryCollection {
  constructor(name) {
    this.name = name;
    this.docs = [];
    this.uniqueIndexes = [];
  }

  async createIndex(keys, opts = {}) {
    if (opts.unique) this.uniqueIndexes.push({ fields: Object.keys(keys), partial: opts.partialFilterExpression });
    return Object.keys(keys).join('_');
  }

  checkUnique(doc, ignore) {
    for (const idx of this.uniqueIndexes) {
      if (idx.partial && !new Query(idx.partial).test(doc)) continue;
      const vals = idx.fields.map((f) => JSON.stringify(getPath(doc, f) ?? null));
      const clash = this.docs.find((d) => d !== ignore && (!idx.partial || new Query(idx.partial).test(d)) &&
        idx.fields.every((f, i) => JSON.stringify(getPath(d, f) ?? null) === vals[i]));
      if (clash) throw dupError(idx.fields.join('_'));
    }
    if (doc._id !== undefined && this.docs.some((d) => d !== ignore && d._id === doc._id)) throw dupError('_id_');
  }

  async insertOne(doc) {
    const d = clone(doc);
    if (d._id === undefined) d._id = crypto.randomUUID();
    this.checkUnique(d);
    this.docs.push(d);
    return clone(d);
  }

  async insertMany(docs) {
    const out = [];
    for (const d of docs) out.push(await this.insertOne(d));
    return out;
  }

  _match(filter) {
    const q = new Query(filter || {});
    return this.docs.filter((d) => q.test(d));
  }

  async find(filter = {}, opts = {}) {
    let cursor = new Query(filter).find(this.docs, opts.projection);
    if (opts.sort) cursor = cursor.sort(opts.sort);
    if (opts.skip) cursor = cursor.skip(opts.skip);
    if (opts.limit) cursor = cursor.limit(opts.limit);
    return cursor.all().map(clone);
  }

  async findOne(filter = {}, opts = {}) {
    const r = await this.find(filter, { ...opts, limit: 1 });
    return r[0] || null;
  }

  async countDocuments(filter = {}) {
    return this._match(filter).length;
  }

  _apply(target, update, isInsert) {
    const { $setOnInsert, ...rest } = update;
    const candidate = clone(target);
    if (Object.keys(rest).length) applyUpdate(candidate, rest);
    if (isInsert && $setOnInsert) for (const [k, v] of Object.entries($setOnInsert)) setPath(candidate, k, clone(v));
    return candidate;
  }

  async findOneAndUpdate(filter, update, opts = {}) {
    let cursor = new Query(filter || {}).find(this.docs);
    if (opts.sort) cursor = cursor.sort(opts.sort);
    const target = cursor.all()[0];
    if (!target) {
      if (!opts.upsert) return null;
      const base = clone(equalityFields(filter));
      if (base._id === undefined) base._id = crypto.randomUUID();
      const created = this._apply(base, update, true);
      this.checkUnique(created);
      this.docs.push(created);
      return opts.returnDocument === 'before' ? null : clone(created);
    }
    const before = clone(target);
    const updated = this._apply(target, update, false);
    this.checkUnique(updated, target);
    Object.keys(target).forEach((k) => delete target[k]);
    Object.assign(target, updated);
    return opts.returnDocument === 'before' ? before : clone(target);
  }

  async updateOne(filter, update, opts = {}) {
    const exists = this._match(filter)[0];
    const r = await this.findOneAndUpdate(filter, update, opts);
    return { matchedCount: exists ? 1 : 0, modifiedCount: exists ? 1 : 0, upsertedCount: !exists && r ? 1 : 0 };
  }

  async updateMany(filter, update) {
    const targets = this._match(filter);
    for (const t of targets) {
      const updated = this._apply(t, update, false);
      Object.keys(t).forEach((k) => delete t[k]);
      Object.assign(t, updated);
    }
    return { matchedCount: targets.length, modifiedCount: targets.length };
  }

  async deleteOne(filter) {
    const t = this._match(filter)[0];
    if (!t) return { deletedCount: 0 };
    this.docs.splice(this.docs.indexOf(t), 1);
    return { deletedCount: 1 };
  }

  async deleteMany(filter = {}) {
    const ts = new Set(this._match(filter));
    const before = this.docs.length;
    this.docs = this.docs.filter((d) => !ts.has(d));
    return { deletedCount: before - this.docs.length };
  }

  async aggregate(pipeline) {
    return new Aggregator(pipeline).run(this.docs).map(clone);
  }
}

class MemoryDb {
  constructor() {
    this.collections = new Map();
    this.kind = 'memory';
  }
  collection(name) {
    if (!this.collections.has(name)) this.collections.set(name, new MemoryCollection(name));
    return this.collections.get(name);
  }
  async dropDatabase() {
    for (const c of this.collections.values()) c.docs = [];
  }
  async close() {}
}

module.exports = { MemoryDb };
