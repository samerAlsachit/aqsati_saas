import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { createCustomer, openLocalDatabase, searchCustomers, updateCustomer } from '@aqsati/shop-core';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { contractOnServer, sellOnInstallments } from '../support/scenario.js';
import { actor, seedTenant, startStack, TestDevice, type SeededTenant, type Stack } from '../support/stack.js';

let stack: Stack;
let shop: SeededTenant;
beforeAll(async () => {
  stack = await startStack();
  shop = await seedTenant(stack.owner);
});
afterAll(() => stack?.close());

const filename = (device: TestDevice) => `${device.info.deviceId}.db`;

it('is encrypted, durable, and opens again only with its key', async () => {
  const device = await TestDevice.open(stack, shop.shop1);
  await device.sync();
  await device.offline();
  await createCustomer(device.ops, actor(shop.users.cashier), { fullName: 'PLAINTEXT-MARKER', phones: ['07709998877'] });
  expect(await device.db.writeLock((tx) => tx.getAll('PRAGMA synchronous'))).toEqual([{ synchronous: 2 }]);

  const file = path.join(device.directory, filename(device));
  // The write-ahead log exists only while the database is open.
  for (const suffix of ['', '-wal']) {
    const bytes = readFileSync(file + suffix);
    expect(bytes.length).toBeGreaterThan(0);
    for (const text of ['SQLite format 3', 'PLAINTEXT-MARKER', '9647709998877', 'CREATE TABLE', 'client_operations']) expect(bytes.includes(text), `${suffix || 'file'}: ${text}`).toBe(false);
  }
  await device.close(false);
  await expect(openLocalDatabase({ directory: device.directory, filename: filename(device), key: 'f'.repeat(64) })).rejects.toThrow();

  // The third opening matters: the documented way to set the key works only once (ADR-0017).
  for (let i = 0; i < 2; i++) {
    const again = await TestDevice.open(stack, shop.shop1, device);
    expect(await again.ops.pendingCount()).toBe(1);
    expect(await searchCustomers(again.db, 'plaintext')).toHaveLength(1);
    if (i === 1) {
      await again.sync();
      expect(again.results).toMatchObject([{ result: 'applied' }]);
    }
    await again.close(i === 1);
  }
});

it('keeps every confirmed payment and no half payment when the program is killed', async () => {
  const setup = await TestDevice.open(stack, shop.shop2);
  await setup.sync();
  const sold = await sellOnInstallments(shop, setup);
  await setup.sync();
  await setup.close(false);

  const confirmed: string[] = [];
  const argument = JSON.stringify({ directory: setup.directory, filename: filename(setup), key: setup.key, deviceId: shop.shop2.deviceId, userId: shop.users.cashier.id, contractId: sold.contractId, cashBoxId: shop.shop2.cashBoxId });
  for (let round = 0; round < 6; round++) {
    const child = spawn(process.execPath, ['tests/support/killed-writer.mjs', argument], { stdio: ['ignore', 'pipe', 'inherit'] });
    let output = '';
    await new Promise<void>((resolve) => {
      child.stdout.on('data', (chunk: Buffer) => {
        // Killed at a different moment of a write in every round.
        if (output === '') setTimeout(() => child.kill('SIGKILL'), 60 + round * 37);
        output += chunk.toString();
      });
      child.on('close', () => resolve());
    });
    confirmed.push(...output.split('\n').slice(0, -1));
  }
  expect(confirmed.length).toBeGreaterThan(20);

  const device = await TestDevice.open(stack, shop.shop2, setup);
  const saved = await device.rows<{ receipt_no: string }>('SELECT receipt_no FROM payments ORDER BY receipt_no');
  const receipts = saved.map((r) => r.receipt_no);
  expect(new Set(receipts).size).toBe(receipts.length);
  expect(receipts).toEqual(expect.arrayContaining(confirmed));
  // One more than confirmed is possible in each round: saved, and killed before it was printed.
  expect(receipts.length - confirmed.length).toBeLessThanOrEqual(6);
  expect(receipts).toEqual(receipts.map((_, i) => `B1-D2-${String(i + 1).padStart(6, '0')}`));
  expect(await device.ops.pendingCount()).toBe(receipts.length);

  await device.sync();
  expect(device.results.filter((r) => r.result !== 'applied')).toEqual([]);
  const server = await contractOnServer(stack, shop.id, sold.contractId);
  expect(server.payments).toHaveLength(receipts.length);
  expect(server.allocated).toBe(250 * receipts.length);
  await device.close();
});

it('finds customers by any part of the name or phone, and follows every change', async () => {
  const device = await TestDevice.open(stack, shop.office);
  await device.sync();
  const cashier = actor(shop.users.cashier);
  const id = await createCustomer(device.ops, cashier, { fullName: 'فاطمة عبد الزهرة', phones: ['٠٧٨٠ ٥٥٥ ٤٤٣٣'] });
  const found = async (text: string) => (await searchCustomers(device.db, text)).some((c) => c.id === id);
  for (const text of ['فاطمه', 'زهره', 'الزهرة فاطمة', '0780555', '5554433', '٥٥٥٤']) expect([text, await found(text)]).toEqual([text, true]);
  for (const text of ['محمد', '0780 999', '%', '_']) expect([text, await found(text)]).toEqual([text, false]);
  const [phone] = await device.rows<{ id: string }>('SELECT id FROM customer_phones WHERE customer_id = ?', [id]);
  await updateCustomer(device.ops, cashier, id, { fullName: 'زينب', removePhoneIds: [phone!.id], addPhones: ['07701231234'] });
  expect([await found('فاطمة'), await found('5554433'), await found('زينب'), await found('1231234')]).toEqual([false, false, true, true]);
  // The server's copy replaces the local rows. The index must stay the same.
  await device.sync();
  expect([await found('فاطمة'), await found('5554433'), await found('زينب'), await found('1231234')]).toEqual([false, false, true, true]);
  await device.close();
});
