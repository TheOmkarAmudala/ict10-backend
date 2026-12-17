// @vitest-environment node
// Runs the real ICT10 backend (in-memory store) and sends every API in the spec the way the app
// builds it: generated sample body, remembered ids, demo super admin token. No call may crash
// the server (5xx) or fail to answer. Skipped when the backend's node_modules are not installed.
import { createRequire } from 'node:module';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { listOperations, apiPrefix } from '../lib/spec.js';
import { sampleFor } from '../lib/example.js';
import { resourceForField, resourceForPath } from '../lib/ids.js';
import { buildHeaders, buildUrl, sendRequest } from '../lib/request.js';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const available = existsSync(resolve(root, 'node_modules/express')) && existsSync(resolve(root, 'src/app.js'));
const require = createRequire(import.meta.url);

let server; let base; let spec; let token;
const ids = {};

function keep(resource, obj) {
  if (resource && obj && typeof obj._id === 'string') ids[resource] = [{ id: obj._id, label: '' }, ...(ids[resource] || [])];
}

async function call(method, path, body, auth = token) {
  const headers = { 'Content-Type': 'application/json', Accept: 'application/json' };
  if (auth) headers.Authorization = `Bearer ${auth}`;
  return sendRequest({ method, url: `${base}/api/v1${path}`, headers, body: body ? JSON.stringify(body) : undefined });
}

describe.skipIf(!available)('every API against the real backend', () => {
  beforeAll(async () => {
    const db = require(resolve(root, 'src/db'));
    const { createApp } = require(resolve(root, 'src/app'));
    await db.connect();
    const app = createApp();
    await new Promise((ok) => { server = app.listen(0, '127.0.0.1', ok); });
    base = `http://127.0.0.1:${server.address().port}`;
    spec = (await sendRequest({ method: 'get', url: `${base}/api/openapi.json`, headers: {} })).data;
    token = (await call('post', '/dev/login', { role: 'super_admin' }, null)).data.token;
    const seed = (await call('post', '/dev/seed')).data;
    for (const [k, v] of Object.entries(seed)) {
      const res = k.replace(/ies$/, 'y').replace(/s$/, '');
      (Array.isArray(v) ? v : [v]).forEach((o) => keep(res, o));
    }
  });

  afterAll(async () => {
    if (server) await new Promise((ok) => server.close(ok));
    await require(resolve(root, 'src/db')).disconnect();
  });

  test('the live spec matches what the app reads', () => {
    expect(apiPrefix(spec)).toBe('/api/v1');
    expect(listOperations(spec).length).toBeGreaterThanOrEqual(347);
  });

  test('no API answers with a server error when sent from the app', async () => {
    const ops = listOperations(spec)
      .filter((o) => !o.responseTypes.includes('text/event-stream'))
      // Sign-out revokes the token the rest of the run uses, so it goes last.
      .sort((a, b) => (a.path === '/auth/logout') - (b.path === '/auth/logout'));
    const failures = [];
    const tally = { ok: 0, client: 0 };
    for (const op of ops) {
      const pathValues = Object.fromEntries(op.pathParams.map((p) => {
        const res = p.name === 'id' ? resourceForPath(op.path, 'id') : resourceForField(p.name) || p.name;
        return [p.name, ids[res]?.[0]?.id || 'unknown-id'];
      }));
      const headers = buildHeaders(op, { token }, Object.fromEntries(op.headerParams.map((h) => [h.name, h.name === 'Idempotency-Key' ? `k-${op.id}` : ''])));
      let body;
      if (op.bodyType === 'application/octet-stream') body = 'hello';
      else if (op.bodySchema) body = JSON.stringify(sampleFor(op.bodySchema, { ids }));
      const r = await sendRequest({ method: op.method, url: buildUrl(base, '/api/v1', op.path, pathValues), headers, body, timeoutMs: 15000 });
      if (r.status === 0 || r.status >= 500) failures.push(`${op.method.toUpperCase()} ${op.path} -> ${r.status} ${r.error || JSON.stringify(r.data)}`);
      else if (r.ok) {
        tally.ok += 1;
        const res = resourceForPath(op.path.replace(/\/\{[^}]+\}$/, '/{id}'));
        if (r.data && !Array.isArray(r.data)) keep(res, r.data);
      } else tally.client += 1;
    }
    console.log(`Sent ${ops.length} APIs: ${tally.ok} answered 2xx, ${tally.client} answered 4xx (expected for sample data), ${failures.length} failed.`);
    expect(failures).toEqual([]);
  }, 120000);
});
