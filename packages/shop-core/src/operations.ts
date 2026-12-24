import { normalizePhone } from '@aqsati/contracts';
import {
  allocateAdjustment, allocatePayment, applyParts, buildSchedule, dueDates, fromMinor, outstanding, reverseAllocation, type Currency, type InstallmentState,
} from '@aqsati/money-core';
import { uuidv7 } from 'uuidv7';
import { loadContract, serverAllocation, splitFromJson, splitToJson } from './contract-state.js';
import { LocalOperationError, type Actor, type LocalOperations, type OperationTx } from './local-operations.js';

const clean = (text: string | null | undefined): string | null => text?.trim() || null;

export interface CustomerInput {
  fullName: string;
  motherName?: string | null;
  address?: string | null;
  landmark?: string | null;
  phones?: string[];
}

function phoneOrThrow(text: string): string {
  const phone = normalizePhone(text);
  if (!phone) throw new LocalOperationError('PHONE_INVALID');
  return phone;
}

export async function createCustomer(ops: LocalOperations, actor: Actor, input: CustomerInput): Promise<string> {
  const id = uuidv7();
  const fullName = clean(input.fullName);
  if (!fullName) throw new LocalOperationError('NAME_REQUIRED');
  const phones = [...new Set((input.phones ?? []).filter((p) => p.trim()).map(phoneOrThrow))];
  await ops.run('customer.create', actor, async (tx) => {
    await tx.insert('customers', id, { full_name: fullName, mother_name: clean(input.motherName), address: clean(input.address), landmark: clean(input.landmark), archived: 0 });
    for (const phone of phones) await tx.insert('customer_phones', uuidv7(), { customer_id: id, phone_e164: phone, label: null, active: 1 });
  });
  return id;
}

export interface CustomerChanges {
  fullName?: string;
  motherName?: string | null;
  address?: string | null;
  landmark?: string | null;
  addPhones?: string[];
  removePhoneIds?: string[];
}

export async function updateCustomer(ops: LocalOperations, actor: Actor, id: string, input: CustomerChanges): Promise<void> {
  const values: Record<string, string | null> = {};
  if (input.fullName !== undefined) {
    const name = clean(input.fullName);
    if (!name) throw new LocalOperationError('NAME_REQUIRED');
    values.full_name = name;
  }
  if (input.motherName !== undefined) values.mother_name = clean(input.motherName);
  if (input.address !== undefined) values.address = clean(input.address);
  if (input.landmark !== undefined) values.landmark = clean(input.landmark);
  const phones = [...new Set((input.addPhones ?? []).map(phoneOrThrow))];
  await ops.run('customer.update', actor, async (tx) => {
    await tx.update('customers', id, values);
    for (const phoneId of input.removePhoneIds ?? []) await tx.update('customer_phones', phoneId, { active: 0 });
    for (const phone of phones) {
      const known = await tx.getOptional('SELECT id FROM customer_phones WHERE customer_id = ? AND phone_e164 = ? AND active = 1', [id, phone]);
      if (!known) await tx.insert('customer_phones', uuidv7(), { customer_id: id, phone_e164: phone, label: null, active: 1 });
    }
    if (tx.changes.length === 0) throw new LocalOperationError('NOTHING_CHANGED');
  });
}

export async function createProduct(ops: LocalOperations, actor: Actor, input: { name: string; cashPrice: bigint; currency: Currency; serialized?: boolean }): Promise<string> {
  const id = uuidv7();
  await ops.run('product.create', actor, (tx) =>
    tx.insert('products', id, { name: input.name, is_serialized: input.serialized ? 1 : 0, cash_price_minor: fromMinor(input.cashPrice), currency: input.currency, active: 1 }));
  return id;
}

export interface PurchaseLineInput {
  productId: string;
  qty: number;
  unitCost?: bigint;
  currency: Currency;
  serials?: string[];
}

export async function createPurchase(ops: LocalOperations, actor: Actor, input: { supplier?: string; lines: PurchaseLineInput[] }): Promise<{ purchaseId: string; unitIds: string[] }> {
  const purchaseId = uuidv7();
  const unitIds: string[] = [];
  await ops.run('purchase.create', actor, async (tx) => {
    const branchId = tx.device.branchId;
    await tx.insert('purchases', purchaseId, { branch_id: branchId, supplier_name: clean(input.supplier) });
    for (const line of input.lines) {
      const lineId = uuidv7();
      await tx.insert('purchase_lines', lineId, { purchase_id: purchaseId, product_id: line.productId, qty: line.qty });
      if (line.unitCost !== undefined) await tx.insert('purchase_line_costs', uuidv7(), { purchase_line_id: lineId, unit_cost_minor: fromMinor(line.unitCost), currency: line.currency });
      const move = (unitId: string | null, qty: number) =>
        tx.insert('stock_movements', uuidv7(), { branch_id: branchId, product_id: line.productId, product_unit_id: unitId, qty_delta: qty, reason: 'purchase', ref_id: purchaseId });
      if (!line.serials) await move(null, line.qty);
      else {
        if (line.serials.length !== line.qty) throw new LocalOperationError('SERIALS_MISSING');
        for (const serial of line.serials) {
          const unitId = uuidv7();
          unitIds.push(unitId);
          await tx.insert('product_units', unitId, { product_id: line.productId, serial });
          await move(unitId, 1);
        }
      }
    }
  });
  return { purchaseId, unitIds };
}

export interface ContractInput {
  customerId: string;
  currency: Currency;
  lines: { productId: string; unitId?: string | null; name: string; qty: number; unitPrice: bigint }[];
  downPayment: bigint;
  /** Entered as an amount. Calculating it from a percentage waits for the owner's answer to M1. */
  profit: bigint;
  months: number;
  firstDueOn: string;
  cashBoxId: string;
}

export interface Receipt {
  paymentId: string;
  receiptNo: string;
}

export async function createContract(ops: LocalOperations, actor: Actor, input: ContractInput): Promise<{ contractId: string; contractNo: string; receipt: Receipt | null }> {
  const contractId = uuidv7();
  const cashPrice = input.lines.reduce((sum, l) => sum + l.unitPrice * BigInt(l.qty), 0n);
  const financed = cashPrice - input.downPayment + input.profit;
  const amounts = buildSchedule(financed, input.months, input.currency);
  const dates = dueDates(input.firstDueOn, input.months);
  return ops.run('contract.create', actor, async (tx) => {
    const contractNo = await tx.nextContractNo();
    const today = baghdadDate(tx.occurredAt);
    await tx.insert('contracts', contractId, {
      customer_id: input.customerId, branch_id: tx.device.branchId, contract_no: contractNo, kind: 'installment', currency: input.currency,
      cash_price_minor: fromMinor(cashPrice), down_payment_minor: fromMinor(input.downPayment), profit_mode: 'amount', profit_bps: null,
      profit_minor: fromMinor(input.profit), financed_total_minor: fromMinor(financed), months: input.months, first_due_on: input.firstDueOn, iqd_per_100_usd: null,
    });
    for (const line of input.lines) {
      await tx.insert('contract_lines', uuidv7(), {
        contract_id: contractId, customer_id: input.customerId, product_id: line.productId, product_unit_id: line.unitId ?? null, product_name: line.name, qty: line.qty, unit_price_minor: fromMinor(line.unitPrice),
      });
      await tx.insert('stock_movements', uuidv7(), { branch_id: tx.device.branchId, product_id: line.productId, product_unit_id: line.unitId ?? null, qty_delta: -line.qty, reason: 'sale', ref_id: contractId });
    }
    const installment = (seq: number, dueOn: string, amount: bigint) =>
      tx.insert('installments', uuidv7(), {
        contract_id: contractId, customer_id: input.customerId, seq, kind: seq === 0 ? 'down_payment' : 'regular', due_on: dueOn, amount_minor: fromMinor(amount), currency: input.currency,
      });
    if (input.downPayment > 0n) await installment(0, today, input.downPayment);
    for (const [i, amount] of amounts.entries()) await installment(i + 1, dates[i]!, amount);
    const receipt = input.downPayment > 0n ? await insertPayment(tx, contractId, input.downPayment, input.cashBoxId) : null;
    return { contractId, contractNo, receipt };
  });
}

export function createPayment(ops: LocalOperations, actor: Actor, input: { contractId: string; amount: bigint; cashBoxId: string }): Promise<Receipt> {
  return ops.run('payment.create', actor, (tx) => insertPayment(tx, input.contractId, input.amount, input.cashBoxId));
}

async function insertPayment(tx: OperationTx, contractId: string, amount: bigint, cashBoxId: string): Promise<Receipt> {
  const contract = await loadContract(tx, contractId);
  if (!contract) throw new LocalOperationError('CONTRACT_NOT_FOUND');
  if (contract.status === 'cancelled' || contract.status === 'rescheduled') throw new LocalOperationError('CONTRACT_CLOSED');
  const split = allocatePayment(contract.installments, amount);
  const paymentId = uuidv7();
  const receiptNo = await tx.nextReceiptNo();
  const collector = tx.device.profile === 'collector' ? await tx.getOptional<{ collector_user_id: string }>('SELECT collector_user_id FROM cash_boxes WHERE id = ?', [cashBoxId]) : null;
  // Before anything is saved or printed: the money of a collector goes only into their own custody.
  if (tx.device.profile === 'collector' && !collector?.collector_user_id) throw new LocalOperationError('NO_CASH_BOX');
  await tx.insert('payments', paymentId, {
    customer_id: contract.customerId, contract_id: contractId, branch_id: tx.device.branchId, cash_box_id: cashBoxId, collector_user_id: collector?.collector_user_id ?? null,
    receipt_no: receiptNo, kind: 'payment', method: 'cash', amount_minor: fromMinor(amount), currency: contract.currency,
    applied_minor: fromMinor(amount), applied_currency: contract.currency, provisional_split: splitToJson(split),
  });
  return { paymentId, receiptNo };
}

export function reversePayment(ops: LocalOperations, actor: Actor, input: { paymentId: string; reason: string; cashBoxId: string }): Promise<Receipt> {
  const reason = clean(input.reason);
  if (!reason) return Promise.reject(new LocalOperationError('REASON_REQUIRED'));
  return ops.run('payment.reverse', actor, async (tx) => {
    const original = await tx.getOptional<{ customer_id: string; contract_id: string; kind: string; amount_minor: number; currency: Currency; provisional_split: string; received_at: string | null; reversed: number }>(
      `SELECT p.customer_id, p.contract_id, p.kind, p.amount_minor, p.currency, p.provisional_split, p.received_at,
              EXISTS (SELECT 1 FROM payments r WHERE r.reverses_payment_id = p.id) AS reversed FROM payments p WHERE p.id = ?`, [input.paymentId],
    );
    if (!original || original.kind !== 'payment') throw new LocalOperationError('PAYMENT_NOT_FOUND');
    if (original.reversed) throw new LocalOperationError('ALREADY_REVERSED');
    const split = original.received_at ? await serverAllocation(tx, input.paymentId) : splitFromJson(original.provisional_split);
    const paymentId = uuidv7();
    const receiptNo = await tx.nextReceiptNo();
    await tx.insert('payments', paymentId, {
      customer_id: original.customer_id, contract_id: original.contract_id, branch_id: tx.device.branchId, cash_box_id: input.cashBoxId, collector_user_id: null,
      receipt_no: receiptNo, kind: 'reversal', method: 'cash', amount_minor: -original.amount_minor, currency: original.currency,
      applied_minor: -original.amount_minor, applied_currency: original.currency, provisional_split: splitToJson(reverseAllocation(split)),
      reverses_payment_id: input.paymentId, reason, approved_by_user_id: tx.actor.approvedByUserId ?? null,
    });
    return { paymentId, receiptNo };
  });
}

async function closeContract(tx: OperationTx, contractId: string, type: 'cancelled' | 'early_settled', reason: string, amount: bigint | 'outstanding'): Promise<InstallmentState[]> {
  const contract = await loadContract(tx, contractId);
  if (!contract) throw new LocalOperationError('CONTRACT_NOT_FOUND');
  if (contract.status !== 'active') throw new LocalOperationError('CONTRACT_CLOSED');
  const seen = await tx.getAll<{ id: string }>('SELECT id FROM payments WHERE contract_id = ?', [contractId]);
  const eventId = uuidv7();
  await tx.insert('contract_events', eventId, {
    contract_id: contractId, customer_id: contract.customerId, type, reason, seen_payment_ids: JSON.stringify(seen.map((p) => p.id)), approved_by_user_id: tx.actor.approvedByUserId ?? null,
  });
  const left = outstanding(contract.installments);
  const adjustment = amount === 'outstanding' ? left : amount;
  if (adjustment > left) throw new LocalOperationError('DISCOUNT_TOO_LARGE');
  if (adjustment === 0n) return contract.installments;
  await tx.insert('contract_adjustments', uuidv7(), {
    contract_id: contractId, customer_id: contract.customerId, event_id: eventId, kind: type === 'cancelled' ? 'cancel' : 'early_discount', amount_minor: fromMinor(adjustment), currency: contract.currency,
  });
  return applyParts(contract.installments, allocateAdjustment(contract.installments, adjustment).parts, 'adjusted');
}

/** Writes off what is left. Giving money back to the customer waits for the owner's answer to M3. */
export async function cancelContract(ops: LocalOperations, actor: Actor, input: { contractId: string; reason: string }): Promise<void> {
  await ops.run('contract.cancel', actor, (tx) => closeContract(tx, input.contractId, 'cancelled', input.reason, 'outstanding'));
}

/** The manager enters the discount (M2 is open, so nothing is calculated). The customer pays the rest now. */
export function settleEarly(ops: LocalOperations, actor: Actor, input: { contractId: string; discount: bigint; reason: string; cashBoxId: string }): Promise<Receipt | null> {
  return ops.run('contract.settle_early', actor, async (tx) => {
    const left = outstanding(await closeContract(tx, input.contractId, 'early_settled', input.reason, input.discount));
    return left > 0n ? insertPayment(tx, input.contractId, left, input.cashBoxId) : null;
  });
}

export async function resolveReview(ops: LocalOperations, actor: Actor, input: { subject: 'review' | 'rejected'; id: string; note?: string }): Promise<void> {
  await ops.run('review.resolve', actor, (tx) =>
    tx.insert('review_resolutions', uuidv7(), {
      review_item_id: input.subject === 'review' ? input.id : null, rejected_operation_id: input.subject === 'rejected' ? input.id : null, decision: 'acknowledged', note: clean(input.note),
    }));
}

/** Business dates are Baghdad dates. Iraq has been on UTC+3 all year since 2008. */
export function baghdadDate(instant: string): string {
  return new Date(new Date(instant).getTime() + 3 * 3_600_000).toISOString().slice(0, 10);
}

