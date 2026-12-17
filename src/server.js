'use strict';
const config = require('./config');
const db = require('./db');
const { createApp } = require('./app');
const { logger } = require('./lib/logger');

const SHUTDOWN_GRACE_MS = Number(process.env.SHUTDOWN_GRACE_MS) || 10000;

async function main() {
  await db.connect(config.mongoUri);
  const app = createApp();
  const server = app.listen(config.port, () => {
    logger.info(`ICL T10 API listening on port ${config.port}`, { env: config.env, store: db.getDb().kind, docs: '/api/docs' });
  });
  // Keep-alive slightly longer than common load balancer idle timeouts, so connections are not cut mid-request.
  server.keepAliveTimeout = 65000;
  server.headersTimeout = 66000;

  let stopping = false;
  const stop = (signal) => {
    if (stopping) return;
    stopping = true;
    logger.info('Shutting down: no new connections, finishing requests in flight', { signal });
    const force = setTimeout(() => { logger.warn('Forcing shutdown after grace period'); process.exit(1); }, SHUTDOWN_GRACE_MS);
    force.unref();
    server.close(async (err) => {
      try { await db.disconnect(); } catch (e) { logger.error('Error closing the database', { err: e }); }
      process.exit(err ? 1 : 0);
    });
    if (typeof server.closeIdleConnections === 'function') server.closeIdleConnections();
  };
  process.on('SIGINT', () => stop('SIGINT'));
  process.on('SIGTERM', () => stop('SIGTERM'));
  process.on('unhandledRejection', (reason) => logger.error('Unhandled promise rejection', { err: reason }));
  process.on('uncaughtException', (err) => { logger.error('Uncaught exception, shutting down', { err }); stop('uncaughtException'); });
}

main().catch((e) => { logger.error('Failed to start', { err: e }); process.exit(1); });
