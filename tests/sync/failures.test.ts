import { PaymentsService } from '@aqsati/api/app';
import { attention, cancelContract, createCustomer, createPayment, queueState, resolveReview, updateCustomer } from '@aqsati/shop-core';
import { uuidv7 } from 'uuidv7';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from 'vitest';
import { contractOnServer, expectSameAsServer, reviewsOnServer, sellOnInstallments, type Sold } from '../support/scenario.js';
import { actor, asTenantOwner, envelope, post, seedTenant, serverRows, startStack, TestDevice, waitFor, type SeededTenant, type Stack } from '../support/stack.js';

// docs/testing.md section 4.
let stack: Stack;
let shop: SeededTenant;
let device: TestDevice;
let sold: Sold;
beforeAll(async () => void (stack = await startStack()));
afterAll(() => stack?.close());
beforeEach(async () => {
  shop = await seedTenant(stack.owner);
  device = await TestDevice.open(stack, shop.shop1);
  await device.sync();
  sold = await sellOnInstallments(shop, device);
  await device.sync();
  device.results.length = 0;
});
afterEach(() => device?.close());

const pay = (amount: bigint) => createPayment(device.ops, actor(shop.users.cashier), { contractId: sold.contractId, amount, cashBoxId: device.info.cashBoxId });
const amounts = async () => (await contractOnServer(stack, shop.id, sold.contractId)).payments.map((p) => p.amount);

it('internet lost before the request arrives: nothing happened, and it is sent again', async () => {
  let lost = 0;
  device.onUpload = async (_url, _init, next) => {
    if (lost++ < 2) throw new TypeError('fetch failed');
    return next();
  };
  await pay(83_250n);
  await waitFor(() => lost >= 1, 'the first try');
  expect(await amounts()).toEqual([]);
  await device.sync();
  expect(lost).toBe(3);
  expect(await amounts()).toEqual([83_250]);
});

it('internet lost after the server saved and before the answer: nothing is repeated', async () => {
  let tries = 0;
  device.onUpload = async (_url, _init, next) => {
    const response = await next();
    if (tries++ === 0) throw new TypeError('connection reset');
    return response;
  };
  const receipt = await pay(83_250n);
  await device.sync();
  expect(tries).toBe(2);
  expect(device.results).toMatchObject([{ result: 'applied', duplicate: true }]);
  const server = await contractOnServer(stack, shop.id, sold.contractId);
  expect(server.payments.map((p) => p.id)).toEqual([receipt.paymentId]);
  expect(server.allocated).toBe(83_250);
  await expectSameAsServer(stack, shop.id, [device], expect);
});

it('the same operation ten times at once has one effect, and other content under its id is refused', async () => {
  const info = shop.shop2;
  const id = uuidv7();
  const row = { table: 'customers', op: 'PUT' as const, id, data: { full_name: 'مرة واحدة', mother_name: null, address: null, landmark: null, archived: 0 } };
  const message = envelope(info, shop.users.cashier, 'customer.create', [row]);
  const answers = await Promise.all(Array.from({ length: 10 }, () => post(stack, info, message)));
  expect(answers.map((r) => [r.status, r.body.result])).toEqual(Array.from({ length: 10 }, () => [200, 'applied']));
  expect(answers.filter((r) => !r.body.duplicate)).toHaveLength(1);
  expect(await serverRows(stack, shop.id, 'SELECT id FROM customers WHERE id = $1', [id])).toHaveLength(1);

  const other = { ...message, changes: [{ ...row, data: { ...row.data, full_name: 'اسم آخر' } }] };
  for (let i = 0; i < 2; i++) expect((await post(stack, info, other)).body).toMatchObject({ result: 'rejected', code: 'IDEMPOTENCY_MISMATCH' });
  expect(await serverRows(stack, shop.id, 'SELECT full_name FROM customers WHERE id = $1', [id])).toEqual([{ full_name: 'مرة واحدة' }]);
  // Both versions are kept, the refused one only once.
  expect(await serverRows(stack, shop.id, `SELECT code, payload->'changes'->0->'data'->>'full_name' AS name FROM rejected_operations`)).toEqual([{ code: 'IDEMPOTENCY_MISMATCH', name: 'اسم آخر' }]);
});

it('a refused operation in the middle does not stop the ones after it, and keeps all its data', async () => {
  await device.offline();
  await pay(1_000n);
  // A cashier without a manager's approval.
  await cancelContract(device.ops, actor(shop.users.cashier), { contractId: sold.contractId, reason: 'بدون موافقة' });
  const customerId = await createCustomer(device.ops, actor(shop.users.cashier), { fullName: 'بعد المرفوضة' });
  await device.sync();
  expect(device.results.map((r) => [r.result, r.code])).toEqual([['applied', undefined], ['rejected', 'APPROVAL_REQUIRED'], ['applied', undefined]]);
  const server = await contractOnServer(stack, shop.id, sold.contractId);
  expect(server).toMatchObject({ status: 'active', allocated: 1_000, adjusted: 0 });
  const [refused] = await device.rows<{ code: string; payload: string }>('SELECT code, payload FROM rejected_operations');
  expect(refused!.code).toBe('APPROVAL_REQUIRED');
  expect(JSON.parse(refused!.payload)).toMatchObject({ op_type: 'contract.cancel', changes: [{ table: 'contract_events', data: { reason: 'بدون موافقة' } }, { table: 'contract_adjustments', data: { amount_minor: 998_000 } }] });
  // What the shop sees on its screen, until a manager closes it.
  const [shown] = await attention(device.ops.db);
  expect(shown).toMatchObject({ subject: 'rejected', code: 'APPROVAL_REQUIRED', op_type: 'contract.cancel' });
  expect(await queueState(device.ops.db)).toMatchObject({ pending: 0, attention: 1 });
  await resolveReview(device.ops, actor(shop.users.manager), { subject: 'rejected', id: shown!.id, note: 'أعيد الإلغاء بموافقة المدير' });
  await device.sync();
  expect(await attention(device.ops.db)).toEqual([]);
  // The device takes back what it showed before the answer came.
  expect(await device.rows('SELECT id FROM contract_events')).toEqual([]);
  expect(await device.rows('SELECT id FROM customers WHERE id = ?', [customerId])).toHaveLength(1);
  await expectSameAsServer(stack, shop.id, [device], expect);
});

it('a payment on a contract that was refused is kept with its money and shown first', async () => {
  device.onUpload = (_url, init, next) => {
    const operation = JSON.parse(init.body as string) as { op_type: string; changes: { table: string; data: Record<string, unknown> }[] };
    // A contract without its lines cannot be saved.
    if (operation.op_type === 'contract.create') operation.changes = operation.changes.filter((c) => c.table !== 'contract_lines');
    init.body = JSON.stringify(operation);
    return next();
  };
  await device.offline();
  const refused = await sellOnInstallments(shop, device);
  await createPayment(device.ops, actor(shop.users.cashier), { contractId: refused.contractId, amount: 83_250n, cashBoxId: device.info.cashBoxId });
  const kept = await pay(83_250n);
  await device.sync();
  expect(device.results.slice(-3).map((r) => [r.result, r.code])).toEqual([['rejected', 'MALFORMED'], ['rejected', 'PARENT_MISSING'], ['applied', undefined]]);
  expect(await device.rows('SELECT id FROM payments')).toEqual([{ id: kept.paymentId }]);
  const shown = await attention(device.ops.db);
  expect(shown.map((r) => [r.code, r.severity])).toEqual([['PARENT_MISSING', 'high'], ['MALFORMED', 'normal']]);
  expect(JSON.parse(shown[0]!.details)).toMatchObject({ changes: [{ table: 'payments', data: { amount_minor: 83_250 } }] });
});

it('a mistake in the server moves the operation out of the queue after five tries, and nothing is lost', async () => {
  const service = stack.app.get(PaymentsService);
  const original = service.record.bind(service);
  let calls = 0;
  service.record = async () => {
    calls++;
    throw new Error('a mistake in the code');
  };
  try {
    await pay(83_250n);
    await createCustomer(device.ops, actor(shop.users.cashier), { fullName: 'بعد الخطأ' });
    await device.sync();
  } finally {
    service.record = original;
  }
  expect(calls).toBe(5);
  expect(device.results.map((r) => [r.result, r.code])).toEqual([['rejected', 'SERVER_ERROR'], ['applied', undefined]]);
  expect(await serverRows(stack, shop.id, 'SELECT code, has_money FROM rejected_operations')).toEqual([{ code: 'SERVER_ERROR', has_money: true }]);
  const [full] = await serverRows<{ payload: { changes: { data: { amount_minor: number } }[] }; error: string }>(stack, shop.id, 'SELECT payload, error FROM rejected_operation_payloads');
  expect([full!.payload.changes[0]!.data.amount_minor, full!.error]).toEqual([83_250, 'a mistake in the code']);
  expect(await amounts()).toEqual([]);
});

it('a token that expired during the upload is renewed and the upload goes on', async () => {
  const before = device.tokensAsked;
  device.nextToken = await stack.signer.signDevice(device.info, '-1m');
  await pay(83_250n);
  await device.sync();
  expect(device.tokensAsked - before).toBeGreaterThanOrEqual(2);
  expect(await amounts()).toEqual([83_250]);
});

it('a suspended device cannot change anything, and what it sent is kept', async () => {
  await device.offline();
  await pay(83_250n);
  await asTenantOwner(stack.owner, shop.id, (c) => c.query(`UPDATE devices SET status = 'suspended' WHERE id = $1`, [device.info.deviceId]));
  await device.sync();
  expect(device.results).toMatchObject([{ result: 'rejected', code: 'DEVICE_SUSPENDED' }]);
  expect(await amounts()).toEqual([]);
  expect(await serverRows(stack, shop.id, 'SELECT has_money FROM rejected_operations')).toEqual([{ has_money: true }]);
  // After it hears about it, the device refuses new work itself.
  await expect(pay(1_000n)).rejects.toThrow('DEVICE_SUSPENDED');
});

it('a payment by an employee who is not enrolled is saved and marked, never refused', async () => {
  await createPayment(device.ops, actor(shop.users.accountant), { contractId: sold.contractId, amount: 83_250n, cashBoxId: device.info.cashBoxId });
  await device.sync();
  expect(device.results).toMatchObject([{ result: 'applied_with_review', reviews: ['ACTOR_NOT_PERMITTED'] }]);
  expect(await amounts()).toEqual([83_250]);
  expect(await attention(device.ops.db)).toMatchObject([{ subject: 'review', code: 'ACTOR_NOT_PERMITTED' }]);
});

it('a gap in the numbers of a device opens a review', async () => {
  const row = (id: string) => ({ table: 'customers', op: 'PUT' as const, id, data: { full_name: 'x', mother_name: null, address: null, landmark: null, archived: 0 } });
  const send = (seq: number) => post(stack, shop.shop2, envelope(shop.shop2, shop.users.cashier, 'customer.create', [row(uuidv7())], { device_seq: seq }));
  expect((await send(1)).body.reviews).toEqual([]);
  expect((await send(3)).body).toMatchObject({ result: 'applied_with_review', reviews: ['DEVICE_SEQ_GAP'] });
  expect((await reviewsOnServer(stack, shop.id))[0]).toMatchObject({ severity: 'high', details: { expected: 2, received: 3 } });
});

it('a wrong clock does not win over a later change, once the device has been online', async () => {
  const other = await TestDevice.open(stack, shop.shop2);
  other.clockSkewMs = 3 * 3_600_000;
  await other.sync();
  const cashier = actor(shop.users.cashier);
  await createCustomer(other.ops, cashier, { fullName: 'قياس الساعة' });
  await other.sync();
  await Promise.all([other.offline(), device.offline()]);

  // The clock of the other device says three hours later, but its change is the older one.
  await updateCustomer(other.ops, cashier, sold.customerId, { address: 'الأقدم' });
  await new Promise((resolve) => setTimeout(resolve, 1_500));
  await updateCustomer(device.ops, cashier, sold.customerId, { address: 'الأحدث' });
  await device.sync();
  await other.sync();
  expect(await serverRows(stack, shop.id, 'SELECT address FROM customers WHERE id = $1', [sold.customerId])).toEqual([{ address: 'الأحدث' }]);

  // A clock that goes back is noticed, and the operation says so.
  other.clockSkewMs = 0;
  let sent: { clock_suspect?: number } = {};
  other.onUpload = (_url, init, next) => {
    sent = JSON.parse(init.body as string) as typeof sent;
    return next();
  };
  await createCustomer(other.ops, cashier, { fullName: 'ساعة راجعة' });
  await other.sync();
  expect(sent.clock_suspect).toBe(1);
  await other.close();
});
