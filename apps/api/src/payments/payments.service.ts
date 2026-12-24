import { Injectable } from '@nestjs/common';
import type { ParsedChanges } from '@aqsati/contracts';
import { allocatePayment, reverseAllocation, sameAllocation, type Allocation } from '@aqsati/money-core';
import { uuidv7 } from 'uuidv7';
import { BalancesService } from '../contracts/balances.service.js';
import { movement, Reject, withoutLocal, type OpContext } from '../sync/context.js';

type PaymentRow = ParsedChanges<'payment.create'>['put']['payments'][number];
type ReversalRow = ParsedChanges<'payment.reverse'>['put']['payments'][number];

type PaymentColumns = {
  customer_id: string; cash_box_id: string; collector_user_id: string | null; receipt_no: string; amount_minor: bigint; currency: string;
} & Record<string, unknown>;

@Injectable()
export class PaymentsService {
  constructor(private readonly balances: BalancesService) {}

  /** Saves the payment, splits it in the same transaction, and marks what the device could not know. */
  async record(ctx: OpContext, { id, data }: PaymentRow): Promise<void> {
    const contract = await this.balances.load(ctx.tx, data.contract_id);
    if (!contract || contract.customerId !== data.customer_id) throw new Reject('PARENT_MISSING', 'the contract does not exist');
    if (data.currency !== contract.currency || data.applied_currency !== contract.currency || data.amount_minor !== data.applied_minor) {
      throw new Reject('MALFORMED', 'payments in another currency are not supported yet');
    }
    await this.insert(ctx, id, withoutLocal(data));

    if (contract.status === 'cancelled' || contract.status === 'rescheduled') {
      ctx.review({
        type: contract.status === 'cancelled' ? 'PAYMENT_ON_CANCELLED' : 'PAYMENT_ON_RESCHEDULED', severity: 'high',
        entityTable: 'payments', entityId: id, customerId: data.customer_id,
        details: { contract_id: data.contract_id, receipt_no: data.receipt_no, amount_minor: data.applied_minor, currency: data.currency },
      });
      return;
    }
    const actual = allocatePayment(contract.installments, data.applied_minor);
    await this.saveAllocation(ctx, id, data, actual);
    const shown: Allocation = {
      parts: data.provisional_split.parts.map((p) => ({ installmentId: p.installment_id, amount: p.amount_minor })),
      credit: data.provisional_split.credit_minor,
    };
    if (!sameAllocation(shown, actual)) {
      ctx.review({
        type: 'ALLOCATION_DIFFERS', severity: 'normal', entityTable: 'payments', entityId: id, customerId: data.customer_id,
        details: {
          contract_id: data.contract_id, receipt_no: data.receipt_no, amount_minor: data.applied_minor, currency: data.currency,
          shown: data.provisional_split, actual: { parts: actual.parts.map((p) => ({ installment_id: p.installmentId, amount_minor: p.amount })), credit_minor: actual.credit },
        },
      });
    }
  }

  /** A full reversal. It takes back the original split and does not move later payments. */
  async reverse(ctx: OpContext, { id, data }: ReversalRow): Promise<void> {
    const original = await ctx.tx.maybeOne<{ amount_minor: bigint; currency: string; customer_id: string; contract_id: string; kind: string; already: boolean }>(
      `SELECT amount_minor, currency, customer_id, contract_id, kind,
              EXISTS (SELECT 1 FROM payments r WHERE r.reverses_payment_id = p.id) AS already
       FROM payments p WHERE id = $1`, [data.reverses_payment_id],
    );
    if (!original || original.customer_id !== data.customer_id || original.contract_id !== data.contract_id) {
      throw new Reject('PARENT_MISSING', 'the original payment does not exist');
    }
    if (original.kind !== 'payment' || data.amount_minor !== -original.amount_minor || data.applied_minor !== data.amount_minor || data.currency !== original.currency || data.applied_currency !== original.currency) {
      throw new Reject('MALFORMED', 'a reversal must take back the whole original payment');
    }
    await this.insert(ctx, id, { ...withoutLocal(data), approved_by_user_id: ctx.approverId });
    if (original.already) {
      ctx.review({
        type: 'DOUBLE_REVERSAL', severity: 'high', entityTable: 'payments', entityId: id, customerId: data.customer_id,
        details: { reverses_payment_id: data.reverses_payment_id, receipt_no: data.receipt_no, amount_minor: data.amount_minor, currency: data.currency },
      });
      return;
    }
    const parts = await ctx.tx.rows<{ installment_id: string; amount_minor: bigint }>('SELECT installment_id, amount_minor FROM payment_allocations WHERE payment_id = $1', [data.reverses_payment_id]);
    const credit = await ctx.tx.maybeOne<{ total: string }>('SELECT COALESCE(sum(amount_minor), 0)::text AS total FROM customer_credit_entries WHERE payment_id = $1', [data.reverses_payment_id]);
    const undo = reverseAllocation({ parts: parts.map((p) => ({ installmentId: p.installment_id, amount: p.amount_minor })), credit: BigInt(credit!.total) });
    await this.saveAllocation(ctx, id, data, undo);
    if (undo.credit !== 0n) {
      const left = await ctx.tx.maybeOne<{ total: string }>('SELECT COALESCE(sum(amount_minor), 0)::text AS total FROM customer_credit_entries WHERE customer_id = $1 AND currency = $2', [data.customer_id, data.currency]);
      if (BigInt(left!.total) < 0n) {
        ctx.review({
          type: 'CREDIT_NEGATIVE', severity: 'high', entityTable: 'payments', entityId: id, customerId: data.customer_id,
          details: { receipt_no: data.receipt_no, credit_minor: BigInt(left!.total), currency: data.currency },
        });
      }
    }
  }

  private async insert(ctx: OpContext, id: string, data: PaymentColumns): Promise<void> {
    if (data.collector_user_id !== ctx.device.collectorUserId) throw new Reject('MALFORMED', 'the collector does not match the device');
    await ctx.tx.insert('payments', [{ tenant_id: ctx.tenantId, id, ...data, ...movement(ctx) }]);

    const common = { entityTable: 'payments', entityId: id, customerId: data.customer_id };
    const basics = { receipt_no: data.receipt_no, amount_minor: data.amount_minor, currency: data.currency };
    const twin = await ctx.tx.maybeOne<{ id: string }>('SELECT id FROM payments WHERE receipt_no = $1 AND id <> $2 LIMIT 1', [data.receipt_no, id]);
    if (twin) ctx.review({ type: 'DUPLICATE_RECEIPT_NO', severity: 'high', ...common, details: { ...basics, other_payment_id: twin.id } });

    const box = await ctx.tx.maybeOne<{ collector_user_id: string | null }>('SELECT collector_user_id FROM cash_boxes WHERE id = $1', [data.cash_box_id]);
    if (box && box.collector_user_id !== ctx.device.collectorUserId) {
      ctx.review({ type: 'CASH_BOX_MISMATCH', severity: 'high', ...common, details: { ...basics, cash_box_id: data.cash_box_id } });
    }
    if (ctx.device.collectorUserId) {
      const assigned = await ctx.tx.maybeOne('SELECT 1 FROM collector_assignments WHERE customer_id = $1 AND collector_user_id = $2 AND active', [data.customer_id, ctx.device.collectorUserId]);
      if (!assigned) ctx.review({ type: 'COLLECTOR_NOT_ASSIGNED', severity: 'normal', ...common, details: basics });
    }
  }

  private async saveAllocation(ctx: OpContext, paymentId: string, data: { contract_id: string; customer_id: string; currency: string }, allocation: Allocation): Promise<void> {
    await ctx.tx.insert('payment_allocations', allocation.parts.map((part) => ({
      tenant_id: ctx.tenantId, id: uuidv7(), payment_id: paymentId, installment_id: part.installmentId,
      contract_id: data.contract_id, customer_id: data.customer_id, amount_minor: part.amount, currency: data.currency,
    })));
    if (allocation.credit !== 0n) {
      await ctx.tx.insert('customer_credit_entries', [{
        tenant_id: ctx.tenantId, id: uuidv7(), customer_id: data.customer_id, payment_id: paymentId, amount_minor: allocation.credit, currency: data.currency,
      }]);
    }
    await this.balances.refresh(ctx.tx, data.contract_id);
  }
}
