'use strict';
const crypto = require('crypto');
const config = require('../config');

/** Field-level encryption for sensitive values kept in the database (AES-256-GCM). */
const key = () => crypto.createHash('sha256').update(`ict10-field:${config.dataEncryptionKey}`).digest();

function encrypt(plain) {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', key(), iv);
  const data = Buffer.concat([c.update(String(plain), 'utf8'), c.final()]);
  return `v1:${iv.toString('base64url')}:${c.getAuthTag().toString('base64url')}:${data.toString('base64url')}`;
}

function decrypt(token) {
  const [v, iv, tag, data] = String(token).split(':');
  if (v !== 'v1' || !iv || !tag || data === undefined) throw new Error('Unknown ciphertext format');
  const d = crypto.createDecipheriv('aes-256-gcm', key(), Buffer.from(iv, 'base64url'));
  d.setAuthTag(Buffer.from(tag, 'base64url'));
  return Buffer.concat([d.update(Buffer.from(data, 'base64url')), d.final()]).toString('utf8');
}

const mask = (s, keep = 4) => (s ? `${'X'.repeat(Math.max(0, String(s).length - keep))}${String(s).slice(-keep)}` : null);

module.exports = { encrypt, decrypt, mask };
