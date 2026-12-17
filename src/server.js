'use strict';
const config = require('./config');
const db = require('./db');
const { createApp } = require('./app');

async function main() {
  await db.connect(config.mongoUri);
  const app = createApp();
  const server = app.listen(config.port, () => {
    // eslint-disable-next-line no-console
    console.log(`ICL T10 API on http://localhost:${config.port}  (docs: /api/docs, store: ${db.getDb().kind})`);
  });
  const stop = async () => { server.close(); await db.disconnect(); process.exit(0); };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
}

main().catch((e) => { console.error(e); process.exit(1); }); // eslint-disable-line no-console
