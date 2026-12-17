'use strict';
const h = require('./helpers');
const config = require('../src/config');
const { buildWorld, registerPlayer } = require('./world');

const { get, post, patch, expectStatus } = h;
let w; let finance;
const idem = () => `key-${Math.random().toString(36).slice(2, 12)}`;

beforeAll(async () => {
  await h.start();
  w = await buildWorld();
  finance = await h.createStaff(w.root.token, ['finance']);
});
afterAll(() => h.stop('payments'));

async function paidPlayer(name, kit = { productId: w.product._id, size: 'M', fulfilmentMethod: 'delivery', address: { line1: '2 Lake Road', city: 'Hyderabad', state: 'Telangana', pincode: '500001' } }) {
  const p = await registerPlayer(w, { district: w.d1, name, kit });
  const co = expectStatus(await post(`/registrations/${p.registration._id}/checkout`, { token: p.token, headers: { 'Idempotency-Key': idem() } }), 201).body;
  const payId = `pay_${Math.random().toString(36).slice(2, 10)}`;
  const v = expectStatus(await post('/payments/verify', { token: p.token, body: { gatewayOrderId: co.checkout.gatewayOrderId, gatewayPaymentId: payId, signature: h.signCheckout(co.checkout.gatewayOrderId, payId) } }), 200).body;
  return { ...p, checkout: co, payId, verify: v, orderId: co.order._id };
}

describe('checkout and payment confirmation', () => {
  test('checkout needs an idempotency key and replays the first response', async () => {
    const p = await registerPlayer(w, { district: w.d1, name: 'Idem Person', kit: { productId: w.product._id, size: 'M', fulfilmentMethod: 'collection' } });
    expect((await post(`/registrations/${p.registration._id}/checkout`, { token: p.token })).status).toBe(400);
    const key = idem();
    const a = expectStatus(await post(`/registrations/${p.registration._id}/checkout`, { token: p.token, headers: { 'Idempotency-Key': key } }), 201);
    const b = expectStatus(await post(`/registrations/${p.registration._id}/checkout`, { token: p.token, headers: { 'Idempotency-Key': key } }), 201);
    expect(b.headers['idempotent-replay']).toBe('true');
    expect(b.body.order._id).toBe(a.body.order._id);
    expect(a.body.order.tax).toEqual({ ratePercent: 18, taxablePaise: 254153, gstPaise: 45747, totalPaise: 299900 });
    const other = await registerPlayer(w, { district: w.d1, name: 'No Kit Person' });
    expect((await post(`/registrations/${other.registration._id}/checkout`, { token: other.token, headers: { 'Idempotency-Key': idem() } })).status).toBe(422);
    expect((await post(`/registrations/${p.registration._id}/checkout`, { token: other.token, headers: { 'Idempotency-Key': idem() } })).status).toBe(404);
  });

  test('a signed callback confirms payment, issues the registration number and receipt', async () => {
    const p = await paidPlayer('Payer One');
    expect(p.verify.outcome).toBe('paid');
    expect(p.verify.order.paymentStatus).toBe('paid');
    const reg = expectStatus(await get(`/registrations/${p.registration._id}`, { token: p.token }), 200).body;
    expect(reg.status).toMatchObject({ payment: 'paid', kit: 'paid_pending_dispatch' });
    expect(reg.registrationNo).toMatch(new RegExp(`^ICL-${w.season.code}-\\d{6}$`));
    const orders = expectStatus(await get('/orders/me', { token: p.token }), 200).body.items;
    expect(orders).toHaveLength(1);
    const receipt = expectStatus(await get(`/orders/${p.orderId}/receipt`, { token: p.token }), 200).body;
    expect(receipt.lines[0]).toMatchObject({ gstRatePercent: 18, totalPaise: 299900 });
    expect(receipt.buyer.registrationNo).toBe(reg.registrationNo);
    expect((await post(`/registrations/${p.registration._id}/checkout`, { token: p.token, headers: { 'Idempotency-Key': idem() } })).status).toBe(409);
    const stranger = await h.otpUser('fan');
    expect((await get(`/orders/${p.orderId}`, { token: stranger.token })).status).toBe(404);
    expectStatus(await get(`/orders/${p.orderId}`, { token: finance.token }), 200);
  });

  test('a bad signature is refused and logged for reconciliation', async () => {
    const p = await registerPlayer(w, { district: w.d1, name: 'Bad Sig', kit: { productId: w.product._id, size: 'M', fulfilmentMethod: 'collection' } });
    const co = expectStatus(await post(`/registrations/${p.registration._id}/checkout`, { token: p.token, headers: { 'Idempotency-Key': idem() } }), 201).body;
    const r = await post('/payments/verify', { token: p.token, body: { gatewayOrderId: co.checkout.gatewayOrderId, gatewayPaymentId: 'pay_x', signature: 'a'.repeat(64) } });
    expect(r.status).toBe(400);
    expect((await get(`/orders/${co.order._id}/receipt`, { token: p.token })).status).toBe(422);
    const fail = expectStatus(await post('/payments/verify', { token: p.token, body: { gatewayOrderId: co.checkout.gatewayOrderId, gatewayPaymentId: 'pay_fail_1', signature: h.signCheckout(co.checkout.gatewayOrderId, 'pay_fail_1') } }), 200).body;
    expect(fail.outcome).toBe('failed');
    const rec = expectStatus(await get('/admin/finance/reconciliation', { token: finance.token }), 200).body;
    expect(rec.exceptions.some((e) => e.type === 'bad_checkout_signature')).toBe(true);
  });

  test('webhooks are signature-checked, idempotent, and catch duplicates and mismatches', async () => {
    const p = await registerPlayer(w, { district: w.d1, name: 'Webhook Person', kit: { productId: w.product._id, size: 'M', fulfilmentMethod: 'collection' } });
    const co = expectStatus(await post(`/registrations/${p.registration._id}/checkout`, { token: p.token, headers: { 'Idempotency-Key': idem() } }), 201).body;
    const gwId = co.checkout.gatewayOrderId;
    const unsigned = await post('/payments/webhook', { body: { id: 'evt_0', event: 'payment.captured', payload: { payment: { id: 'pay_a', orderId: gwId, amount: 299900 } } }, headers: { 'X-Gateway-Signature': 'bad' } });
    expect(unsigned.status).toBe(401);
    const pend = await h.signedWebhook({ id: 'evt_p', event: 'payment.pending', payload: { payment: { id: 'pay_pending_a', orderId: gwId } } });
    expect(pend.body.outcome).toBe('pending');
    const mis = await h.signedWebhook({ id: 'evt_m', event: 'payment.captured', payload: { payment: { id: 'pay_m', orderId: gwId, amount: 100 } } });
    expect(mis.body.outcome).toBe('amount_mismatch');
    const ok = await h.signedWebhook({ id: 'evt_1', event: 'payment.captured', payload: { payment: { id: 'pay_a', orderId: gwId, amount: 299900 } } });
    expect(ok.body.outcome).toBe('paid');
    const again = await h.signedWebhook({ id: 'evt_1', event: 'payment.captured', payload: { payment: { id: 'pay_a', orderId: gwId, amount: 299900 } } });
    expect(again.body.duplicate).toBe(true);
    const sameP = await h.signedWebhook({ id: 'evt_1b', event: 'payment.captured', payload: { payment: { id: 'pay_a', orderId: gwId, amount: 299900 } } });
    expect(sameP.body.outcome).toBe('already_recorded');
    const dup = await h.signedWebhook({ id: 'evt_2', event: 'payment.captured', payload: { payment: { id: 'pay_b', orderId: gwId, amount: 299900 } } });
    expect(dup.body.outcome).toBe('duplicate_payment');
    const late = await h.signedWebhook({ id: 'evt_3', event: 'payment.failed', payload: { payment: { id: 'pay_c', orderId: gwId } } });
    expect(late.body.outcome).toBe('ignored_already_paid');
    const unknown = await h.signedWebhook({ id: 'evt_4', event: 'payment.captured', payload: { payment: { id: 'pay_z', orderId: 'gw_order_unknown', amount: 1 } } });
    expect(unknown.body.outcome).toBe('unknown_order');
    const unknownRefund = await h.signedWebhook({ id: 'evt_5', event: 'refund.processed', payload: { refund: { id: 'rfnd_x' } } });
    expect(unknownRefund.body.outcome).toBe('unknown_refund');
    const refunds = expectStatus(await get('/admin/refunds', { token: finance.token, query: { status: 'pending_approval' } }), 200).body.items;
    const dupRefund = refunds.find((x) => x.duplicatePayment);
    expect(dupRefund).toBeDefined();
    expect((await post(`/admin/refunds/${dupRefund._id}/decision`, { token: finance.token, body: { decision: 'approve' } })).status).toBe(200);
    const summary = expectStatus(await get('/admin/finance/summary', { token: finance.token, query: { seasonId: w.season._id } }), 200).body;
    expect(summary.grossCollectedPaise).toBeGreaterThanOrEqual(299900 * 2);
    expect(summary.refundedPaise).toBeGreaterThanOrEqual(299900);
    const rec = expectStatus(await get('/admin/finance/reconciliation', { token: finance.token, query: { status: 'open', staleMinutes: 1 } }), 200).body;
    const ex = rec.exceptions.find((e) => e.type === 'amount_mismatch');
    expectStatus(await post(`/admin/finance/reconciliation/${ex._id}/resolve`, { token: finance.token, body: { note: 'Gateway test event' } }), 200);
    expect((await post(`/admin/finance/reconciliation/${ex._id}/resolve`, { token: finance.token, body: { note: 'again' } })).status).toBe(404);
  });

  test('last kit in a size goes to backorder when stock runs out', async () => {
    const kit = { productId: w.product._id, size: 'L', fulfilmentMethod: 'collection' };
    const a = await registerPlayer(w, { district: w.d1, name: 'Large One', kit });
    const b = await registerPlayer(w, { district: w.d1, name: 'Large Two', kit });
    const ca = expectStatus(await post(`/registrations/${a.registration._id}/checkout`, { token: a.token, headers: { 'Idempotency-Key': idem() } }), 201).body;
    const cb = expectStatus(await post(`/registrations/${b.registration._id}/checkout`, { token: b.token, headers: { 'Idempotency-Key': idem() } }), 201).body;
    for (const [c, t] of [[ca, a.token], [cb, b.token]]) {
      expectStatus(await post('/payments/verify', { token: t, body: { gatewayOrderId: c.checkout.gatewayOrderId, gatewayPaymentId: `pay_${c.order._id.slice(0, 6)}`, signature: h.signCheckout(c.checkout.gatewayOrderId, `pay_${c.order._id.slice(0, 6)}`) } }), 200);
    }
    const ob = expectStatus(await get(`/orders/${cb.order._id}`, { token: b.token }), 200).body;
    expect(ob.fulfilment.status).toBe('backorder');
    expectStatus(await patch(`/admin/orders/${cb.order._id}/fulfilment`, { token: w.admin.token, body: { status: 'paid_pending_dispatch', note: 'Restocked' } }), 200);
    const c = await registerPlayer(w, { district: w.d1, name: 'Large Three', kit });
    expect((await post(`/registrations/${c.registration._id}/checkout`, { token: c.token, headers: { 'Idempotency-Key': idem() } })).status).toBe(409);
  });
});

describe('fulfilment, exchanges and refunds', () => {
  test('delivery flow with tracking, then a size exchange', async () => {
    const p = await paidPlayer('Delivery Person');
    expect((await post(`/orders/${p.orderId}/exchange-request`, { token: p.token, body: { newSize: 'L', reason: 'Too small' } })).status).toBe(422);
    expect((await patch(`/admin/orders/${p.orderId}/fulfilment`, { token: w.admin.token, body: { status: 'delivered' } })).status).toBe(409);
    expectStatus(await patch(`/admin/orders/${p.orderId}/fulfilment`, { token: w.admin.token, body: { status: 'packed' } }), 200);
    expect((await patch(`/admin/orders/${p.orderId}/fulfilment`, { token: w.admin.token, body: { status: 'dispatched' } })).status).toBe(400);
    expect((await patch(`/admin/orders/${p.orderId}/fulfilment`, { token: w.admin.token, body: { status: 'collection_ready', collectionPoint: 'Hub' } })).status).toBe(422);
    expectStatus(await patch(`/admin/orders/${p.orderId}/fulfilment`, { token: w.admin.token, body: { status: 'dispatched', courier: 'BlueDart', trackingNumber: 'BD123' } }), 200);
    expectStatus(await patch(`/admin/orders/${p.orderId}/fulfilment`, { token: w.admin.token, body: { status: 'delivered', proofOfDelivery: 'Signed by player' } }), 200);
    const ex = expectStatus(await post(`/orders/${p.orderId}/exchange-request`, { token: p.token, body: { newSize: 'L', reason: 'Too small' } }), 200).body;
    expect(ex.fulfilment.status).toBe('exchange_requested');
    const packed = expectStatus(await patch(`/admin/orders/${p.orderId}/fulfilment`, { token: w.admin.token, body: { status: 'packed' } }), 200).body;
    expect(packed.size).toBe('L');
    const reg = expectStatus(await get(`/registrations/${p.registration._id}`, { token: p.token }), 200).body;
    expect(reg.status.kit).toBe('packed');
    const list = expectStatus(await get('/admin/orders', { token: finance.token, query: { seasonId: w.season._id, paymentStatus: 'paid', fulfilment: 'packed' } }), 200).body;
    expect(list.items.map((o) => o._id)).toContain(p.orderId);
    expect((await patch('/admin/orders/none/fulfilment', { token: w.admin.token, body: { status: 'packed' } })).status).toBe(404);
    expect((await post('/orders/none/exchange-request', { token: p.token, body: { newSize: 'L', reason: 'x' } })).status).toBe(404);
  });

  test('collection needs the code the player holds', async () => {
    const p = await paidPlayer('Collector Person', { productId: w.product._id, size: 'M', fulfilmentMethod: 'collection' });
    expectStatus(await patch(`/admin/orders/${p.orderId}/fulfilment`, { token: w.admin.token, body: { status: 'packed' } }), 200);
    expect((await patch(`/admin/orders/${p.orderId}/fulfilment`, { token: w.admin.token, body: { status: 'collection_ready' } })).status).toBe(400);
    const ready = expectStatus(await patch(`/admin/orders/${p.orderId}/fulfilment`, { token: w.admin.token, body: { status: 'collection_ready', collectionPoint: 'Central Hub desk' } }), 200).body;
    expect(ready.fulfilment.collectionCode).toBeUndefined();
    const adminView = expectStatus(await get(`/orders/${p.orderId}`, { token: w.admin.token }), 200).body;
    expect(adminView.fulfilment.collectionCode).toBeUndefined();
    const mine = expectStatus(await get(`/orders/${p.orderId}`, { token: p.token }), 200).body;
    expect(mine.fulfilment.collectionCode).toMatch(/^\d{6}$/);
    const wrong = mine.fulfilment.collectionCode === '000000' ? '111111' : '000000';
    expect((await patch(`/admin/orders/${p.orderId}/fulfilment`, { token: w.admin.token, body: { status: 'collected', collectionCode: wrong } })).status).toBe(400);
    expectStatus(await patch(`/admin/orders/${p.orderId}/fulfilment`, { token: w.admin.token, body: { status: 'collected', collectionCode: mine.fulfilment.collectionCode } }), 200);
  });

  test('small refunds process at once; large ones need a second person', async () => {
    const p = await paidPlayer('Refund Person');
    const small = expectStatus(await post(`/admin/orders/${p.orderId}/refunds`, { token: w.admin.token, body: { amountPaise: 50000, reason: 'Goodwill' } }), 201).body;
    expect(small.status).toBe('processed');
    let o = expectStatus(await get(`/orders/${p.orderId}`, { token: p.token }), 200).body;
    expect(o.paymentStatus).toBe('partially_refunded');
    const saved = config.refundApprovalThresholdPaise;
    config.refundApprovalThresholdPaise = 100000;
    try {
      const big = expectStatus(await post(`/admin/orders/${p.orderId}/refunds`, { token: w.admin.token, body: { amountPaise: 200000, reason: 'Withdrawal' } }), 201).body;
      expect(big.status).toBe('pending_approval');
      expect((await post(`/admin/orders/${p.orderId}/refunds`, { token: w.admin.token, body: { amountPaise: 60000, reason: 'Over' } })).status).toBe(422);
      expect((await post(`/admin/refunds/${big._id}/decision`, { token: w.admin.token, body: { decision: 'approve' } })).status).toBe(403);
      const rej = expectStatus(await post(`/admin/refunds/${big._id}/decision`, { token: finance.token, body: { decision: 'reject', reason: 'Policy window passed' } }), 200).body;
      expect(rej.status).toBe('rejected');
      expect((await post(`/admin/refunds/${big._id}/decision`, { token: finance.token, body: { decision: 'approve' } })).status).toBe(409);
      const big2 = expectStatus(await post(`/admin/orders/${p.orderId}/refunds`, { token: w.admin.token, body: { amountPaise: 249900, reason: 'Full withdrawal' } }), 201).body;
      const done = expectStatus(await post(`/admin/refunds/${big2._id}/decision`, { token: finance.token, body: { decision: 'approve', reason: 'Within window' } }), 200).body;
      expect(done.status).toBe('processed');
    } finally { config.refundApprovalThresholdPaise = saved; }
    o = expectStatus(await get(`/orders/${p.orderId}`, { token: p.token }), 200).body;
    expect(o.paymentStatus).toBe('refunded');
    const receipt = expectStatus(await get(`/orders/${p.orderId}/receipt`, { token: p.token }), 200).body;
    expect(receipt.creditNotes).toHaveLength(2);
    const rf = expectStatus(await get('/admin/refunds', { token: finance.token, query: { status: 'processed' } }), 200).body.items.find((x) => x.orderId === p.orderId);
    const confirm = await h.signedWebhook({ id: `evt_r_${rf._id}`, event: 'refund.processed', payload: { refund: { id: rf.gatewayRefundId } } });
    expect(confirm.body.outcome).toBe('refund_confirmed');
    expect((await post(`/admin/orders/${p.orderId}/refunds`, { token: w.admin.token, body: { amountPaise: 1, reason: 'x' } })).status).toBe(422);
    expect((await post('/admin/orders/none/refunds', { token: w.admin.token, body: { amountPaise: 1, reason: 'x' } })).status).toBe(404);
    expect((await post('/admin/refunds/none/decision', { token: finance.token, body: { decision: 'approve' } })).status).toBe(404);
    const fan = await h.otpUser('fan');
    expect((await get('/admin/finance/summary', { token: fan.token })).status).toBe(403);
  });
});
