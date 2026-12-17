'use strict';
const crypto = require('crypto');
const { col } = require('../db');

const newId = () => crypto.randomUUID();
const now = () => new Date();

async function nextSeq(name) {
  const doc = await col('counters').findOneAndUpdate({ _id: name }, { $inc: { seq: 1 } }, { upsert: true, returnDocument: 'after' });
  return doc.seq;
}

/** Human-readable reference such as ICL-S26-000123. */
async function nextRef(prefix, name = prefix, width = 6) {
  const n = await nextSeq(name);
  return `${prefix}-${String(n).padStart(width, '0')}`;
}

function pick(obj, keys) {
  const out = {};
  for (const k of keys) if (obj && obj[k] !== undefined) out[k] = obj[k];
  return out;
}

function omit(obj, keys) {
  const out = { ...obj };
  for (const k of keys) delete out[k];
  return out;
}

async function paginate(collection, filter, query = {}, sort = { createdAt: -1 }) {
  const page = Math.max(1, Number(query.page) || 1);
  const limit = Math.min(100, Math.max(1, Number(query.limit) || 20));
  const [items, total] = await Promise.all([
    collection.find(filter, { sort, skip: (page - 1) * limit, limit }),
    collection.countDocuments(filter),
  ]);
  return { items, page, limit, total };
}

function ageOn(dob, date = new Date()) {
  const d = new Date(dob);
  let age = date.getFullYear() - d.getFullYear();
  const m = date.getMonth() - d.getMonth();
  if (m < 0 || (m === 0 && date.getDate() < d.getDate())) age--;
  return age;
}

const rupees = (paise) => Math.round(paise) / 100;

function toCsv(rows, columns) {
  const esc = (v) => {
    if (v === null || v === undefined) return '';
    let s = v instanceof Date ? v.toISOString() : String(v);
    if (/^[=+\-@]/.test(s)) s = `'${s}`; // guard against spreadsheet formula injection
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return [columns.join(','), ...rows.map((r) => columns.map((c) => esc(r[c])).join(','))].join('\n');
}

module.exports = { newId, now, nextSeq, nextRef, pick, omit, paginate, ageOn, rupees, toCsv };
