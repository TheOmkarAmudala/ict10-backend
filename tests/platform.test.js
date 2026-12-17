'use strict';
const path = require('path');
const { spawn } = require('child_process');
const h = require('./helpers');

function captureStdout(fn) {
  const lines = [];
  const orig = process.stdout.write;
  process.stdout.write = (chunk) => { lines.push(String(chunk)); return true; };
  try { fn(); } finally { process.stdout.write = orig; }
  return lines;
}

function loadLogger(env) {
  let mod;
  jest.isolateModules(() => {
    jest.doMock('../src/config', () => ({ isProd: env === 'production', isTest: env === 'test' }));
    mod = require('../src/lib/logger');
  });
  jest.dontMock('../src/config');
  return mod;
}

describe('logger', () => {
  afterEach(() => { delete process.env.LOG_IN_TESTS; delete process.env.LOG_LEVEL; });

  test('production writes one JSON object per line without stack traces', () => {
    const { logger } = loadLogger('production');
    const lines = captureStdout(() => logger.error('Boom', { requestId: 'r1', err: new Error('bad thing') }));
    expect(lines).toHaveLength(1);
    const o = JSON.parse(lines[0]);
    expect(o).toMatchObject({ level: 'error', msg: 'Boom', requestId: 'r1', err: { name: 'Error', message: 'bad thing' } });
    expect(o.err.stack).toBeUndefined();
    expect(o.time).toMatch(/Z$/);
    expect(captureStdout(() => logger.debug('hidden'))).toHaveLength(0);
  });

  test('development writes readable lines and honours LOG_LEVEL', () => {
    process.env.LOG_LEVEL = 'warn';
    const { logger, serializeError } = loadLogger('development');
    expect(captureStdout(() => logger.info('quiet'))).toHaveLength(0);
    const [line] = captureStdout(() => logger.warn('Careful', { a: 1 }));
    expect(line).toBe('WARN  Careful {"a":1}\n');
    expect(captureStdout(() => logger.error('Plain'))[0]).toBe('ERROR Plain\n');
    expect(serializeError(new Error('x')).stack).toContain('Error: x');
    expect(serializeError('text')).toBe('text');
  });

  test('tests stay silent unless asked', () => {
    const quiet = loadLogger('test');
    expect(captureStdout(() => quiet.logger.info('nothing'))).toHaveLength(0);
    process.env.LOG_IN_TESTS = '1';
    const loud = loadLogger('test');
    expect(captureStdout(() => loud.logger.info('something'))).toHaveLength(1);
  });

  test('the request logger records status, time and request id when a response finishes', () => {
    process.env.LOG_IN_TESTS = '1';
    const { requestLogger } = loadLogger('production');
    const handlers = {};
    const res = { statusCode: 404, on: (e, f) => { handlers[e] = f; } };
    const next = jest.fn();
    requestLogger({ method: 'GET', originalUrl: '/api/v1/x?token=secret', id: 'req-9', ip: '1.2.3.4', user: { _id: 'u1' } }, res, next);
    expect(next).toHaveBeenCalled();
    const [line] = captureStdout(() => handlers.finish());
    const o = JSON.parse(line);
    expect(o).toMatchObject({ level: 'warn', msg: 'GET /api/v1/x 404', requestId: 'req-9', status: 404, userId: 'u1' });
    expect(line).not.toContain('secret');
    res.statusCode = 503;
    expect(JSON.parse(captureStdout(() => handlers.finish())[0]).level).toBe('error');
    res.statusCode = 200;
    expect(JSON.parse(captureStdout(() => handlers.finish())[0]).level).toBe('info');
  });
});

describe('HTTP platform', () => {
  beforeAll(() => h.start());
  afterAll(() => h.stop('platform'));

  test('large responses are gzip-compressed when the client accepts it', async () => {
    const r = await h.request(h.getApp()).get('/api/openapi.json').set('Accept-Encoding', 'gzip');
    expect(r.status).toBe(200);
    expect(r.headers['content-encoding']).toBe('gzip');
    expect(r.body.openapi).toMatch(/^3\./);
  });
});

describe('server process', () => {
  test('starts, serves health, and shuts down cleanly on SIGTERM', async () => {
    const port = 40000 + Math.floor(Math.random() * 10000);
    const child = spawn(process.execPath, [path.join(__dirname, '..', 'src', 'server.js')], {
      env: { ...process.env, NODE_ENV: 'development', PORT: String(port), MONGO_URI: '', LOG_LEVEL: 'info' }, stdio: ['ignore', 'pipe', 'pipe'],
    });
    let out = '';
    child.stdout.on('data', (d) => { out += d; });
    await new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error(`server did not start: ${out}`)), 15000);
      child.stdout.on('data', () => { if (out.includes('listening')) { clearTimeout(t); resolve(); } });
    });
    const health = await fetch(`http://127.0.0.1:${port}/api/v1/health`).then((r) => r.json());
    expect(health).toMatchObject({ status: 'ok', db: 'ok' });
    const code = await new Promise((resolve) => { child.on('exit', resolve); child.kill('SIGTERM'); });
    expect(code).toBe(0);
    expect(out).toContain('Shutting down');
  });
});
