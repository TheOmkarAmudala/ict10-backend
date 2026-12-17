'use strict';
const crypto = require('crypto');
const { col } = require('../db');
const { unauthorized, forbidden, tooMany } = require('./errors');
const { now } = require('./util');

/** Partner API keys look like `icl_<prefix>_<secret>`; only a SHA-256 of the whole key is stored. */
const hashKey = (key) => crypto.createHash('sha256').update(key).digest('hex');
const SCOPES = ['fixtures', 'scores', 'standings', 'players'];
const PER_MINUTE = 120;
const windows = new Map();

function generateKey() {
  const prefix = crypto.randomBytes(4).toString('hex');
  const secret = crypto.randomBytes(24).toString('base64url');
  return { prefix, key: `icl_${prefix}_${secret}` };
}

/** Express middleware: checks X-API-Key, its scope, expiry and a per-key rate limit. */
function apiKeyAuth(scope) {
  return async (req, res, next) => {
    try {
      const key = req.get('X-API-Key');
      if (!key || !/^icl_[0-9a-f]{8}_[\w-]{20,}$/.test(key)) throw unauthorized('Send a partner API key in the X-API-Key header');
      const rec = await col('partner_keys').findOne({ keyHash: hashKey(key) });
      if (!rec || rec.status !== 'active') throw unauthorized('Unknown or revoked API key');
      if (rec.expiresAt && new Date(rec.expiresAt) < new Date()) throw unauthorized('API key has expired');
      if (scope && !rec.scopes.includes(scope)) throw forbidden(`This key does not have the ${scope} scope`);
      const minute = Math.floor(Date.now() / 60000);
      const w = windows.get(rec._id);
      const count = w && w.minute === minute ? w.count + 1 : 1;
      windows.set(rec._id, { minute, count });
      const limit = rec.ratePerMinute || PER_MINUTE;
      res.set('RateLimit', `limit=${limit}, remaining=${Math.max(0, limit - count)}, reset=${60 - (Math.floor(Date.now() / 1000) % 60)}`);
      if (count > limit) throw tooMany('Rate limit for this API key reached; try again next minute');
      await col('partner_keys').updateOne({ _id: rec._id }, { $set: { lastUsedAt: now() }, $inc: { requestCount: 1 } });
      req.partner = { keyId: rec._id, name: rec.name, scopes: rec.scopes };
      next();
    } catch (e) { next(e); }
  };
}

module.exports = { hashKey, generateKey, apiKeyAuth, SCOPES, PER_MINUTE, windows };
