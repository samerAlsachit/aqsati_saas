import type { OperationInput } from '@aqsati/contracts';
import { assignCollector } from '@aqsati/dev';
import { cancelContract, createPayment } from '@aqsati/shop-core';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from 'vitest';
import { contractOnServer, expectSameAsServer, reviewsOnServer, sellOnInstallments, type Sold } from '../support/scenario.js';
import { actor, seedTenant, serverRows, startStack, TestDevice, type SeededTenant, type Stack } from '../support/stack.js';

// sync-rules.md section 3, the other cases: what a shop printed is kept, and a person looks at it.
let stack: Stack;
let shop: SeededTenant;
let device: TestDevice;
let sold: Sold;
const others: TestDevice[] = [];

beforeAll(async () => void (stack = await startStack()));
afterAll(() => stack?.close());
beforeEach(async () => {
  shop = await seedTenant(stack.owner);
  device = await TestDevice.open(stack, shop.shop1);
  await device.sync();
  sold = await sellOnInstallments(shop, device);
  await device.sync();
});
afterEach(async () => {
  await Promise.all([device, ...others.splice(0)].map((d) => d.close()));
});

const open = async (info: SeededTenant['shop1']) => {
  const other = await TestDevice.open(stack, info);
  others.push(other);
  await other.sync();
  return other;
};
const pay = (from: TestDevice, user = shop.users.cashier, cashBoxId = from.info.cashBoxId) => createPayment(from.ops, actor(user), { contractId: sold.contractId, amount: 83_250n, cashBoxId });
const types = async () => (await reviewsOnServer(stack, shop.id)).map((r) => r.type);

/** A program with a mistake, or a changed one: the operation is real except for one value. */
const tamper = (type: string, change: (operation: OperationInput) => void, target = device) => {
  target.onUpload = (_url, init, next) => {
    const operation = JSON.parse(init.body as string) as OperationInput;
    if (operation.op_type === type) change(operation);
    init.body = JSON.stringify(operation);
    return next();
  };
};
const rows = (operation: OperationInput, table: string) => operation.changes.filter((c) => c.table === table).map((c) => c.data as Record<string, number | string>);

it('a receipt number used twice: both payments count, and a review opens', async () => {
  const first = await pay(device);
  await device.sync();
  tamper('payment.create', (o) => (rows(o, 'payments')[0]!.receipt_no = first.receiptNo));
  await pay(device);
  await device.sync();
  expect(await types()).toEqual(['DUPLICATE_RECEIPT_NO']);
  expect(await contractOnServer(stack, shop.id, sold.contractId)).toMatchObject({ allocated: 166_500, outstanding: 832_500 });
  await expectSameAsServer(stack, shop.id, [device], expect);
});

it('a collector collects offline after the customer moved to another: accepted, divided and reviewed', async () => {
  await assignCollector(stack.owner, shop.id, shop.users.collector1.id, [sold.customerId]);
  const collector = await open(shop.collector1);
  await collector.offline();
  const { paymentId } = await pay(collector, shop.users.collector1);
  await assignCollector(stack.owner, shop.id, shop.users.collector1.id, [sold.customerId], false);
  await assignCollector(stack.owner, shop.id, shop.users.collector2.id, [sold.customerId]);
  await collector.sync();
  expect(await types()).toEqual(['COLLECTOR_NOT_ASSIGNED']);
  expect(await contractOnServer(stack, shop.id, sold.contractId)).toMatchObject({ allocated: 83_250 });
  // The customer is gone from this phone, but not the money it holds.
  expect(await collector.rows('SELECT id FROM customers')).toEqual([]);
  expect(await collector.rows('SELECT id FROM payments')).toEqual([{ id: paymentId }]);
});

it('a collector cannot save into the drawer of the shop, and if it is sent anyway it is accepted and reviewed', async () => {
  await assignCollector(stack.owner, shop.id, shop.users.collector1.id, [sold.customerId]);
  const collector = await open(shop.collector1);
  await expect(pay(collector, shop.users.collector1, shop.shop1.cashBoxId)).rejects.toThrow('NO_CASH_BOX');
  expect(await collector.rows('SELECT id FROM payments')).toEqual([]);
  tamper('payment.create', (o) => (rows(o, 'payments')[0]!.cash_box_id = shop.shop1.cashBoxId), collector);
  await pay(collector, shop.users.collector1);
  await collector.sync();
  expect(await types()).toEqual(['CASH_BOX_MISMATCH']);
  expect(await contractOnServer(stack, shop.id, sold.contractId)).toMatchObject({ allocated: 83_250 });
});

it('two devices cancel the same contract: one has an effect, and the other is kept and reviewed', async () => {
  const other = await open(shop.shop2);
  await Promise.all([device.offline(), other.offline()]);
  for (const d of [device, other]) await cancelContract(d.ops, actor(shop.users.manager), { contractId: sold.contractId, reason: 'رجع الجهاز' });
  await device.sync();
  await other.sync();
  await device.sync();
  expect(await types()).toEqual(['DOUBLE_CLOSE']);
  expect(await contractOnServer(stack, shop.id, sold.contractId)).toMatchObject({ status: 'cancelled', adjusted: 999_000, outstanding: 0 });
  expect(await serverRows(stack, shop.id, 'SELECT id FROM contract_events')).toHaveLength(2);
  await expectSameAsServer(stack, shop.id, [device, other], expect);
});

it('a cancellation for more than is owed closes the contract, never below zero, and is reviewed', async () => {
  tamper('contract.cancel', (o) => (rows(o, 'contract_adjustments')[0]!.amount_minor = 1_000_000));
  await cancelContract(device.ops, actor(shop.users.manager), { contractId: sold.contractId, reason: 'رجع الجهاز' });
  await device.sync();
  expect(await types()).toEqual(['ADJUSTMENT_UNABSORBED']);
  expect(await contractOnServer(stack, shop.id, sold.contractId)).toMatchObject({ status: 'cancelled', adjusted: 999_000, outstanding: 0 });
});

it('a printed contract with other installments, or other stock, is saved as printed and reviewed', async () => {
  tamper('contract.create', (o) => {
    const regular = rows(o, 'installments');
    regular[0]!.amount_minor = 83_500;
    regular[1]!.amount_minor = 83_000;
    rows(o, 'stock_movements')[0]!.qty_delta = -2;
  });
  const second = await sellOnInstallments(shop, device);
  await device.sync();
  expect((await types()).sort()).toEqual(['SCHEDULE_MISMATCH', 'STOCK_MISMATCH']);
  expect(await contractOnServer(stack, shop.id, second.contractId)).toMatchObject({ status: 'active', outstanding: 999_000 });
  expect(await serverRows(stack, shop.id, 'SELECT amount_minor::int AS amount FROM installments WHERE contract_id = $1 AND seq < 3 ORDER BY seq', [second.contractId])).toEqual([{ amount: 83_500 }, { amount: 83_000 }]);
});
