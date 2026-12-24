import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createPayment, customerDetail, customerPayments, loadContract, LocalOperations, openLocalDatabase, queueState, recentPayments, searchCustomers } from '@aqsati/shop-core';
import { expect, it } from 'vitest';
import { report, texts, timed } from './report.js';

// The size of the requirement, on the computer that runs it: 20,000 customers and
// 200,000 payments. Written straight into the encrypted file, without a server.
const CUSTOMERS = 20_000;

it('searches and opens customers fast in a full database', async () => {
  const directory = mkdtempSync(path.join(tmpdir(), 'aqsati-'));
  const options = { directory, filename: 'full.db', key: randomBytes(32).toString('hex') };
  let db = await openLocalDatabase(options);
  const n = `WITH RECURSIVE n(n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM n WHERE n < ${CUSTOMERS})`;
  const seq = `, s(s) AS (SELECT 1 UNION ALL SELECT s + 1 FROM s WHERE s < 12)`;
  const id = (letter: string, more = '') => `printf('0190000${letter}-0000-7000-8%03d-%012d', ${more || 0}, n)`;
  const pick = (list: string[], by: string) => `json_extract('${JSON.stringify(list)}', '$[' || (${by} % ${list.length}) || ']')`;
  const name = [
    pick(['أحمد', 'محمد', 'علي', 'حسين', 'زينب', 'فاطمة', 'كاروان', 'شیرین', 'مصطفى', 'نور'], 'n'),
    pick(['عبد الله', 'جاسم', 'كاظم', 'إبراهيم', 'عباس', 'رضا', 'خالد', 'سامي', 'ناصر', 'كريم', 'يوسف'], 'n'),
    pick(['الجبوري', 'العبيدي', 'الربيعي', 'الساعدي', 'التميمي', 'الدليمي', 'الخزرجي', 'الموسوي', 'الزيدي', 'الشمري', 'البياتي', 'الكعبي', 'اللامي'], 'n'),
  ].join(` || ' ' || `);
  const pad = Object.entries({ tenant_id: 1, branch_id: 2, cash_box_id: 3, operation_id: 4, device_id: 5, actor_user_id: 6 }).map(([c, i]) => `'${c}', printf('0190000f-0000-7000-8000-%012d', ${i})`).join(', ');
  const fill = (table: string, from: string, key: string, json: string) => db.writeTransaction((tx) => tx.execute(`INSERT INTO ps_data__${table} (id, data) ${from.replace('$', `SELECT ${key}, json_object(${json})`)}`));
  const each = `${n} $ FROM n`;
  const all = `${n}${seq} $ FROM n, s`;
  await fill('customers', each, id('a'), `'full_name', ${name}, 'address', 'بغداد', 'archived', 0`);
  await fill('customer_phones', each, id('b'), `'customer_id', ${id('a')}, 'phone_e164', '+9647' || (700000000 + n * 7919 % 100000000), 'active', 1`);
  await fill('contracts', each, id('c'), `${pad}, 'customer_id', ${id('a')}, 'contract_no', printf('B1-D1-C%06d', n), 'kind', 'installment', 'currency', 'IQD', 'received_at', '2026-01-01T00:00:00.000Z'`);
  await fill('contract_balances', each, id('c'), `'contract_id', ${id('c')}, 'customer_id', ${id('a')}, 'allocated_minor', 832500, 'adjusted_minor', 0, 'outstanding_minor', 167500, 'base_status', 'active'`);
  await fill('installments', all, id('d', 's'), `'contract_id', ${id('c')}, 'customer_id', ${id('a')}, 'seq', s, 'kind', 'regular', 'due_on', printf('2026-%02d-15', s), 'amount_minor', CASE s WHEN 12 THEN 84250 ELSE 83250 END, 'currency', 'IQD'`);
  await fill('installment_balances', all, id('d', 's'), `'installment_id', ${id('d', 's')}, 'contract_id', ${id('c')}, 'customer_id', ${id('a')}, 'allocated_minor', CASE WHEN s < 11 THEN 83250 ELSE 0 END, 'adjusted_minor', 0`);
  const time = `strftime('%Y-%m-%dT%H:%M:%fZ', '2026-01-01', '+' || (n + s * 40000) || ' minutes')`;
  await fill('payments', `${all} WHERE s < 11`, id('e', 's'), `${pad}, 'customer_id', ${id('a')}, 'contract_id', ${id('c')}, 'receipt_no', printf('B1-D1-%06d', (n - 1) * 10 + s), 'kind', 'payment', 'method', 'cash', 'amount_minor', 83250, 'currency', 'IQD', 'applied_minor', 83250, 'applied_currency', 'IQD', 'occurred_at', ${time}, 'received_at', ${time}`);
  await fill('payment_allocations', `${all} WHERE s < 11`, id('8', 's'), `'payment_id', ${id('e', 's')}, 'installment_id', ${id('d', 's')}, 'contract_id', ${id('c')}, 'customer_id', ${id('a')}, 'amount_minor', 83250, 'currency', 'IQD'`);
  const f = (i: number) => `0190000f-0000-7000-8000-${String(i).padStart(12, '0')}`;
  await db.writeTransaction(async (tx) => {
    await tx.execute('INSERT INTO ps_data__branches (id, data) VALUES (?, ?)', [f(2), JSON.stringify({ code: 'B1' })]);
    await tx.execute('INSERT INTO ps_data__devices (id, data) VALUES (?, ?)', [f(5), JSON.stringify({ code: 'D1', branch_id: f(2), profile: 'shop', status: 'active' })]);
  });
  await db.close();
  report(`database without PowerSync's own copy: ${(statSync(path.join(directory, options.filename)).size / 2 ** 20).toFixed(0)} MB`);

  const started = performance.now();
  db = await openLocalDatabase(options);
  const first = await searchCustomers(db, 'احمد');
  report(`open the program's data and search once: ${Math.round(performance.now() - started)}ms`);
  expect(first).toHaveLength(50);
  expect((await db.get<{ n: number }>('SELECT count(*) AS n FROM payments')).n).toBe(CUSTOMERS * 10);
  const ids = await db.getAll<{ id: string; customer_id: string }>('SELECT id, customer_id FROM contracts ORDER BY id DESC LIMIT 60');
  const results = [
    await timed('search', 100, (i) => searchCustomers(db, texts[i % texts.length]!)),
    await timed('open a customer', 60, async (i) => {
      const { id: contract, customer_id: customer } = ids[i]!;
      const [detail, payments, loaded] = await Promise.all([customerDetail(db, customer), customerPayments(db, customer), loadContract(db, contract)]);
      expect([detail!.contracts.length, payments.length, loaded!.installments.length]).toEqual([1, 10, 12]);
    }),
    await timed('recent payments', 20, async () => expect(await recentPayments(db)).toHaveLength(100)),
    await timed('state of the queue', 20, () => queueState(db)),
  ];
  const ops = new LocalOperations(db, f(5), { appVersion: 'test' });
  results.push(await timed('save a payment', 40, (i) => createPayment(ops, { userId: f(6), sessionId: f(7) }, { contractId: ids[i]!.id, amount: 250n, cashBoxId: f(3) })));
  for (const p95 of results) expect(p95).toBeLessThan(200);
  await db.close();
  rmSync(directory, { recursive: true, force: true, maxRetries: 5 });
}, 10 * 60_000);
