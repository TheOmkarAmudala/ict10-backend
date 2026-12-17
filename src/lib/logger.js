'use strict';
const config = require('../config');

/**
 * One-line JSON logs in production (easy to search on Render or any log service), readable lines in development, silent in tests.
 * Never log request bodies: they can hold OTPs, passwords and personal data.
 */
const LEVELS = { debug: 10, info: 20, warn: 30, error: 40 };
const min = LEVELS[process.env.LOG_LEVEL] || (config.isProd ? LEVELS.info : LEVELS.debug);

function serializeError(e) {
  if (!(e instanceof Error)) return e;
  return { name: e.name, message: e.message, code: e.code, stack: config.isProd ? undefined : e.stack };
}

function log(level, msg, fields = {}) {
  if (config.isTest && !process.env.LOG_IN_TESTS) return;
  if (LEVELS[level] < min) return;
  const f = { ...fields };
  if (f.err) f.err = serializeError(f.err);
  if (config.isProd) {
    process.stdout.write(`${JSON.stringify({ level, time: new Date().toISOString(), msg, ...f })}\n`);
  } else {
    const extra = Object.keys(f).length ? ` ${JSON.stringify(f)}` : '';
    process.stdout.write(`${level.toUpperCase().padEnd(5)} ${msg}${extra}\n`);
  }
}

const logger = {
  debug: (m, f) => log('debug', m, f), info: (m, f) => log('info', m, f), warn: (m, f) => log('warn', m, f), error: (m, f) => log('error', m, f),
};

/** Access log: one entry per request when the response finishes, with the request id, the signed-in user and the time taken. */
function requestLogger(req, res, next) {
  const start = process.hrtime.bigint();
  res.on('finish', () => {
    const ms = Number(process.hrtime.bigint() - start) / 1e6;
    const level = res.statusCode >= 500 ? 'error' : res.statusCode >= 400 ? 'warn' : 'info';
    log(level, `${req.method} ${req.originalUrl.split('?')[0]} ${res.statusCode}`, {
      requestId: req.id, status: res.statusCode, ms: Math.round(ms * 10) / 10, userId: req.user ? req.user._id : undefined, ip: req.ip,
    });
  });
  next();
}

module.exports = { logger, requestLogger, serializeError };
