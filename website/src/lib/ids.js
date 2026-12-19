// Remembers the ids that responses return (seasons, franchises, matches...), so later forms can
// fill fields such as "seasonId" or the {id} in "/admin/seasons/{id}" without copy and paste.

const KEY = 'ict10.ids';
const MAX_PER_RESOURCE = 15;

export function singular(word) {
  if (/ies$/.test(word)) return word.replace(/ies$/, 'y');
  if (/(ch|sh|x|ss)es$/.test(word)) return word.replace(/es$/, '');
  if (/s$/.test(word) && !/ss$/.test(word)) return word.replace(/s$/, '');
  return word;
}

const camel = (s) => s.replace(/[-_]+(.)/g, (_, c) => c.toUpperCase());

/** "/admin/sponsorship-packages/{id}/approve" -> "sponsorshipPackage" (the collection the {id} belongs to). */
export function resourceForPath(path, param = 'id') {
  const segs = path.split('/').filter(Boolean);
  const at = segs.indexOf(`{${param}}`);
  const before = (at >= 0 ? segs.slice(0, at) : segs).filter((s) => !s.startsWith('{'));
  const last = before[before.length - 1];
  return last ? camel(singular(last)) : null;
}

/** "seasonId" -> "season", "franchiseIds" -> "franchise", "id" -> null. */
export function resourceForField(name) {
  const m = name.match(/^(.+?)Ids?$/);
  return m ? m[1] : null;
}

export function loadIds() {
  try { return JSON.parse(localStorage.getItem(KEY)) || {}; } catch { return {}; }
}

function save(store) { localStorage.setItem(KEY, JSON.stringify(store)); }

export function clearIds() { localStorage.removeItem(KEY); }

const labelOf = (o) => o.name || o.title || o.code || o.sku || o.ref || o.reference || o.email || o.mobile || o.status || '';

function add(store, resource, obj) {
  if (!resource || !obj || typeof obj !== 'object' || typeof obj._id !== 'string') return;
  const list = (store[resource] || []).filter((x) => x.id !== obj._id);
  list.unshift({ id: obj._id, label: String(labelOf(obj)).slice(0, 60) });
  store[resource] = list.slice(0, MAX_PER_RESOURCE);
}

/** Pulls ids out of a JSON response and files them under the resource they belong to. */
export function rememberFromResponse(path, data) {
  if (!data || typeof data !== 'object') return loadIds();
  const store = loadIds();
  const base = resourceForPath(path.replace(/\/\{[^}]+\}$/, '/{id}'));
  if (Array.isArray(data.items)) data.items.slice(0, MAX_PER_RESOURCE).reverse().forEach((it) => add(store, base, it));
  else if (Array.isArray(data)) data.slice(0, MAX_PER_RESOURCE).reverse().forEach((it) => add(store, base, it));
  else add(store, base, data);
  if (!Array.isArray(data)) {
    for (const [k, v] of Object.entries(data)) {
      if (k === 'items') continue;
      const res = camel(singular(k));
      if (Array.isArray(v)) v.slice(0, MAX_PER_RESOURCE).reverse().forEach((it) => add(store, res, it));
      else if (v && typeof v === 'object') add(store, res, v);
    }
  }
  save(store);
  return store;
}

/** Remembered ids for a resource; falls back to a resource whose name ends with it ("package" finds "sponsorshipPackage"). */
export function idsFor(store, resource) {
  if (!resource) return [];
  if (store[resource]?.length) return store[resource];
  const cap = resource.charAt(0).toUpperCase() + resource.slice(1);
  const key = Object.keys(store).find((k) => k.endsWith(cap) && store[k].length);
  return key ? store[key] : [];
}

export function latestId(store, resource) {
  return idsFor(store, resource)[0]?.id || '';
}
