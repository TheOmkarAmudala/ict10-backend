'use strict';
const crypto = require('crypto');
const config = require('../config');
const { safeEqual } = require('./gateway');

/** Object storage adapter (S3-compatible in production). URLs are HMAC-signed and expire. */
function sign(key, expires, action) {
  return crypto.createHmac('sha256', config.mediaSigningSecret).update(`${action}:${key}:${expires}`).digest('hex');
}

function signedUrl(key, action = 'get', ttl = config.mediaUrlTtlSeconds) {
  const expires = Math.floor(Date.now() / 1000) + ttl;
  return { url: `/api/v1/media/files/${encodeURIComponent(key)}?action=${action}&expires=${expires}&sig=${sign(key, expires, action)}`, expiresAt: new Date(expires * 1000) };
}

function verify(key, expires, action, sig) {
  if (Number(expires) < Math.floor(Date.now() / 1000)) return 'expired';
  return safeEqual(sign(key, expires, action), sig || '') ? 'ok' : 'invalid';
}

async function virusScan() { return { status: 'clean', engine: 'mock-scanner' }; }

module.exports = { signedUrl, verify, virusScan };
