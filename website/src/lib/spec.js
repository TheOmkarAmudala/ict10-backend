// Reads the backend's OpenAPI document and turns it into a flat list of operations
// grouped by Swagger tag, which is what the sidebar and the request forms are built from.

export const METHODS = ['get', 'post', 'put', 'patch', 'delete'];

/** The path prefix every operation is mounted under, e.g. "/api/v1". */
export function apiPrefix(spec) {
  const url = spec?.servers?.[0]?.url || '/api/v1';
  return url.replace(/\/$/, '');
}

/** Follows a local "#/components/..." reference. Unknown references resolve to an empty schema. */
export function resolveRef(spec, schema) {
  let s = schema;
  let guard = 0;
  while (s && s.$ref && guard < 20) {
    const parts = s.$ref.replace(/^#\//, '').split('/');
    s = parts.reduce((node, key) => (node ? node[key] : undefined), spec) || {};
    guard += 1;
  }
  return s || {};
}

/** Roles named in the "**Access:**" line that the backend writes into each description. */
export function parseAccess(op) {
  const security = op.security || [];
  const text = op.description || '';
  const line = (text.match(/\*\*Access:\*\*([^\n]*)/) || [])[1] || '';
  const roles = [...line.matchAll(/`([a-z_]+)`/g)].map((m) => m[1]);
  if (security.some((s) => s.apiKeyAuth)) return { kind: 'apiKey', roles: [], label: 'API key' };
  const optional = security.some((s) => Object.keys(s).length === 0);
  if (security.some((s) => s.bearerAuth)) {
    if (optional) return { kind: 'optional', roles: [], label: 'Public, token optional' };
    if (roles.length) return { kind: 'roles', roles, label: roles.join(', ') };
    return { kind: 'auth', roles: [], label: 'Any signed-in user' };
  }
  return { kind: 'public', roles: [], label: 'Public' };
}

/** Description without the access line, which the UI shows as a badge instead. */
export function cleanDescription(op) {
  return (op.description || '').replace(/\*\*Access:\*\*[^\n]*/, '').trim();
}

export function listOperations(spec) {
  const ops = [];
  for (const [path, item] of Object.entries(spec?.paths || {})) {
    for (const method of METHODS) {
      const op = item[method];
      if (!op) continue;
      const params = [...(item.parameters || []), ...(op.parameters || [])].map((p) => resolveRef(spec, p));
      const content = op.requestBody?.content || {};
      const bodyType = Object.keys(content)[0] || null;
      const okResponse = Object.entries(op.responses || {}).find(([code]) => code.startsWith('2'));
      ops.push({
        id: op.operationId || `${method}${path}`,
        method,
        path,
        tag: (op.tags && op.tags[0]) || 'Other',
        summary: op.summary || `${method.toUpperCase()} ${path}`,
        description: cleanDescription(op),
        access: parseAccess(op),
        pathParams: params.filter((p) => p.in === 'path'),
        queryParams: params.filter((p) => p.in === 'query'),
        headerParams: params.filter((p) => p.in === 'header'),
        bodyType,
        bodySchema: bodyType ? resolveRef(spec, content[bodyType].schema) : null,
        bodyRequired: !!op.requestBody?.required,
        responseTypes: okResponse ? Object.keys(okResponse[1].content || {}) : [],
      });
    }
  }
  return ops;
}

const PINNED = ['Dev Tools (non-production)', 'Auth', 'Public Site'];

/** Groups operations by tag: demo tools and sign-in first, then public areas, then admin areas, each alphabetical. */
export function groupByTag(ops) {
  const map = new Map();
  for (const op of ops) {
    if (!map.has(op.tag)) map.set(op.tag, []);
    map.get(op.tag).push(op);
  }
  const rank = (tag) => {
    const pin = PINNED.indexOf(tag);
    if (pin >= 0) return pin;
    if (tag.startsWith('Admin')) return 200;
    return 100;
  };
  return [...map.entries()]
    .sort(([a], [b]) => rank(a) - rank(b) || a.localeCompare(b))
    .map(([tag, list]) => ({ tag, ops: list }));
}

/** Case-insensitive search across method, path, summary and tag. */
export function filterOperations(ops, query) {
  const q = query.trim().toLowerCase();
  if (!q) return ops;
  const words = q.split(/\s+/);
  return ops.filter((op) => {
    const hay = `${op.method} ${op.path} ${op.summary} ${op.tag}`.toLowerCase();
    return words.every((w) => hay.includes(w));
  });
}
