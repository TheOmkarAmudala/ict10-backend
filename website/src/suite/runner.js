// The step engine behind the API self-test. It sends one request, compares the status with what the
// scenario expects, and files the result under the API it belongs to ("POST /admin/seasons"), so the
// report can show every API in the OpenAPI document with a pass or fail.
//
// It runs the same way in the browser (the Self-test page) and in Node (the Vitest suite).

const PREFIX = '/api/v1';

export function statusMatches(status, expect) {
  if (Array.isArray(expect)) return expect.some((e) => statusMatches(status, e));
  if (typeof expect === 'number') return status === expect;
  if (expect === '2xx') return status >= 200 && status < 300;
  if (expect === '4xx') return status >= 400 && status < 500;
  return false;
}

export function describeExpect(expect) {
  return Array.isArray(expect) ? expect.join(' or ') : String(expect);
}

function fill(path, params = {}) {
  return path.replace(/\{(\w+)\}/g, (_, k) => {
    const v = params[k];
    return encodeURIComponent(v === undefined || v === null || v === '' ? `missing-${k}` : v);
  });
}

function queryString(q) {
  if (!q) return '';
  const s = new URLSearchParams();
  for (const [k, v] of Object.entries(q)) {
    if (v === undefined || v === null || v === '') continue;
    if (Array.isArray(v)) v.forEach((x) => s.append(k, x));
    else s.append(k, String(v));
  }
  const out = s.toString();
  return out ? `?${out}` : '';
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function readBody(res, sse, controller) {
  const type = res.headers.get('content-type') || '';
  if (sse) {
    // Server-Sent Events never end on their own: read the first event, then hang up.
    const reader = res.body.getReader();
    const dec = new TextDecoder();
    let buf = '';
    const deadline = Date.now() + 15000;
    while (!buf.includes('\n\n') && Date.now() < deadline) {
      // eslint-disable-next-line no-await-in-loop
      const { value, done } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
    }
    controller.abort();
    return { type, text: buf, data: null };
  }
  if (type.includes('application/json')) {
    const text = await res.text();
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch { data = null; }
    return { type, text, data };
  }
  if (/^text\//.test(type)) {
    const text = await res.text();
    return { type, text, data: null };
  }
  const buf = await res.arrayBuffer();
  return { type, text: '', data: null, bytes: buf.byteLength };
}

/**
 * Creates a runner bound to one server.
 * onEvent receives { kind: 'step', step } after every request and { kind: 'note', text } for progress notes.
 */
export function createRunner({ base, fetchImpl = globalThis.fetch.bind(globalThis), onEvent = () => {}, timeoutMs = 60000, maxRateLimitWaits = 20 }) {
  const root = String(base || '').replace(/\/+$/, '');
  const steps = [];
  let current = 'Setup';

  async function send({ method, url, headers, body, sse, allow429 }) {
    for (let attempt = 0; ; attempt += 1) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      const started = Date.now();
      try {
        const res = await fetchImpl(url, { method, headers, body, signal: controller.signal });
        if (res.status === 429 && attempt < maxRateLimitWaits && !allow429) {
          // The server's per-address limit (600 requests per 15 minutes). Wait and send again.
          const after = Number(res.headers.get('retry-after')) || 30;
          onEvent({ kind: 'note', text: `The server asked to slow down; waiting ${after} seconds.` });
          clearTimeout(timer);
          await sleep(Math.min(after, 120) * 1000);
          continue; // eslint-disable-line no-continue
        }
        const out = await readBody(res, sse, controller);
        return { status: res.status, ms: Date.now() - started, headers: res.headers, ...out };
      } catch (e) {
        if (sse && e.name === 'AbortError') return { status: 200, ms: Date.now() - started, text: '', data: null };
        return { status: 0, ms: Date.now() - started, error: e.name === 'AbortError' ? 'No answer in time' : e.message, data: null, text: '' };
      } finally {
        clearTimeout(timer);
      }
    }
  }

  /**
   * One API call. key is "METHOD /path/{param}" exactly as in the OpenAPI document.
   * opts: as (actor with a token), p (path params), q (query), body, raw (string body), contentType,
   * h (extra headers), apiKey, expect (status, list, '2xx' or '4xx'; default '2xx'), label, url (absolute override), sse.
   */
  async function call(key, opts = {}) {
    const [methodRaw, path] = key.split(' ');
    const method = methodRaw.toUpperCase();
    const expect = opts.expect ?? '2xx';
    const headers = { Accept: 'application/json, text/csv, application/pdf, text/event-stream, */*', ...(opts.h || {}) };
    if (opts.as?.token) headers.Authorization = `Bearer ${opts.as.token}`;
    if (opts.apiKey) headers['X-API-Key'] = opts.apiKey;
    let body;
    if (opts.raw !== undefined) {
      body = opts.raw;
      headers['Content-Type'] = opts.contentType || 'application/octet-stream';
    } else if (opts.body !== undefined) {
      body = JSON.stringify(opts.body);
      headers['Content-Type'] = 'application/json';
    }
    const url = opts.url ? `${root}${opts.url}` : `${root}${PREFIX}${fill(path, opts.p)}${queryString(opts.q)}`;
    const res = await send({ method, url, headers, body, sse: opts.sse, allow429: statusMatches(429, expect) });
    const ok = statusMatches(res.status, expect);
    const step = {
      n: steps.length + 1,
      key,
      section: current,
      label: opts.label || '',
      who: opts.as?.label || (opts.apiKey ? 'partner key' : 'guest'),
      expect: describeExpect(expect),
      status: res.status,
      ok,
      ms: res.ms,
      error: res.error || (res.data && res.data.error ? `${res.data.error.code}: ${res.data.error.message}` : ''),
      details: res.data && res.data.error && res.data.error.details ? JSON.stringify(res.data.error.details).slice(0, 300) : '',
    };
    steps.push(step);
    onEvent({ kind: 'step', step });
    return { ...res, ok };
  }

  /** Same as call(), returning the parsed JSON body (or null). */
  async function json(key, opts) {
    const r = await call(key, opts);
    return r.data;
  }

  async function section(name, fn) {
    current = name;
    onEvent({ kind: 'section', name });
    try {
      await fn();
    } catch (e) {
      const step = { n: steps.length + 1, key: '(script)', section: name, label: 'Scenario step crashed', who: '', expect: '-', status: 0, ok: false, ms: 0, error: e.message, details: '' };
      steps.push(step);
      onEvent({ kind: 'step', step });
    }
  }

  return { call, json, section, steps, base: root };
}

/** Joins the steps with the API list: one row per API, with every check that hit it. */
export function summarise(steps, ops) {
  const byKey = new Map();
  for (const op of ops) byKey.set(`${op.method.toUpperCase()} ${op.path}`, { key: `${op.method.toUpperCase()} ${op.path}`, tag: op.tag, summary: op.summary, checks: [] });
  const extra = [];
  for (const s of steps) {
    const row = byKey.get(s.key);
    if (row) row.checks.push(s);
    else extra.push(s);
  }
  const rows = [...byKey.values()].map((r) => ({
    ...r,
    state: !r.checks.length ? 'untested' : r.checks.every((c) => c.ok) ? 'pass' : 'fail',
  }));
  const count = (state) => rows.filter((r) => r.state === state).length;
  return {
    rows,
    extra,
    totals: { apis: rows.length, pass: count('pass'), fail: count('fail'), untested: count('untested'), checks: steps.length, checksPassed: steps.filter((s) => s.ok).length },
  };
}
