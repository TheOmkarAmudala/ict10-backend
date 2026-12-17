'use strict';
const crypto = require('crypto');
const { col } = require('../db');
const { now, nextSeq } = require('./util');

/**
 * Tamper-evident audit log: every entry stores the hash of the previous entry,
 * so any edit or deletion breaks the chain (see GET /admin/audit-logs/verify).
 */
function hashEntry(e) {
  const payload = JSON.stringify({
    seq: e.seq, at: e.at instanceof Date ? e.at.toISOString() : e.at, actorId: e.actorId, actorRoles: e.actorRoles,
    action: e.action, entity: e.entity, entityId: e.entityId, before: e.before, after: e.after, reason: e.reason, prevHash: e.prevHash,
  });
  return crypto.createHash('sha256').update(payload).digest('hex');
}

let chain = Promise.resolve();

function audit(actor, action, entity, entityId, { before = null, after = null, reason = null } = {}) {
  // Serialise writes so the hash chain stays linear inside one process.
  chain = chain.catch(() => {}).then(async () => {
    const seq = await nextSeq('audit_log');
    const prev = seq > 1 ? await col('audit_logs').findOne({ seq: seq - 1 }) : null;
    const entry = {
      seq, at: now(), actorId: actor ? actor._id : null, actorRoles: actor ? actor.roles : ['system'],
      action, entity, entityId: entityId ?? null,
      before: before === null ? null : JSON.parse(JSON.stringify(before)),
      after: after === null ? null : JSON.parse(JSON.stringify(after)),
      reason, prevHash: prev ? prev.hash : null,
    };
    entry.hash = hashEntry(entry);
    await col('audit_logs').insertOne(entry);
    return entry;
  });
  return chain;
}

async function verifyChain() {
  const entries = await col('audit_logs').find({}, { sort: { seq: 1 } });
  let prevHash = null;
  for (const e of entries) {
    if (e.prevHash !== prevHash || hashEntry(e) !== e.hash) return { valid: false, brokenAtSeq: e.seq, checked: entries.length };
    prevHash = e.hash;
  }
  return { valid: true, checked: entries.length };
}

module.exports = { audit, verifyChain };
