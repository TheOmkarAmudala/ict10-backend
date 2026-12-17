'use strict';
require('dotenv').config({ quiet: true });

const env = process.env.NODE_ENV || 'development';
const isProd = env === 'production';

const config = {
  env,
  isProd,
  isTest: env === 'test',
  port: Number(process.env.PORT) || 4000,
  // Empty MONGO_URI => built-in in-memory store (development and tests only).
  mongoUri: process.env.MONGO_URI || '',
  dbName: process.env.MONGO_DB || 'iclt10',
  jwtSecret: process.env.JWT_SECRET || 'dev-only-jwt-secret-change-me',
  jwtExpiresIn: process.env.JWT_EXPIRES_IN || '12h',
  gateway: {
    keyId: process.env.PAYMENT_GATEWAY_KEY_ID || 'mock_key_id',
    keySecret: process.env.PAYMENT_GATEWAY_KEY_SECRET || 'dev-gateway-key-secret',
    webhookSecret: process.env.PAYMENT_WEBHOOK_SECRET || 'dev-webhook-secret',
  },
  mediaSigningSecret: process.env.MEDIA_SIGNING_SECRET || 'dev-media-signing-secret',
  // Encrypts sensitive fields at rest (officials' bank account numbers). AES-256-GCM, key derived with SHA-256.
  dataEncryptionKey: process.env.DATA_ENCRYPTION_KEY || 'dev-data-encryption-key',
  mediaUrlTtlSeconds: Number(process.env.MEDIA_URL_TTL_SECONDS) || 900,
  otp: {
    ttlSeconds: 300,
    maxAttempts: 5,
    maxRequestsPerHour: Number(process.env.OTP_MAX_PER_HOUR) || 5,
    // OTP is returned in the API response only outside production, so the flow can be tested without an SMS provider.
    exposeInResponse: !isProd,
  },
  // Refunds at or above this amount (in paise) need a second admin's approval (maker-checker).
  refundApprovalThresholdPaise: Number(process.env.REFUND_APPROVAL_THRESHOLD_PAISE) || 500000,
  rateLimit: {
    windowMs: 15 * 60 * 1000,
    max: Number(process.env.RATE_LIMIT_MAX) || (env === 'test' ? 100000 : 600),
  },
  // Empty or "*" => any website may call the API (handy while the frontend is being built).
  // Set a comma-separated list of origins to lock it down, e.g. https://iclt10.in,https://admin.iclt10.in
  corsOrigins: (process.env.CORS_ORIGINS || '').split(',').map((o) => o.trim()).filter((o) => o && o !== '*'),
};

if (isProd) {
  const defaults = ['jwtSecret', 'mediaSigningSecret', 'dataEncryptionKey'];
  for (const k of defaults) {
    if (String(config[k]).startsWith('dev-')) throw new Error(`Set a real secret for ${k} in production`);
  }
  if (config.gateway.keySecret.startsWith('dev-') || config.gateway.webhookSecret.startsWith('dev-')) {
    throw new Error('Set PAYMENT_GATEWAY_KEY_SECRET and PAYMENT_WEBHOOK_SECRET in production');
  }
  if (!config.mongoUri) throw new Error('MONGO_URI is required in production');
}

module.exports = config;
