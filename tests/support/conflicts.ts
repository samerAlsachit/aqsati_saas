import {
  cancelContract, createContract, createCustomer, createPayment, createProduct, createPurchase, loadContract, reversePayment, settleEarly, updateCustomer,
} from '@aqsati/shop-core';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { contractOnServer, expectSameAsServer, reviewsOnServer, sellOnInstallments, type Sold } from './scenario.js';
import { actor, seedTenant, serverRows, startStack, TestDevice, type SeededTenant, type Stack } from './stack.js';

// docs/testing.md section 3. Every scenario runs in both arrival orders.
// Each order is a test file of its own, so the two run at the same time.
export function conflictTests(flip: boolean): void {
  let stack: Stack;
  let shop: SeededTenant;
  let a: TestDevice;
  let b: TestDevice;
  beforeAll(async () => void (stack = await startStack()));
  afterAll(() => stack?.close());
  beforeEach(async () => {
    shop = await seedTenant(stack.owner);
    [a, b] = await Promise.all([TestDevice.open(stack, shop.shop1), TestDevice.open(stack, shop.shop2)]);
  });
  afterEach(async () => {
    await Promise.all([a?.close(), b?.close()]);
  });

  /** Both devices know the same contract, then lose the internet. */
  async function shareContract(options: Parameters<typeof sellOnInstallments>[2] = {}): Promise<Sold> {
    await a.sync();
    const sold = await sellOnInstallments(shop, a, options);
    await a.sync();
    await b.sync();
    await Promise.all([a.offline(), b.offline()]);
    return sold;
  }

  /** Uploads one device completely, then the other, and brings both up to date. */
  async function arrive(flip: boolean): Promise<void> {
    const [first, second] = flip ? [b, a] : [a, b];
    await first.sync();
    await second.sync();
    await first.sync();
  }

  const pay = (device: TestDevice, sold: Sold, amount: bigint) =>
    createPayment(device.ops, actor(shop.users.cashier), { contractId: sold.contractId, amount, cashBoxId: device.info.cashBoxId });

  describe(`two devices, the ${flip ? 'second' : 'first'} one arrives first`, () => {
    it('both collect the same installment', async () => {
      const sold = await shareContract();
      await pay(a, sold, 83_250n);
      await pay(b, sold, 83_250n);
      await arrive(flip);
      const server = await contractOnServer(stack, shop.id, sold.contractId);
      expect(server.payments.map((p) => p.amount)).toEqual([83_250, 83_250]);
      expect(server.paid.slice(0, 3)).toEqual([83_250, 83_250, 0]);
      expect(server.allocated).toBe(166_500);
      const reviews = await reviewsOnServer(stack, shop.id);
      expect(reviews.map((r) => r.type)).toEqual(['ALLOCATION_DIFFERS']);
      expect(reviews[0]!.entity_id).toBe(server.payments[1]!.id);
      await expectSameAsServer(stack, shop.id, [a, b], expect);
    });

    it('one collects a part of the installment and the other collects all of it', async () => {
      const sold = await shareContract();
      await pay(a, sold, 50_000n);
      await pay(b, sold, 83_250n);
      await arrive(flip);
      const server = await contractOnServer(stack, shop.id, sold.contractId);
      expect(server.paid.slice(0, 3)).toEqual([83_250, 50_000, 0]);
      expect((await reviewsOnServer(stack, shop.id)).map((r) => r.type)).toEqual(['ALLOCATION_DIFFERS']);
      await expectSameAsServer(stack, shop.id, [a, b], expect);
    });

    it('both sell the last piece', async () => {
      await a.sync();
      const owner = actor(shop.users.owner);
      const productId = await createProduct(a.ops, owner, { name: 'تلفزيون', cashPrice: 500_000n, currency: 'IQD' });
      await createPurchase(a.ops, owner, { lines: [{ productId, qty: 1, currency: 'IQD' }] });
      const customerId = await createCustomer(a.ops, owner, { fullName: 'زبون' });
      await a.sync();
      await b.sync();
      await Promise.all([a.offline(), b.offline()]);
      for (const device of [a, b]) {
        await createContract(device.ops, actor(shop.users.cashier), {
          customerId, currency: 'IQD', lines: [{ productId, name: 'تلفزيون', qty: 1, unitPrice: 500_000n }], downPayment: 0n, profit: 0n, months: 2, firstDueOn: '2027-01-15', cashBoxId: device.info.cashBoxId,
        });
      }
      await arrive(flip);
      expect(await serverRows(stack, shop.id, 'SELECT base_status FROM contract_balances')).toEqual([{ base_status: 'active' }, { base_status: 'active' }]);
      expect(await serverRows(stack, shop.id, 'SELECT qty FROM stock_snapshots')).toEqual([{ qty: '-1' }]);
      expect((await reviewsOnServer(stack, shop.id)).map((r) => r.type)).toEqual(['NEGATIVE_STOCK']);
      await expectSameAsServer(stack, shop.id, [a, b], expect);
    });

    it('both sell the same IMEI', async () => {
      await a.sync();
      const owner = actor(shop.users.owner);
      const productId = await createProduct(a.ops, owner, { name: 'هاتف', cashPrice: 600_000n, currency: 'IQD', serialized: true });
      const { unitIds } = await createPurchase(a.ops, owner, { lines: [{ productId, qty: 2, currency: 'IQD', serials: ['350000000000001', '350000000000002'] }] });
      const customerId = await createCustomer(a.ops, owner, { fullName: 'زبون' });
      await a.sync();
      await b.sync();
      await Promise.all([a.offline(), b.offline()]);
      const contracts: Record<string, string> = {};
      for (const device of [a, b]) {
        const { contractId } = await createContract(device.ops, actor(shop.users.cashier), {
          customerId, currency: 'IQD', lines: [{ productId, unitId: unitIds[0]!, name: 'هاتف', qty: 1, unitPrice: 600_000n }], downPayment: 0n, profit: 0n, months: 2, firstDueOn: '2027-01-15', cashBoxId: device.info.cashBoxId,
        });
        contracts[device.info.code] = contractId;
      }
      await arrive(flip);
      const reviews = await reviewsOnServer(stack, shop.id);
      expect(reviews.map((r) => [r.type, r.severity])).toEqual([['DUPLICATE_SERIAL_SALE', 'high']]);
      expect(reviews[0]!.entity_id).toBe(contracts[flip ? 'D1' : 'D2']);
      expect(reviews[0]!.details).toMatchObject({ serial: '350000000000001', other_contract_id: contracts[flip ? 'D2' : 'D1'] });
      // Both contracts still take payments.
      for (const device of [a, b]) await createPayment(device.ops, actor(shop.users.cashier), { contractId: contracts[device.info.code]!, amount: 300_000n, cashBoxId: device.info.cashBoxId });
      await arrive(false);
      expect(await serverRows(stack, shop.id, 'SELECT allocated_minor::int AS n FROM contract_balances')).toEqual([{ n: 300_000 }, { n: 300_000 }]);
      await expectSameAsServer(stack, shop.id, [a, b], expect);
    });

    it('both edit one customer: different fields are both kept, the latest wins for the same field', async () => {
      await a.sync();
      const customerId = await createCustomer(a.ops, actor(shop.users.owner), { fullName: 'الاسم الأول', address: 'بغداد' });
      await a.sync();
      await b.sync();
      await Promise.all([a.offline(), b.offline()]);
      await updateCustomer(a.ops, actor(shop.users.cashier), customerId, { motherName: 'فاطمة', addPhones: ['07701111111'] });
      await updateCustomer(b.ops, actor(shop.users.cashier), customerId, { landmark: 'قرب الجامع', addPhones: ['07702222222'] });
      await updateCustomer(a.ops, actor(shop.users.cashier), customerId, { address: 'من الجهاز الأول' });
      await new Promise((resolve) => setTimeout(resolve, 5));
      await updateCustomer(b.ops, actor(shop.users.cashier), customerId, { address: 'من الجهاز الثاني' });
      await arrive(flip);
      expect(await serverRows(stack, shop.id, 'SELECT mother_name, landmark, address FROM customers')).toEqual([{ mother_name: 'فاطمة', landmark: 'قرب الجامع', address: 'من الجهاز الثاني' }]);
      expect(await serverRows(stack, shop.id, 'SELECT phone_e164 FROM customer_phones ORDER BY 1')).toEqual([{ phone_e164: '+9647701111111' }, { phone_e164: '+9647702222222' }]);
      // The older change is in the history either way, and marked when it lost.
      const history = await serverRows(stack, shop.id, `SELECT old_value, new_value, applied FROM entity_changes WHERE field = 'address' ORDER BY server_seq`);
      expect(history).toEqual(flip
        ? [{ old_value: 'بغداد', new_value: 'من الجهاز الثاني', applied: true }, { old_value: 'من الجهاز الثاني', new_value: 'من الجهاز الأول', applied: false }]
        : [{ old_value: 'بغداد', new_value: 'من الجهاز الأول', applied: true }, { old_value: 'من الجهاز الأول', new_value: 'من الجهاز الثاني', applied: true }]);
      expect(await reviewsOnServer(stack, shop.id)).toEqual([]);
      await expectSameAsServer(stack, shop.id, [a, b], expect);
    });

    it('one cancels the contract and the other collects', async () => {
      const sold = await shareContract();
      await cancelContract(a.ops, actor(shop.users.manager), { contractId: sold.contractId, reason: 'طلب الزبون' });
      await pay(b, sold, 83_250n);
      await arrive(flip);
      const server = await contractOnServer(stack, shop.id, sold.contractId);
      expect(server.status).toBe('cancelled');
      expect(server.payments.map((p) => p.amount)).toEqual([83_250]);
      const reviews = await reviewsOnServer(stack, shop.id);
      if (flip) {
        // The payment came first: its split stays, and the cancellation is marked.
        expect(server.allocated).toBe(83_250);
        expect(server.outstanding).toBe(0);
        expect(reviews.map((r) => [r.type, r.severity])).toEqual([['UNSEEN_PAYMENT_ON_CLOSE', 'high']]);
        expect(reviews[0]!.details).toMatchObject({ unabsorbed_minor: 83_250, payments: [{ id: server.payments[0]!.id }] });
      } else {
        expect(server.allocated).toBe(0);
        expect(reviews.map((r) => [r.type, r.severity])).toEqual([['PAYMENT_ON_CANCELLED', 'high']]);
      }
      // The cash is counted in both cases.
      expect(await serverRows(stack, shop.id, 'SELECT cash_box_id, balance_minor::int AS n FROM cash_box_totals')).toEqual([{ cash_box_id: b.info.cashBoxId, n: 83_250 }]);
      await expectSameAsServer(stack, shop.id, [a, b], expect);
    });

    it('one settles early with a discount and the other collects', async () => {
      const sold = await shareContract({ months: 4, price: 400_000n });
      await settleEarly(a.ops, actor(shop.users.manager), { contractId: sold.contractId, discount: 150_000n, reason: 'تسديد مبكر', cashBoxId: a.info.cashBoxId });
      await pay(b, sold, 100_000n);
      await arrive(flip);
      const server = await contractOnServer(stack, shop.id, sold.contractId);
      expect(server.status).toBe('completed');
      expect(server.payments.map((p) => p.amount).sort((x, y) => x - y)).toEqual([100_000, 250_000]);
      // In both orders the customer owes nothing and the late 100,000 is theirs.
      expect(server).toMatchObject({ allocated: 250_000, adjusted: 150_000, outstanding: 0, credit: 100_000, discounted: [0, 0, 50_000, 100_000] });
      expect((await reviewsOnServer(stack, shop.id)).map((r) => r.type)).toEqual(flip ? ['UNSEEN_PAYMENT_ON_CLOSE', 'ALLOCATION_DIFFERS'] : ['ALLOCATION_DIFFERS']);
      await expectSameAsServer(stack, shop.id, [a, b], expect);
    });

    it('both reverse the same payment', async () => {
      const sold = await shareContract();
      const receipt = await pay(a, sold, 100_000n);
      await a.sync();
      await b.sync();
      await Promise.all([a.offline(), b.offline()]);
      for (const device of [a, b]) await reversePayment(device.ops, actor(shop.users.manager), { paymentId: receipt.paymentId, reason: 'خطأ بالمبلغ', cashBoxId: device.info.cashBoxId });
      await arrive(flip);
      const server = await contractOnServer(stack, shop.id, sold.contractId);
      expect(server).toMatchObject({ allocated: 0, outstanding: 999_000, credit: 0, status: 'active' });
      expect(server.payments.map((p) => p.amount)).toEqual([100_000, -100_000, -100_000]);
      expect((await reviewsOnServer(stack, shop.id)).map((r) => r.type)).toEqual(['DOUBLE_REVERSAL']);
      await expectSameAsServer(stack, shop.id, [a, b], expect);
    });
  });

  describe('what the device shows before it syncs', () => {
    it('matches the result of the server when no other device was involved', async () => {
      const sold = await shareContract({ downPayment: 200_000n, price: 1_199_000n });
      const first = await pay(a, sold, 100_000n);
      await pay(a, sold, 50_000n);
      await reversePayment(a.ops, actor(shop.users.cashier, shop.users.manager), { paymentId: first.paymentId, reason: 'خطأ', cashBoxId: a.info.cashBoxId });
      await pay(a, sold, 20_000n);
      const offline = await loadContract(a.db, sold.contractId);
      expect(offline!.installments.slice(0, 4).map((i) => i.allocated)).toEqual([200_000n, 20_000n, 50_000n, 0n]);
      await a.sync();
      expect(await loadContract(a.db, sold.contractId)).toEqual(offline);
      expect((await contractOnServer(stack, shop.id, sold.contractId)).paid.slice(0, 4)).toEqual([200_000, 20_000, 50_000, 0]);
      expect(await reviewsOnServer(stack, shop.id)).toEqual([]);
    });
  });
}
