import { createCustomer, searchCustomers } from '@aqsati/shop-core';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { actor, seedTenant, startStack, TestDevice, type SeededTenant, type Stack } from '../support/stack.js';

let stack: Stack;
let shop: SeededTenant;
let a: TestDevice;
let b: TestDevice;

beforeAll(async () => {
  stack = await startStack();
  shop = await seedTenant(stack.owner);
  [a, b] = await Promise.all([TestDevice.open(stack, shop.shop1), TestDevice.open(stack, shop.shop2)]);
});
afterAll(async () => {
  await Promise.all([a?.close(), b?.close()]);
  await stack?.close();
});

it('a customer written offline on one device reaches the other one', async () => {
  await Promise.all([a.sync(), b.sync()]);
  await a.offline();
  await createCustomer(a.ops, actor(shop.users.cashier), { fullName: 'أحمد علي', phones: ['0770 123 4567'] });
  expect(await a.ops.pendingCount()).toBe(1);
  expect(await searchCustomers(a.db, 'احمد')).toHaveLength(1);

  await a.sync();
  expect(a.results).toMatchObject([{ result: 'applied', reviews: [] }]);
  await b.sync();
  expect(await searchCustomers(b.db, '0770123')).toMatchObject([{ full_name: 'أحمد علي', phones: '+9647701234567' }]);
});
