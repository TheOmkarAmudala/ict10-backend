'use strict';
const { col } = require('../db');
const { now } = require('./util');

/** Messaging adapter. Providers (SMS, email, WhatsApp, push) are mocked; in-app messages are stored. */
const providers = {
  sms: async () => ({ status: 'sent', provider: 'mock-sms' }),
  email: async () => ({ status: 'sent', provider: 'mock-email' }),
  whatsapp: async () => ({ status: 'sent', provider: 'mock-whatsapp' }),
  push: async () => ({ status: 'sent', provider: 'mock-push' }),
  in_app: async () => ({ status: 'delivered', provider: 'in-app' }),
};

function render(text, vars = {}) {
  return String(text || '').replace(/\{\{\s*(\w+)\s*\}\}/g, (_, k) => (vars[k] === undefined ? '' : String(vars[k])));
}

async function sendMessage({ userId, channel = 'in_app', subject, body, category = 'transactional', meta = {} }) {
  const result = await providers[channel]({ userId, subject, body });
  return col('messages').insertOne({
    userId, channel, subject, body, category, meta, status: result.status, provider: result.provider, read: false, createdAt: now(),
  });
}

module.exports = { sendMessage, render, providers };
