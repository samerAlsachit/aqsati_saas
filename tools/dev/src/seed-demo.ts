import { randomBytes } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { connect, createContract, createCustomer, createPayment, createProduct, createPurchase, LocalOperations, openLocalDatabase, type Actor } from '@aqsati/shop-core';
import pg from 'pg';
import { uuidv7 } from 'uuidv7';
import type { LinkedDevice } from './auth-server.js';
import { devDir, loadEnv } from './env.js';
import { assignCollector, seedTenant, type SeededDevice } from './seed.js';
import { DevSigner } from './tokens.js';

/** A demo shop to try the program with. Its contracts are made by the same operations as real ones. */
const env = loadEnv();
const pool = new pg.Pool({ connectionString: env.ownerUrl, max: 1 });
const shop = await seedTenant(pool, 'محل الرافدين (تجريبي)');
const signer = await DevSigner.load();
const directory = mkdtempSync(path.join(tmpdir(), 'aqsati-demo-'));
const db = await openLocalDatabase({ directory, filename: `${shop.office.deviceId}.db`, key: randomBytes(32).toString('hex') });
const ops = new LocalOperations(db, shop.office.deviceId, { appVersion: 'demo' });
await connect(ops, { apiUrl: `http://127.0.0.1:${env.apiPort}`, powersyncUrl: env.powersyncUrl, tokens: { get: () => signer.signDevice(shop.office) }, sync: { crudUploadThrottleMs: 20 } });
await db.waitForFirstSync(AbortSignal.timeout(30_000));

const owner: Actor = { userId: shop.users.owner.id, sessionId: uuidv7() };
const cashBoxId = shop.office.cashBoxId;
const fridge = await createProduct(ops, owner, { name: 'ثلاجة 16 قدم', cashPrice: 850_000n, currency: 'IQD' });
const phone = await createProduct(ops, owner, { name: 'هاتف 256GB', cashPrice: 60_000n, currency: 'USD' });
await createPurchase(ops, owner, { supplier: 'مورد تجريبي', lines: [{ productId: fridge, qty: 20, unitCost: 700_000n, currency: 'IQD' }, { productId: phone, qty: 20, unitCost: 50_000n, currency: 'USD' }] });

const names = ['أحمد علي حسين', 'فاطمة عبد الزهرة', 'كاروان عزيز', 'مصطفى جاسم محمد', 'زينب كاظم', 'ئاڤان محەمەد', 'حيدر عباس', 'نور الهدى سامي', 'عمر خالد', 'شيرين رەشید', 'علي رضا', 'سارة إبراهيم'];
const customers: string[] = [];
for (const [i, name] of names.entries()) {
  const customerId = await createCustomer(ops, owner, { fullName: name, phones: [`0770${String(1_000_000 + i * 73_331)}`], address: i % 2 ? 'بغداد - الكرادة' : 'أربيل - عينكاوة' });
  customers.push(customerId);
  if (i % 4 === 3) continue;
  const dollars = i % 3 === 1;
  const { contractId } = await createContract(ops, owner, {
    customerId, currency: dollars ? 'USD' : 'IQD', downPayment: dollars ? 10_000n : 100_000n, profit: dollars ? 10_000n : 250_000n, months: dollars ? 6 : 12, firstDueOn: '2027-01-15', cashBoxId,
    lines: [dollars ? { productId: phone, name: 'هاتف 256GB', qty: 1, unitPrice: 60_000n } : { productId: fridge, name: 'ثلاجة 16 قدم', qty: 1, unitPrice: 850_000n }],
  });
  if (i % 2 === 0) await createPayment(ops, owner, { contractId, amount: dollars ? 10_000n : 83_250n, cashBoxId });
}
const deadline = Date.now() + 30_000;
while ((await ops.pendingCount()) > 0) {
  if (Date.now() > deadline) throw new Error('the demo data was not uploaded: is `pnpm dev:server` running?');
  await new Promise((resolve) => setTimeout(resolve, 100));
}
await assignCollector(pool, shop.id, shop.users.collector1.id, customers.slice(0, 4));
await db.close();
rmSync(directory, { recursive: true, force: true, maxRetries: 5 });
await pool.end();

const file = path.join(devDir, 'devices.json');
const linked = existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as LinkedDevice[]) : [];
const link = (device: SeededDevice): string => {
  const linkCode = randomBytes(6).toString('hex').toUpperCase().match(/.{4}/g)!.join('-');
  linked.push({ ...device, linkCode });
  return linkCode;
};
console.log(`first computer:  ${link(shop.shop1)}\nsecond computer: ${link(shop.shop2)}`);
writeFileSync(file, JSON.stringify(linked, null, 2), { mode: 0o600 });
