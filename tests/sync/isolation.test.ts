import { syncedTables } from '@aqsati/contracts';
import { assignCollector } from '@aqsati/dev';
import { createPayment, createPurchase } from '@aqsati/shop-core';
import { exportJWK, generateKeyPair, SignJWT } from 'jose';
import { uuidv7 } from 'uuidv7';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { fillTenant, type Filled } from '../support/scenario.js';
import { actor, seedTenant, serverRows, startStack, TestDevice, waitFor, type SeededDevice, type SeededTenant, type Stack } from '../support/stack.js';

// The sync rules are a wall of their own: PowerSync reads the database without row level security.
let stack: Stack;
let a: SeededTenant;
let b: SeededTenant;
let data: Filled;
let office: TestDevice;
const opened: TestDevice[] = [];
const open = async (info: SeededDevice) => {
  const device = await TestDevice.open(stack, info);
  opened.push(device);
  return device;
};

beforeAll(async () => {
  stack = await startStack();
  [a, b] = [await seedTenant(stack.owner, 'A'), await seedTenant(stack.owner, 'B')];
  office = await open(a.office);
  const other = await open(b.office);
  [data] = await Promise.all([fillTenant(stack, a, office), fillTenant(stack, b, other)]);
  // A second collector with a customer, money and a refused operation of their own.
  await assignCollector(stack.owner, a.id, a.users.collector2.id, [data.otherCustomerId]);
  await office.sync();
});
afterAll(async () => {
  await Promise.all(opened.map((d) => d.close()));
  await stack?.close();
});

const tableNames = Object.keys(syncedTables) as (keyof typeof syncedTables)[];

/** The raw download, before any table or view of the client: nothing of the tenant may be anywhere in it. */
const mentions = async (device: TestDevice, text: string) => (await device.rows<{ n: number }>(`SELECT count(*) AS n FROM ps_oplog WHERE data LIKE ? OR row_id LIKE ?`, [`%${text}%`, `%${text}%`]))[0]!.n;
const count = async (device: TestDevice, table: string) => (await device.rows<{ n: number }>(`SELECT count(*) AS n FROM ${table}`))[0]!.n;

async function idsOnDevice(device: TestDevice, table: string): Promise<string[]> {
  return (await device.rows<{ id: string }>(`SELECT id FROM ${table} ORDER BY id`)).map((r) => r.id);
}
async function idsOnServer(tenantId: string, table: string, where = 'true', params: unknown[] = []): Promise<string[]> {
  return (await serverRows<{ id: string }>(stack, tenantId, `SELECT id FROM ${table} WHERE ${where} ORDER BY id`, params)).map((r) => r.id);
}

it('a shop device receives every row of its shop and none of another shop', async () => {
  for (const table of tableNames) {
    const expected = await idsOnServer(a.id, table, ...(table === 'device_users' ? (['device_id = $1', [a.office.deviceId]] as const) : []) as [string?, unknown[]?]);
    expect(expected.length, `${table} has rows to test with`).toBeGreaterThan(0);
    expect([table, await idsOnDevice(office, table)]).toEqual([table, expected]);
  }
  expect(await mentions(office, a.id)).toBeGreaterThan(50);
  expect(await mentions(office, b.id)).toBe(0);
});

it('costs reach only the devices that may hold them, also inside a refused operation', async () => {
  const shop = await open(a.shop1);
  await shop.sync();
  expect(await count(office, 'purchase_line_costs')).toBeGreaterThan(0);
  expect(await count(shop, 'purchase_line_costs')).toBe(0);

  // The product does not exist, so the purchase and its cost are refused.
  await createPurchase(office.ops, actor(a.users.owner), { lines: [{ productId: uuidv7(), qty: 1, unitCost: 987_654_321n, currency: 'IQD' }] });
  await office.sync();
  await shop.sync();
  const [refused] = await shop.rows<{ id: string; payload: string }>(`SELECT id, payload FROM rejected_operations WHERE op_type = 'purchase.create'`);
  const { changes } = JSON.parse(refused!.payload) as { changes: { table: string }[] };
  expect(changes.map((c) => c.table)).toContain('purchase_lines');
  // Only a mark that a cost was taken out: no amount, no currency, no other field.
  expect(changes.filter((c) => /cost/.test(JSON.stringify(c)))).toEqual([{ table: 'purchase_line_costs', op: 'PUT', id: expect.any(String), removed: true }]);
  expect(refused!.payload).not.toMatch(/unit_cost|987654321/);
  expect(await mentions(shop, '987654321')).toBe(0);
  expect(await mentions(shop, '432100')).toBe(0);
  // The server keeps all of it.
  const [full] = await serverRows<{ payload: unknown }>(stack, a.id, 'SELECT payload FROM rejected_operation_payloads WHERE id = $1', [refused!.id]);
  expect(JSON.stringify(full!.payload)).toContain('987654321');
});

it('a collector receives the assigned customers and nothing else, and a moved customer disappears', async () => {
  const [one, two] = await Promise.all([open(a.collector1), open(a.collector2)]);
  await Promise.all([one.sync(), two.sync()]);
  for (const [device, info, customerId] of [[one, a.collector1, data.assignedCustomerId], [two, a.collector2, data.otherCustomerId]] as const) {
    expect(await idsOnDevice(device, 'customers')).toEqual([customerId]);
    for (const table of ['customer_phones', 'contracts', 'contract_lines', 'installments', 'installment_balances', 'contract_balances'] as const) {
      const expected = await idsOnServer(a.id, table, 'customer_id = $1', [customerId]);
      expect(expected.length, table).toBeGreaterThan(0);
      expect([table, await idsOnDevice(device, table)]).toEqual([table, expected]);
    }
    for (const table of ['products', 'product_units', 'purchases', 'purchase_lines', 'purchase_line_costs', 'stock_movements', 'stock_snapshots', 'collector_assignments', 'entity_changes'] as const) {
      expect([table, await count(device, table)]).toEqual([table, 0]);
    }
    expect(await idsOnDevice(device, 'devices')).toEqual([info.deviceId]);
    expect(await idsOnDevice(device, 'users')).toEqual([info.collectorUserId]);
    expect(await idsOnDevice(device, 'cash_boxes')).toEqual([info.cashBoxId]);
    expect(await device.rows('SELECT DISTINCT device_id FROM device_users')).toEqual([{ device_id: info.deviceId }]);
    expect(await count(device, 'device_users')).toBe(1);
  }

  // Money of one collector is not shown to the other, even as a review.
  const collector = actor(a.users.collector1);
  await createPayment(one.ops, collector, { contractId: data.contractId, amount: 5_000n, cashBoxId: a.collector1.cashBoxId });
  await one.sync();
  await two.sync();
  const own = await idsOnServer(a.id, 'payments', 'collector_user_id = $1', [a.users.collector1.id]);
  expect(own).toHaveLength(1);
  expect(await idsOnDevice(one, 'payments')).toEqual(expect.arrayContaining(own));
  expect(await mentions(two, own[0]!)).toBe(0);

  await assignCollector(stack.owner, a.id, a.users.collector1.id, [data.assignedCustomerId], false);
  await assignCollector(stack.owner, a.id, a.users.collector2.id, [data.assignedCustomerId]);
  await Promise.all([one.sync(), two.sync()]);
  expect(await count(one, 'customers')).toBe(0);
  expect(await count(one, 'contracts')).toBe(0);
  // What this collector took stays in their own list.
  expect(await idsOnDevice(one, 'payments')).toEqual(own);
  expect(await idsOnDevice(two, 'customers')).toEqual([data.assignedCustomerId, data.otherCustomerId].sort());
  expect(await mentions(one, b.id) + (await mentions(two, b.id))).toBe(0);
});

it('parameters sent by the client change nothing', async () => {
  const shop = await open(b.shop2);
  const forged = { shop_tenant_id: a.id, cost_tenant_id: a.id, collector_tenant_id: a.id, tenant_id: a.id, user_id: a.office.deviceId, collector_user_id: a.users.collector1.id };
  await shop.online({ params: forged });
  for (const stream of ['shop_data', 'shop_costs', 'shop_pins', 'collector_customers', 'collector_own']) await shop.db.syncStream(stream, forged).subscribe();
  await shop.sync();
  expect(await idsOnDevice(shop, 'customers')).toEqual(await idsOnServer(b.id, 'customers'));
  expect(await count(shop, 'purchase_line_costs')).toBe(0);
  expect(await mentions(shop, a.id)).toBe(0);
});

it('a token without a tenant receives nothing, and a token signed by someone else is refused', async () => {
  const empty = await open({ ...b.shop1, deviceId: uuidv7() });
  await empty.online({ token: () => stack.signer.sign(uuidv7(), {}) });
  // The complete first download. PowerSync does not always confirm a checkpoint request to a client without any bucket.
  await empty.db.waitForFirstSync(AbortSignal.timeout(30_000));
  expect((await empty.rows<{ n: number }>('SELECT count(*) AS n FROM ps_oplog'))[0]!.n).toBe(0);

  const thief = await open({ ...b.shop1, deviceId: uuidv7() });
  const keys = await generateKeyPair('EdDSA', { crv: 'Ed25519', extractable: true });
  expect((await exportJWK(keys.publicKey)).kty).toBe('OKP');
  let asked = 0;
  await thief.online({
    token: async () => {
      asked++;
      return new SignJWT({ shop_tenant_id: a.id }).setProtectedHeader({ alg: 'EdDSA', kid: stack.signer.publicJwk.kid! }).setSubject(a.shop1.deviceId).setAudience('aqsati-sync').setIssuedAt().setExpirationTime('5m').sign(keys.privateKey);
    },
  });
  await waitFor(() => asked >= 3, 'the refused token to be tried again');
  expect(thief.db.currentStatus.hasSynced ?? false).toBe(false);
  expect((await thief.rows<{ n: number }>('SELECT count(*) AS n FROM ps_oplog'))[0]!.n).toBe(0);
});
