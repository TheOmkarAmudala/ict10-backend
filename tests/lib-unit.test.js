'use strict';
/** Unit tests for the shared libraries, written to pin exact behaviour so mutation testing can tell when it changes. */
const db = require('../src/db');
const util = require('../src/lib/util');
const E = require('../src/lib/errors');
const { encrypt, decrypt, mask } = require('../src/lib/crypto');
const storage = require('../src/services/storage');
const { render } = require('../src/lib/notify');
const { resolveMapping } = require('../src/services/geo');
const { textPdf, esc } = require('../src/services/pdf');
const { generateKey, hashKey } = require('../src/lib/apikeys');
const gateway = require('../src/services/gateway');

beforeAll(async () => { await db.connect(''); });
afterAll(() => db.disconnect());

describe('util', () => {
  test('pick keeps only defined keys, omit drops keys without touching the original', () => {
    expect(util.pick({ a: 1, b: undefined, c: null, d: 0 }, ['a', 'b', 'c', 'd', 'e'])).toEqual({ a: 1, c: null, d: 0 });
    expect(util.pick(null, ['a'])).toEqual({});
    const o = { a: 1, b: 2 };
    expect(util.omit(o, ['b'])).toEqual({ a: 1 });
    expect(o).toEqual({ a: 1, b: 2 });
  });

  test('paginate clamps page and limit and skips correctly', async () => {
    const c = db.col('unit_pages');
    await c.insertMany(Array.from({ length: 25 }, (_, i) => ({ _id: `p${String(i).padStart(2, '0')}`, n: i, createdAt: new Date(2026, 0, i + 1) })));
    const first = await util.paginate(c, {}, {}, { n: 1 });
    expect(first).toMatchObject({ page: 1, limit: 20, total: 25 });
    expect(first.items[0].n).toBe(0);
    const second = await util.paginate(c, {}, { page: '2', limit: '10' }, { n: 1 });
    expect(second.items.map((x) => x.n)).toEqual([10, 11, 12, 13, 14, 15, 16, 17, 18, 19]);
    expect((await util.paginate(c, {}, { page: 0, limit: 500 }, { n: 1 })).limit).toBe(100);
    expect((await util.paginate(c, {}, { page: -3, limit: -1 }, { n: 1 })).page).toBe(1);
    expect((await util.paginate(c, {}, { page: 1, limit: 0 }, { n: 1 })).limit).toBe(20);
    expect((await util.paginate(c, {}, { limit: 1 }, { n: 1 })).limit).toBe(1);
    expect((await util.paginate(c, {}, { limit: 100 }, { n: 1 })).limit).toBe(100);
    expect((await util.paginate(c, { n: { $gte: 20 } })).items[0].n).toBe(24);
  });

  test('nextRef pads and counts per name', async () => {
    expect(await util.nextRef('UT')).toBe('UT-000001');
    expect(await util.nextRef('UT')).toBe('UT-000002');
    expect(await util.nextRef('UT', 'other', 3)).toBe('UT-001');
  });

  test('ageOn counts birthdays exactly', () => {
    const on = new Date(2026, 5, 15);
    expect(util.ageOn(new Date(2008, 5, 15), on)).toBe(18);
    expect(util.ageOn(new Date(2008, 5, 16), on)).toBe(17);
    expect(util.ageOn(new Date(2008, 5, 14), on)).toBe(18);
    expect(util.ageOn(new Date(2008, 6, 1), on)).toBe(17);
    expect(util.ageOn(new Date(2008, 4, 30), on)).toBe(18);
    expect(util.ageOn('2000-01-01')).toBeGreaterThanOrEqual(26);
  });

  test('rupees rounds paise and toCsv escapes quotes, commas, newlines and formulas', () => {
    expect(util.rupees(12345)).toBe(123.45);
    expect(util.rupees(99.6)).toBe(1);
    const csv = util.toCsv([
      { a: 'plain', b: 'x,y', c: 'say "hi"' },
      { a: '=SUM(A1)', b: 'line\nbreak', c: null },
      { a: new Date('2026-01-02T03:04:05Z'), b: undefined, c: 0 },
      { a: '+1', b: '-2', c: '@x' },
    ], ['a', 'b', 'c']);
    expect(csv.split('\n')[0]).toBe('a,b,c');
    expect(csv).toBe('a,b,c\nplain,"x,y","say ""hi"""\n\'=SUM(A1),"line\nbreak",\n2026-01-02T03:04:05.000Z,,0\n\'+1,\'-2,\'@x');
    expect(util.toCsv([], ['a'])).toBe('a');
  });

  test('ids are UUIDs and now is the current time', () => {
    expect(util.newId()).toMatch(/^[0-9a-f-]{36}$/);
    expect(Math.abs(util.now().getTime() - Date.now())).toBeLessThan(1000);
  });
});

describe('errors', () => {
  const run = (err) => {
    const out = {};
    const res = { status(s) { out.status = s; return this; }, json(b) { out.body = b; return this; } };
    E.errorHandler(err, { id: 'rid', method: 'GET', originalUrl: '/x?y=1' }, res);
    return out;
  };
  test('each error kind maps to its status and code, with the request id', () => {
    expect(run(E.badRequest('Bad', [1]))).toEqual({ status: 400, body: { error: { code: 'BAD_REQUEST', message: 'Bad', details: [1], requestId: 'rid' } } });
    expect(run(E.unauthorized()).body.error).toMatchObject({ code: 'UNAUTHORIZED', message: 'Authentication required' });
    expect(run(E.forbidden()).body.error).toMatchObject({ code: 'FORBIDDEN', message: 'You do not have permission for this action' });
    expect(run(E.notFound()).body.error.message).toBe('Resource not found');
    expect(run(E.notFound('Ticket')).body.error.message).toBe('Ticket not found');
    expect(run(E.conflict('C', 'd'))).toMatchObject({ status: 409, body: { error: { code: 'CONFLICT', details: 'd' } } });
    expect(run(E.unprocessable('U'))).toMatchObject({ status: 422, body: { error: { code: 'UNPROCESSABLE' } } });
    expect(run(E.tooMany('T'))).toMatchObject({ status: 429, body: { error: { code: 'TOO_MANY_REQUESTS', message: 'T' } } });
    expect(run({ code: 11000 })).toMatchObject({ status: 409, body: { error: { code: 'DUPLICATE' } } });
    expect(run({ type: 'entity.parse.failed' })).toMatchObject({ status: 400, body: { error: { code: 'BAD_JSON' } } });
    expect(run({ type: 'entity.too.large' })).toMatchObject({ status: 413, body: { error: { code: 'PAYLOAD_TOO_LARGE' } } });
    expect(run(new Error('secret detail'))).toEqual({ status: 500, body: { error: { code: 'INTERNAL', message: 'Unexpected server error', requestId: 'rid' } } });
    expect(run(null).status).toBe(500);
    const e = E.badRequest('m');
    expect(e).toBeInstanceOf(Error);
    expect(e.message).toBe('m');
  });
});

describe('crypto', () => {
  test('encrypts with a fresh IV each time and decrypts back', () => {
    const a = encrypt('123456789012'); const b = encrypt('123456789012');
    expect(a).not.toBe(b);
    expect(a.startsWith('v1:')).toBe(true);
    expect(a).not.toContain('123456789012');
    expect(decrypt(a)).toBe('123456789012');
    expect(decrypt(encrypt(''))).toBe('');
    expect(decrypt(encrypt(42))).toBe('42');
  });
  test('rejects tampered or unknown ciphertext', () => {
    const parts = encrypt('secret').split(':');
    const flipped = Buffer.from(parts[3], 'base64url'); flipped[0] ^= 1;
    expect(() => decrypt([...parts.slice(0, 3), flipped.toString('base64url')].join(':'))).toThrow();
    expect(() => decrypt(`v2:${parts.slice(1).join(':')}`)).toThrow('Unknown ciphertext format');
    expect(() => decrypt('v1:a:b')).toThrow('Unknown ciphertext format');
    expect(() => decrypt('v1::b:c')).toThrow('Unknown ciphertext format');
    expect(() => decrypt('v1:a::c')).toThrow('Unknown ciphertext format');
  });
  test('mask keeps the last digits only', () => {
    expect(mask('123456789')).toBe('XXXXX6789');
    expect(mask('1234')).toBe('1234');
    expect(mask('12')).toBe('12');
    expect(mask('123456', 2)).toBe('XXXX56');
    expect(mask('')).toBeNull();
    expect(mask(null)).toBeNull();
  });
});

describe('storage and gateway signatures', () => {
  test('signed URLs verify only for the same key, action and expiry', () => {
    const { url, expiresAt } = storage.signedUrl('2026/abc', 'get', 60);
    const q = new URL(url, 'http://x').searchParams;
    expect(url.startsWith('/api/v1/media/files/2026%2Fabc?action=get&')).toBe(true);
    expect(Math.round((expiresAt.getTime() - Date.now()) / 1000)).toBeGreaterThan(55);
    expect(storage.verify('2026/abc', q.get('expires'), 'get', q.get('sig'))).toBe('ok');
    expect(storage.verify('2026/abd', q.get('expires'), 'get', q.get('sig'))).toBe('invalid');
    expect(storage.verify('2026/abc', q.get('expires'), 'put', q.get('sig'))).toBe('invalid');
    expect(storage.verify('2026/abc', Number(q.get('expires')) + 1, 'get', q.get('sig'))).toBe('invalid');
    expect(storage.verify('2026/abc', q.get('expires'), 'get', undefined)).toBe('invalid');
    expect(storage.verify('2026/abc', Math.floor(Date.now() / 1000) - 1, 'get', q.get('sig'))).toBe('expired');
    expect(storage.verify('2026/abc', Math.floor(Date.now() / 1000), 'get', 'x')).toBe('invalid');
  });
  test('safeEqual compares exactly', () => {
    expect(gateway.safeEqual('abc', 'abc')).toBe(true);
    expect(gateway.safeEqual('abc', 'abd')).toBe(false);
    expect(gateway.safeEqual('abc', 'abcd')).toBe(false);
    expect(gateway.verifyWebhookSignature('{}', '')).toBe(false);
    expect(gateway.verifyWebhookSignature('{}', gateway.webhookSignature('{}'))).toBe(true);
    expect(gateway.verifyCheckoutSignature('o', 'p', gateway.checkoutSignature('o', 'p'))).toBe(true);
    expect(gateway.verifyCheckoutSignature('o', 'p', gateway.checkoutSignature('o', 'q'))).toBe(false);
  });
  test('the virus scan adapter reports clean', async () => {
    expect(await storage.virusScan(Buffer.from('x'))).toEqual({ status: 'clean', engine: 'mock-scanner' });
  });
});

describe('templates, PDF and API keys', () => {
  test('render fills variables and blanks unknown ones', () => {
    expect(render('Hi {{name}}, {{ n }} left{{missing}}', { name: 'Ravi', n: 0 })).toBe('Hi Ravi, 0 left');
    expect(render(null)).toBe('');
    expect(render('{{a}}')).toBe('');
  });
  test('the PDF writer escapes text, pages long content and writes a valid xref', () => {
    expect(esc('a(b)c\\d é')).toBe('a\\(b\\)c\\\\d ?');
    const one = textPdf('Title', ['line 1']).toString('latin1');
    expect(one.startsWith('%PDF-1.4\n')).toBe(true);
    expect(one.endsWith('%%EOF\n')).toBe(true);
    expect(one).toContain('(Page 1 of 1)');
    expect(one).toContain('/Count 1');
    const empty = textPdf('Empty', []).toString('latin1');
    expect(empty).toContain('/Count 1');
    const many = textPdf('Long', Array.from({ length: 120 }, (_, i) => `row ${i}`)).toString('latin1');
    expect(many).toContain('(Page 3 of 3)');
    expect(many).toContain('/Count 3');
    expect(many).toContain('(row 119) Tj T*');
    const xrefAt = Number(many.match(/startxref\n(\d+)\n/)[1]);
    expect(many.slice(xrefAt, xrefAt + 4)).toBe('xref');
    const firstObj = Number(many.match(/xref\n0 \d+\n0000000000 65535 f \n(\d{10}) 00000 n/)[1]);
    expect(many.slice(firstObj, firstObj + 7)).toBe('1 0 obj');
    const page = many.split('(Page 1 of 3)')[0];
    expect((page.match(/ Tj T\*/g) || []).length).toBe(51);
  });
  test('partner keys have the documented shape and hash deterministically', () => {
    const { prefix, key } = generateKey();
    expect(prefix).toMatch(/^[0-9a-f]{8}$/);
    expect(key).toMatch(new RegExp(`^icl_${prefix}_[\\w-]{32}$`));
    expect(hashKey(key)).toBe(hashKey(key));
    expect(hashKey(key)).toMatch(/^[0-9a-f]{64}$/);
    expect(generateKey().key).not.toBe(key);
  });
});

describe('district to franchise mapping', () => {
  const S = 'season-u'; const D = 'district-u';
  beforeAll(async () => {
    await db.col('geo_districts').insertOne({ _id: D, name: 'Nalgonda', code: 'NLG-U' });
    await db.col('geo_hubs').insertOne({ _id: 'hub-u', name: 'South Hub', code: 'SH-U' });
    await db.col('franchises').insertOne({ _id: 'fr-u', name: 'Nalgonda Knights', code: 'NK-U' });
  });
  test('no mapping means allocation pending, naming the district', async () => {
    expect(await resolveMapping(S, D)).toMatchObject({ status: 'allocation_pending', reason: expect.stringContaining('Nalgonda') });
    expect((await resolveMapping(S, 'unknown')).reason).toContain('this district');
  });
  test('picks the approved mapping in force on the date, by priority', async () => {
    await db.col('territory_mappings').insertMany([
      { _id: 'm1', seasonId: S, districtId: D, hubId: 'hub-u', franchiseId: 'fr-u', status: 'approved', priority: 1, effectiveFrom: new Date('2026-01-01'), effectiveTo: new Date('2026-03-31') },
      { _id: 'm2', seasonId: S, districtId: D, hubId: 'hub-u', franchiseId: 'fr-u', status: 'approved', priority: 2, effectiveFrom: new Date('2026-01-01') },
      { _id: 'm3', seasonId: S, districtId: D, hubId: 'hub-u', franchiseId: 'fr-u', status: 'pending', priority: 0, effectiveFrom: new Date('2025-01-01') },
    ]);
    const r = await resolveMapping(S, D, new Date('2026-02-01'));
    expect(r).toMatchObject({ status: 'mapped', mappingId: 'm1', hubName: 'South Hub', franchiseName: 'Nalgonda Knights' });
    expect(r.reason).toBe('Nalgonda is in the South Hub hub, which is Nalgonda Knights\'s territory (effective from 2026-01-01).');
    expect((await resolveMapping(S, D, new Date('2026-03-31'))).mappingId).toBe('m1');
    expect((await resolveMapping(S, D, new Date('2026-04-02'))).mappingId).toBe('m2');
    expect((await resolveMapping(S, D, new Date('2025-12-31'))).status).toBe('allocation_pending');
    expect((await resolveMapping(S, D, new Date('2026-01-01'))).mappingId).toBe('m1');
  });
});
