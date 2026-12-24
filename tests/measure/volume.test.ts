import { statSync } from 'node:fs';
import path from 'node:path';
import { createCustomer, createPayment, customerDetail, customerPayments, loadContract, openLocalDatabase, queueState, recentPayments, searchCustomers } from '@aqsati/shop-core';
import { expect, it } from 'vitest';
import { actor, seedTenant, startStack, TestDevice, waitFor } from '../support/stack.js';
import { fillWithCustomers } from '../support/volume.js';

// `CUSTOMERS=20000 pnpm measure` is the size of the requirement and takes several minutes.
const customers = Number(process.env.CUSTOMERS ?? 2_000);

const report = (line: string) => console.log(`> ${line}`);

/** The slowest of many calls matters to the person who waits. */
async function timed(name: string, times: number, work: (i: number) => Promise<unknown>): Promise<number> {
  const all: number[] = [];
  for (let i = 0; i < times; i++) {
    const started = performance.now();
    await work(i);
    all.push(performance.now() - started);
  }
  all.sort((a, b) => a - b);
  const p95 = all[Math.ceil(times * 0.95) - 1]!;
  report(`${name}: median ${all[times >> 1]!.toFixed(1)}ms, p95 ${p95.toFixed(1)}ms, max ${all.at(-1)!.toFixed(1)}ms`);
  return p95;
}

it(`a shop with ${customers} customers`, async () => {
  const stack = await startStack();
  const shop = await seedTenant(stack.owner);
  const seconds = (from: number) => `${((performance.now() - from) / 1000).toFixed(1)}s`;
  const { rows } = await fillWithCustomers(stack, shop, customers);
  report(`rows on the server: ${rows}`);

  let device = await TestDevice.open(stack, shop.shop1);
  let started = performance.now();
  // Includes the replication into PowerSync, which a real shop does not wait for.
  await device.online();
  await waitFor(async () => (await device.rows<{ n: number }>('SELECT count(*) AS n FROM payment_allocations'))[0]!.n === customers * 10, 'the whole shop', 40 * 60_000);
  report(`first sync with replication: ${seconds(started)}`);
  await device.close();

  device = await TestDevice.open(stack, shop.shop2);
  started = performance.now();
  await device.online();
  await device.db.waitForFirstSync(AbortSignal.timeout(20 * 60_000));
  report(`first sync: ${seconds(started)}`);
  expect((await device.rows<{ n: number }>('SELECT count(*) AS n FROM payments'))[0]!.n).toBe(customers * 10);
  const file = path.join(device.directory, `${device.info.deviceId}.db`);
  await device.db.close();
  report(`database file: ${(statSync(file).size / 2 ** 20).toFixed(0)} MB`);

  started = performance.now();
  const reopened = await openLocalDatabase({ directory: device.directory, filename: `${device.info.deviceId}.db`, key: device.key });
  report(`open: ${seconds(started)}`);
  await reopened.close();

  device = await TestDevice.open(stack, shop.shop2, device);
  const ids = await device.rows<{ customer_id: string; id: string }>('SELECT id, customer_id FROM contracts ORDER BY id LIMIT 60');
  const texts = ['ا', 'احمد', 'محمد جاسم', 'زينب عبد الله الزيدي', '0770', '07712', 'کاروان', 'لا يوجد أحد', '', 'الموسوي علي'];
  const search = await timed('search', 60, (i) => searchCustomers(device.db, texts[i % texts.length]!));
  const open = await timed('open a customer', 60, async (i) => {
    const id = ids[i]!.customer_id;
    await Promise.all([customerDetail(device.db, id), customerPayments(device.db, id), loadContract(device.db, ids[i]!.id)]);
  });
  const recent = await timed('recent payments', 20, () => recentPayments(device.db));
  await timed('state of the queue', 20, () => queueState(device.db));
  const cashier = actor(shop.users.cashier);
  await timed('save a payment', 20, (i) => createPayment(device.ops, cashier, { contractId: ids[i]!.id, amount: 250n, cashBoxId: device.info.cashBoxId }));
  await timed('save a customer', 20, (i) => createCustomer(device.ops, cashier, { fullName: `زبون جديد ${i}` }));
  expect(search).toBeLessThan(200);
  expect(open).toBeLessThan(200);
  expect(recent).toBeLessThan(200);

  started = performance.now();
  await device.sync(120_000);
  report(`upload of those 40 operations and the answer: ${seconds(started)}`);
  await device.close();
  await stack.close();
}, 55 * 60_000);
