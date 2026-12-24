import { asTenantOwner, type SeededTenant } from '@aqsati/dev';
import type { Stack } from './stack.js';

/**
 * Fills a shop directly in the database: every customer has one contract of 12
 * installments and `paid` payments. For size and speed only, never for rules.
 */
export async function fillWithCustomers(stack: Stack, shop: SeededTenant, customers: number, options: { paid?: number; assigned?: number } = {}): Promise<{ rows: number }> {
  // Several transactions, as an import would do. One with a million rows would be a test of something else.
  let rows = 0;
  for (let from = 1; from <= customers; from += 1_000) rows += await fillBatch(stack, shop, from, Math.min(from + 999, customers), options);
  return { rows };
}

async function fillBatch(stack: Stack, shop: SeededTenant, from: number, to: number, { paid = 10, assigned = 0 }: { paid?: number; assigned?: number }): Promise<number> {
  return asTenantOwner(stack.owner, shop.id, async (client) => {
    let rows = 0;
    const insert = async (sql: string, params: unknown[] = []) => {
      rows += (await client.query(sql, params)).rowCount ?? 0;
    };
    const t = `'${shop.id}'::uuid`;
    await client.query(`CREATE TEMP TABLE made ON COMMIT DROP AS SELECT n, uuidv7() AS customer_id, uuidv7() AS contract_id FROM generate_series(${from}, ${to}) n`);
    await client.query(`CREATE TEMP TABLE made_installments ON COMMIT DROP AS SELECT m.*, seq, uuidv7() AS installment_id, uuidv7() AS payment_id FROM made m, generate_series(1, 12) seq`);
    await insert(`INSERT INTO customers (tenant_id, id, full_name, address) SELECT ${t}, customer_id,
      (ARRAY['أحمد','محمد','علي','حسين','زينب','فاطمة','كاروان','شیرین','مصطفى','نور'])[1 + n % 10] || ' ' ||
      (ARRAY['عبد الله','جاسم','كاظم','إبراهيم','عباس','رضا','خالد','سامي','ناصر','كريم','يوسف'])[1 + n % 11] || ' ' ||
      (ARRAY['الجبوري','العبيدي','الربيعي','الساعدي','التميمي','الدليمي','الخزرجي','الموسوي','الزيدي','الشمري','البياتي','الكعبي','اللامي'])[1 + n % 13], 'بغداد - شارع ' || n % 90 FROM made`);
    await insert(`INSERT INTO customer_phones (tenant_id, id, customer_id, phone_e164) SELECT ${t}, uuidv7(), customer_id, '+9647' || (700000000 + n * 7919 % 100000000) FROM made`);
    await insert(`INSERT INTO contracts (tenant_id, id, customer_id, branch_id, contract_no, kind, currency, cash_price_minor, down_payment_minor, profit_mode, profit_minor, financed_total_minor, months, first_due_on, operation_id, device_id, actor_user_id, occurred_at, received_at)
      SELECT ${t}, contract_id, customer_id, $1, 'B1-D1-C' || lpad(n::text, 6, '0'), 'installment', 'IQD', 1000000, 0, 'amount', 0, 1000000, 12, '2026-01-15', uuidv7(), $2, $3, now(), now() FROM made`, [shop.branchId, shop.shop1.deviceId, shop.users.cashier.id]);
    await insert(`INSERT INTO installments (tenant_id, id, contract_id, customer_id, seq, kind, due_on, amount_minor, currency)
      SELECT ${t}, installment_id, contract_id, customer_id, seq, 'regular', ('2026-01-15'::date + make_interval(months => seq - 1))::date, CASE seq WHEN 12 THEN 84250 ELSE 83250 END, 'IQD' FROM made_installments`);
    await insert(`INSERT INTO installment_balances SELECT ${t}, installment_id, installment_id, contract_id, customer_id, CASE WHEN seq <= ${paid} THEN 83250 ELSE 0 END, 0 FROM made_installments`);
    await insert(`INSERT INTO contract_balances SELECT ${t}, contract_id, contract_id, customer_id, ${paid} * 83250, 0, 1000000 - ${paid} * 83250, 'active' FROM made`);
    await insert(`INSERT INTO payments (tenant_id, id, customer_id, contract_id, branch_id, cash_box_id, receipt_no, kind, method, amount_minor, currency, applied_minor, applied_currency, provisional_split, operation_id, device_id, actor_user_id, occurred_at, received_at)
      SELECT ${t}, payment_id, customer_id, contract_id, $1, $2, 'B1-D1-' || lpad(((n - 1) * ${paid} + seq)::text, 6, '0'), 'payment', 'cash', 83250, 'IQD', 83250, 'IQD', '[]', uuidv7(), $3, $4, now() - make_interval(mins => n + seq * 40000), now()
      FROM made_installments WHERE seq <= ${paid}`, [shop.branchId, shop.shop1.cashBoxId, shop.shop1.deviceId, shop.users.cashier.id]);
    await insert(`INSERT INTO payment_allocations SELECT ${t}, uuidv7(), payment_id, installment_id, contract_id, customer_id, 83250, 'IQD' FROM made_installments WHERE seq <= ${paid}`);
    if (assigned) await insert(`INSERT INTO collector_assignments (tenant_id, id, customer_id, collector_user_id) SELECT ${t}, uuidv7(), customer_id, $1 FROM made WHERE n <= ${assigned}`, [shop.users.collector1.id]);
    return rows;
  });
}
