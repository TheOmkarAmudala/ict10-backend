// Builds and sends one API call, and describes it as a cURL command.

export function trimBase(url) {
  return (url || '').trim().replace(/\/+$/, '');
}

export function fillPath(path, values = {}) {
  return path.replace(/\{(\w+)\}/g, (_, name) => encodeURIComponent(values[name] ?? ''));
}

export function missingPathParams(path, values = {}) {
  return [...path.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).filter((n) => !String(values[n] ?? '').trim());
}

export function buildUrl(base, prefix, path, pathValues = {}, query = {}) {
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(query)) {
    if (v === undefined || v === null || String(v).trim() === '') continue;
    if (Array.isArray(v)) v.forEach((x) => qs.append(k, x));
    else qs.append(k, v);
  }
  const s = qs.toString();
  return `${trimBase(base)}${prefix}${fillPath(path, pathValues)}${s ? `?${s}` : ''}`;
}

/** Headers for an operation: bearer token or partner API key, JSON content type and any extra headers. */
export function buildHeaders(op, { token, apiKey } = {}, extra = {}) {
  const h = { Accept: 'application/json, text/csv, application/pdf, */*' };
  if (op.access.kind === 'apiKey') {
    if (apiKey) h['X-API-Key'] = apiKey;
  } else if (token && op.access.kind !== 'public') {
    h.Authorization = `Bearer ${token}`;
  }
  if (op.bodyType && op.bodyType !== 'application/octet-stream') h['Content-Type'] = op.bodyType;
  for (const [k, v] of Object.entries(extra)) if (String(v ?? '').trim()) h[k] = String(v);
  return h;
}

const shellQuote = (s) => `'${String(s).replace(/'/g, "'\\''")}'`;

export function toCurl({ method, url, headers, body }) {
  const parts = [`curl -X ${method.toUpperCase()} ${shellQuote(url)}`];
  for (const [k, v] of Object.entries(headers || {})) {
    if (k === 'Accept') continue;
    parts.push(`-H ${shellQuote(`${k}: ${v}`)}`);
  }
  if (typeof body === 'string' && body.length) parts.push(`--data ${shellQuote(body)}`);
  else if (body) parts.push('--data-binary @file');
  return parts.join(' \\\n  ');
}

/** Sends the request and returns status, timing, headers and the parsed body (JSON, text or a download link). */
export async function sendRequest({ method, url, headers, body, timeoutMs = 90000 }) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const started = performance.now();
  try {
    const res = await fetch(url, { method: method.toUpperCase(), headers, body: body ?? undefined, signal: controller.signal });
    const contentType = res.headers.get('content-type') || '';
    const headerList = {};
    res.headers.forEach((v, k) => { headerList[k] = v; });
    let data = null; let text = ''; let blobUrl = null; let size = 0;
    if (contentType.includes('application/json')) {
      text = await res.text();
      size = text.length;
      try { data = text ? JSON.parse(text) : null; } catch { data = null; }
    } else if (/^text\//.test(contentType) && !contentType.includes('event-stream')) {
      text = await res.text();
      size = text.length;
    } else if (res.status !== 204) {
      const blob = await res.blob();
      size = blob.size;
      if (size) blobUrl = URL.createObjectURL(blob);
    }
    const disposition = res.headers.get('content-disposition') || '';
    const filename = (disposition.match(/filename="?([^";]+)"?/) || [])[1] || null;
    return {
      ok: res.ok, status: res.status, statusText: res.statusText, ms: Math.round(performance.now() - started),
      contentType, headers: headerList, data, text, blobUrl, filename, size, requestId: res.headers.get('x-request-id'),
    };
  } catch (e) {
    const aborted = e.name === 'AbortError';
    return {
      ok: false, status: 0, ms: Math.round(performance.now() - started), networkError: true,
      error: aborted
        ? `No answer after ${Math.round(timeoutMs / 1000)} seconds. The server may still be waking up; try again.`
        : `Could not reach the server (${e.message}). Check the base URL, or wait for the server to wake up.`,
    };
  } finally {
    clearTimeout(timer);
  }
}

/** One health check. Resolves true when the server answers 2xx within the timeout. */
export async function pingHealth(base, prefix, timeoutMs = 10000) {
  const r = await sendRequest({ method: 'get', url: `${trimBase(base)}${prefix}/health`, headers: { Accept: 'application/json' }, timeoutMs });
  return r.ok;
}
