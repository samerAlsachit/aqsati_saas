import { assignCollector } from '@aqsati/dev';
import { cancelContract, createContract, createCustomer, createPayment, createProduct, createPurchase, resolveReview, reversePayment, settleEarly, updateCustomer } from '@aqsati/shop-core';
import { actor, asTenantOwner, type SeededTenant, serverRows, type Stack, type TestDevice } from './stack.js';

export interface Sold {
  customerId: string;
  contractId: string;
  productId: string;
}

/** A real contract, made by real operations: 999,000 IQD over 12 months is 12 installments of 83,250. */
export async function sellOnInstallments(shop: SeededTenant, device: TestDevice, options: { months?: number; price?: bigint; downPayment?: bigint; stock?: number } = {}): Promise<Sold> {
  const owner = actor(shop.users.owner);
  const customerId = await createCustomer(device.ops, owner, { fullName: 'زبون الاختبار', phones: ['07701234567'] });
  const price = options.price ?? 999_000n;
  const productId = await createProduct(device.ops, owner, { name: 'ثلاجة', cashPrice: price, currency: 'IQD' });
  await createPurchase(device.ops, owner, { lines: [{ productId, qty: options.stock ?? 5, unitCost: 700_000n, currency: 'IQD' }] });
  const { contractId } = await createContract(device.ops, owner, {
    customerId, currency: 'IQD', lines: [{ productId, name: 'ثلاجة', qty: 1, unitPrice: price }], downPayment: options.downPayment ?? 0n, profit: 0n,
    months: options.months ?? 12, firstDueOn: '2027-01-15', cashBoxId: device.info.cashBoxId,
  });
  return { customerId, contractId, productId };
}

/** What the server says about a contract, as plain numbers. */
export async function contractOnServer(stack: Stack, tenantId: string, contractId: string) {
  const [contract] = await serverRows<{ allocated: string; adjusted: string; outstanding: string; status: string }>(
    stack, tenantId, 'SELECT allocated_minor AS allocated, adjusted_minor AS adjusted, outstanding_minor AS outstanding, base_status AS status FROM contract_balances WHERE id = $1', [contractId],
  );
  const installments = await serverRows<{ seq: number; allocated: string; adjusted: string }>(
    stack, tenantId, 'SELECT i.seq, b.allocated_minor AS allocated, b.adjusted_minor AS adjusted FROM installments i JOIN installment_balances b USING (tenant_id, id) WHERE i.contract_id = $1 ORDER BY i.seq', [contractId],
  );
  const payments = await serverRows<{ id: string; amount: string; device_id: string }>(stack, tenantId, 'SELECT id, amount_minor AS amount, device_id FROM payments WHERE contract_id = $1 ORDER BY server_seq', [contractId]);
  const [credit] = await serverRows<{ total: string }>(stack, tenantId, 'SELECT COALESCE(sum(c.amount_minor), 0)::text AS total FROM customer_credit_entries c JOIN payments p ON p.id = c.payment_id WHERE p.contract_id = $1', [contractId]);
  return {
    status: contract!.status, allocated: Number(contract!.allocated), adjusted: Number(contract!.adjusted), outstanding: Number(contract!.outstanding), credit: Number(credit!.total),
    paid: installments.map((i) => Number(i.allocated)), discounted: installments.map((i) => Number(i.adjusted)), payments: payments.map((p) => ({ ...p, amount: Number(p.amount) })),
  };
}

export async function reviewsOnServer(stack: Stack, tenantId: string): Promise<{ type: string; severity: string; entity_id: string; details: Record<string, unknown> }[]> {
  return serverRows(stack, tenantId, 'SELECT type, severity, entity_id, details FROM review_items ORDER BY server_seq');
}

/** Every device must end with the server's own rows and nothing waiting. */
export async function expectSameAsServer(stack: Stack, tenantId: string, devices: TestDevice[], expect: (actual: unknown) => { toEqual(expected: unknown): void }): Promise<void> {
  const queries = [
    'SELECT id, contract_id, amount_minor, receipt_no FROM payments ORDER BY id',
    'SELECT id, payment_id, installment_id, amount_minor FROM payment_allocations ORDER BY id',
    'SELECT id, allocated_minor, adjusted_minor FROM installment_balances ORDER BY id',
    'SELECT id, outstanding_minor, base_status FROM contract_balances ORDER BY id',
    'SELECT id, full_name, address FROM customers ORDER BY id',
    'SELECT id, type FROM review_items ORDER BY id',
    'SELECT product_id, qty FROM stock_snapshots ORDER BY product_id',
  ];
  for (const query of queries) {
    const server = (await serverRows<Record<string, unknown>>(stack, tenantId, query)).map((row) => Object.fromEntries(Object.entries(row).map(([k, v]) => [k, /_minor$|^qty$/.test(k) ? Number(v) : v])));
    for (const device of devices) expect(await device.rows(query)).toEqual(server);
  }
}

export interface Filled extends Sold {
  assignedCustomerId: string;
  otherCustomerId: string;
}

/** Uses every kind of operation once, so that every table of the tenant has rows. */
export async function fillTenant(stack: Stack, shop: SeededTenant, office: TestDevice): Promise<Filled> {
  const owner = actor(shop.users.owner);
  const cashBoxId = office.info.cashBoxId;
  await office.sync();
  const sold = await sellOnInstallments(shop, office, { months: 3, price: 300_000n, downPayment: 50_000n });
  const first = await createPayment(office.ops, owner, { contractId: sold.contractId, amount: 100_000n, cashBoxId });
  await reversePayment(office.ops, owner, { paymentId: first.paymentId, reason: 'خطأ', cashBoxId });
  // More than is owed: the rest becomes the customer's credit.
  await settleEarly(office.ops, owner, { contractId: sold.contractId, discount: 40_000n, reason: 'تسديد مبكر', cashBoxId });
  await createPayment(office.ops, owner, { contractId: sold.contractId, amount: 25_000n, cashBoxId });
  await updateCustomer(office.ops, owner, sold.customerId, { address: 'بغداد - الكرادة' });
  const phoneId = await createProduct(office.ops, owner, { name: 'هاتف', cashPrice: 500_000n, currency: 'IQD', serialized: true });
  await createPurchase(office.ops, owner, { supplier: 'مورد', lines: [{ productId: phoneId, qty: 1, unitCost: 432_100n, currency: 'IQD', serials: ['359999999999999'] }] });
  // Refused, because the accountant may not cancel. It is kept with its data.
  const second = await sellOnInstallments(shop, office, { months: 2, price: 200_000n, stock: 1 });
  await cancelContract(office.ops, actor(shop.users.accountant), { contractId: second.contractId, reason: 'تجربة' });
  // Two pieces are sold and one was bought, which opens a review.
  await createContract(office.ops, owner, {
    customerId: second.customerId, currency: 'IQD', lines: [{ productId: second.productId, name: 'ثلاجة', qty: 1, unitPrice: 200_000n }], downPayment: 0n, profit: 0n, months: 2, firstDueOn: '2027-01-15', cashBoxId,
  });
  await office.sync();
  const [review] = await office.rows<{ id: string }>(`SELECT id FROM review_items WHERE type = 'NEGATIVE_STOCK'`);
  await resolveReview(office.ops, owner, { subject: 'review', id: review!.id, note: 'تم' });
  await assignCollector(stack.owner, shop.id, shop.users.collector1.id, [sold.customerId]);
  await asTenantOwner(stack.owner, shop.id, (client) => client.query(`INSERT INTO operation_attempts VALUES ($1, gen_random_uuid(), 1, 'x', now())`, [shop.id]));
  await office.sync();
  return { ...sold, assignedCustomerId: sold.customerId, otherCustomerId: second.customerId };
}
