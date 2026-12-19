// @vitest-environment node
// Runs the full API scenario against the real backend: every API in the OpenAPI document must be
// reached, and every check must give the status it should.
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { available, startBackend, gatewaySigner } from './backend.js';
import { runScenario } from '../suite/scenario.js';
import { summarise, statusMatches } from '../suite/runner.js';
import { listOperations } from '../lib/spec.js';

describe('runner basics', () => {
  test('status expectations', () => {
    expect(statusMatches(201, '2xx')).toBe(true);
    expect(statusMatches(404, '2xx')).toBe(false);
    expect(statusMatches(422, '4xx')).toBe(true);
    expect(statusMatches(409, [204, 409])).toBe(true);
    expect(statusMatches(500, 500)).toBe(true);
  });
  test('summary marks untested APIs', () => {
    const ops = [{ method: 'get', path: '/a', tag: 'T', summary: 'A' }, { method: 'post', path: '/b', tag: 'T', summary: 'B' }];
    const s = summarise([{ key: 'GET /a', ok: true }, { key: 'GET /zzz', ok: false }], ops);
    expect(s.totals).toMatchObject({ apis: 2, pass: 1, fail: 0, untested: 1 });
    expect(s.extra).toHaveLength(1);
  });
});

describe.skipIf(!available)('every API against the real backend', () => {
  let srv; let ops;
  beforeAll(async () => {
    srv = await startBackend();
    ops = listOperations(await (await fetch(`${srv.base}/api/openapi.json`)).json());
  });
  afterAll(() => srv?.stop());

  const report = (r) => {
    const s = summarise(r.steps, ops);
    const failed = r.steps.filter((x) => !x.ok).map((x) => `${x.key} ${x.label}: expected ${x.expect}, got ${x.status} ${x.error} ${x.details}`);
    return { s, failed };
  };

  test('with a paid order (the test knows the gateway secret)', async () => {
    const r = await runScenario({ base: srv.base, signer: gatewaySigner() });
    const { s, failed } = report(r);
    console.log(`Paid run: ${s.totals.pass}/${s.totals.apis} APIs passed, ${s.totals.checksPassed}/${s.totals.checks} checks.`);
    expect(failed).toEqual([]);
    expect(s.totals.untested).toBe(0);
    expect(s.totals.pass).toBe(ops.length);
    expect(ops.length).toBeGreaterThanOrEqual(347);
  }, 240000);

  test('without the gateway secret, as the browser runs it against a live server', async () => {
    const r = await runScenario({ base: srv.base });
    const { s, failed } = report(r);
    console.log(`Browser-style run: ${s.totals.pass}/${s.totals.apis} APIs passed, ${s.totals.checksPassed}/${s.totals.checks} checks.`);
    expect(failed).toEqual([]);
    expect(s.totals.untested).toBe(0);
  }, 240000);
});
