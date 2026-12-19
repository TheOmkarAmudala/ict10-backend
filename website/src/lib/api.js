// Small client for the ICT10 REST API: one place that adds the base URL, the bearer token and
// JSON handling, and turns error responses into readable messages.
import { API_PREFIX, DEFAULT_BASE } from '../config.js';

const BASE_KEY = 'ict10.site.base';
const SESSION_KEY = 'ict10.site.session';

export function getBase() {
  try { return (localStorage.getItem(BASE_KEY) || DEFAULT_BASE).replace(/\/+$/, ''); } catch { return DEFAULT_BASE; }
}
export function setBase(url) { localStorage.setItem(BASE_KEY, String(url || '').trim().replace(/\/+$/, '')); }

export function readSession() {
  try { return JSON.parse(localStorage.getItem(SESSION_KEY)) || null; } catch { return null; }
}
export function writeSession(s) {
  if (s) localStorage.setItem(SESSION_KEY, JSON.stringify(s));
  else localStorage.removeItem(SESSION_KEY);
  window.dispatchEvent(new Event('ict10-session'));
}

export class ApiError extends Error {
  constructor(status, body) {
    const err = body && body.error;
    const detail = Array.isArray(err?.details) ? err.details.map((d) => (typeof d === 'string' ? d : d.message || d.type)).filter(Boolean).join('; ') : '';
    super(err?.message ? `${err.message}${detail ? ` (${detail})` : ''}` : status ? `The server answered ${status}` : 'Could not reach the server. It may be waking up; try again in a moment.');
    this.status = status;
    this.code = err?.code;
    this.details = err?.details;
  }
}

export function buildQuery(q) {
  if (!q) return '';
  const s = new URLSearchParams();
  for (const [k, v] of Object.entries(q)) {
    if (v === undefined || v === null || v === '') continue;
    if (Array.isArray(v)) v.forEach((x) => s.append(k, x)); else s.append(k, String(v));
  }
  const out = s.toString();
  return out ? `?${out}` : '';
}

/** Absolute URL for an API path, for links (CSV and PDF downloads). */
export function apiUrl(path, query) {
  return `${getBase()}${API_PREFIX}${path}${buildQuery(query)}`;
}

/**
 * Calls the API. Returns parsed JSON, text for CSV, or { blob, filename } for files.
 * Throws ApiError for non-2xx answers.
 */
export async function api(method, path, { query, body, token, headers = {}, signal, timeoutMs = 70000 } = {}) {
  const session = readSession();
  const auth = token === undefined ? session?.token : token;
  const h = { Accept: 'application/json', ...headers };
  if (auth) h.Authorization = `Bearer ${auth}`;
  let payload;
  if (body !== undefined) { h['Content-Type'] = 'application/json'; payload = JSON.stringify(body); }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  if (signal) signal.addEventListener('abort', () => controller.abort());
  let res;
  try {
    res = await fetch(`${getBase()}${API_PREFIX}${path}${buildQuery(query)}`, { method, headers: h, body: payload, signal: controller.signal });
  } catch (e) {
    if (signal?.aborted) throw e;
    throw new ApiError(0, null);
  } finally {
    clearTimeout(timer);
  }
  const type = res.headers.get('content-type') || '';
  let data = null;
  if (type.includes('application/json')) {
    const text = await res.text();
    try { data = text ? JSON.parse(text) : null; } catch { data = null; }
  } else if (/^text\//.test(type)) {
    data = await res.text();
  } else if (res.status !== 204) {
    const blob = await res.blob();
    const cd = res.headers.get('content-disposition') || '';
    data = { blob, filename: (cd.match(/filename="?([^";]+)"?/) || [])[1] || 'download' };
  }
  if (!res.ok) {
    if (res.status === 401 && auth && auth === session?.token) window.dispatchEvent(new Event('ict10-unauthorised'));
    throw new ApiError(res.status, data);
  }
  return data;
}

export const get = (path, opts) => api('GET', path, opts);
export const post = (path, body, opts) => api('POST', path, { ...opts, body });
export const patch = (path, body, opts) => api('PATCH', path, { ...opts, body });
export const put = (path, body, opts) => api('PUT', path, { ...opts, body });
export const del = (path, opts) => api('DELETE', path, opts);

/** Saves a downloaded file (CSV text or a blob) in the browser. */
export function saveFile(data, filename, type = 'text/csv') {
  const blob = data?.blob || new Blob([data], { type });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = data?.filename && data.filename !== 'download' ? data.filename : filename;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
