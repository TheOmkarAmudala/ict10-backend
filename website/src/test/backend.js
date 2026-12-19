// Starts the real ICT10 backend (in-memory store) inside the test process.
import { createRequire } from 'node:module';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

export const root = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
export const available = existsSync(resolve(root, 'node_modules/express')) && existsSync(resolve(root, 'src/app.js'));
const require = createRequire(import.meta.url);

export async function startBackend() {
  const db = require(resolve(root, 'src/db'));
  const { createApp } = require(resolve(root, 'src/app'));
  await db.connect();
  let server;
  await new Promise((ok) => { server = createApp().listen(0, '127.0.0.1', ok); });
  return {
    base: `http://127.0.0.1:${server.address().port}`,
    stop: async () => { await new Promise((ok) => server.close(ok)); await db.disconnect(); },
  };
}

/** Signs gateway callbacks with the backend's own development secrets, as the payment gateway would. */
export function gatewaySigner() {
  const gw = require(resolve(root, 'src/services/gateway.js'));
  return { checkout: gw.checkoutSignature, webhook: gw.webhookSignature };
}
