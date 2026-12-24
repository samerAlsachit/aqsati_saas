import { createPayment } from '@aqsati/shop-core';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { actor, seedTenant, startStack, TestDevice, waitFor, type SeededTenant, type Stack } from '../support/stack.js';
import { fillWithCustomers } from '../support/volume.js';

// ADR-0010: every customer of a collector is one bucket, and the service has a limit.
let stack: Stack;
let shop: SeededTenant;

beforeAll(async () => {
  stack = await startStack();
  shop = await seedTenant(stack.owner);
  await fillWithCustomers(stack, shop, 900, { paid: 2, assigned: 800 });
});
afterAll(() => stack.close());

it('a collector with 800 customers gets all of them, and only them, and goes on working', async () => {
  const device = await TestDevice.open(stack, shop.collector1);
  await device.sync(50_000);
  const count = async (table: string) => (await device.rows<{ n: number }>(`SELECT count(*) AS n FROM ${table}`))[0]!.n;
  expect([await count('customers'), await count('contracts'), await count('installments'), await count('payments')]).toEqual([800, 800, 9_600, 1_600]);
  expect(await count('ps_buckets')).toBeGreaterThan(800);
  const [contract] = await device.rows<{ id: string }>('SELECT id FROM contracts LIMIT 1');
  await createPayment(device.ops, actor(shop.users.collector1), { contractId: contract!.id, amount: 83_250n, cashBoxId: device.info.cashBoxId });
  await device.sync();
  await waitFor(async () => (await device.rows('SELECT id FROM payment_allocations WHERE contract_id = ?', [contract!.id])).length === 3, 'the allocation from the server');
  await device.close();
});
