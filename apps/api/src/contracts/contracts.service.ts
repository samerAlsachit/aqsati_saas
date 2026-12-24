import { Injectable } from '@nestjs/common';
import type { ParsedChanges } from '@aqsati/contracts';
import { allocateAdjustment, buildSchedule, dueDates, MoneyError, type AdjustmentAllocation } from '@aqsati/money-core';
import { uuidv7 } from 'uuidv7';
import { InventoryService } from '../inventory/inventory.service.js';
import { PaymentsService } from '../payments/payments.service.js';
import { movement, Reject, withoutLocal, type OpContext } from '../sync/context.js';
import { BalancesService } from './balances.service.js';

type Create = ParsedChanges<'contract.create'>['put'];
type Close = { contract_events: ParsedChanges<'contract.cancel'>['put']['contract_events'] | ParsedChanges<'contract.settle_early'>['put']['contract_events']; contract_adjustments: ParsedChanges<'contract.cancel'>['put']['contract_adjustments'] | ParsedChanges<'contract.settle_early'>['put']['contract_adjustments'] };

@Injectable()
export class ContractsService {
  constructor(
    private readonly balances: BalancesService,
    private readonly payments: PaymentsService,
    private readonly inventory: InventoryService,
  ) {}

  async create(ctx: OpContext, put: Create): Promise<void> {
    const { id, data } = put.contracts[0]!;
    if (data.financed_total_minor !== data.cash_price_minor - data.down_payment_minor + data.profit_minor) {
      throw new Reject('MALFORMED', 'the contract totals do not add up');
    }
    const belongs = (row: { data: { contract_id: string; customer_id: string } }) => row.data.contract_id === id && row.data.customer_id === data.customer_id;
    if (![...put.contract_lines, ...put.installments, ...put.payments].every(belongs) || put.installments.some((i) => i.data.currency !== data.currency)) {
      throw new Reject('MALFORMED', 'a row does not belong to this contract');
    }
    await ctx.tx.insert('contracts', [{ tenant_id: ctx.tenantId, id, ...withoutLocal(data), ...movement(ctx) }]);
    await ctx.tx.insert('contract_lines', put.contract_lines.map((l) => ({ tenant_id: ctx.tenantId, id: l.id, ...l.data })));
    await ctx.tx.insert('installments', put.installments.map((i) => ({ tenant_id: ctx.tenantId, id: i.id, ...i.data })));
    await this.balances.refresh(ctx.tx, id);

    const problem = scheduleProblem(put);
    if (problem) {
      ctx.review({ type: 'SCHEDULE_MISMATCH', severity: 'high', entityTable: 'contracts', entityId: id, customerId: data.customer_id, details: { contract_no: data.contract_no, problem } });
    }
    await this.inventory.sell(ctx, put);
    for (const payment of put.payments) await this.payments.record(ctx, payment);
  }

  async cancel(ctx: OpContext, put: ParsedChanges<'contract.cancel'>['put']): Promise<void> {
    await this.close(ctx, put);
  }

  /** The discount comes first, so the final payment only finds what the customer still owes. */
  async settleEarly(ctx: OpContext, put: ParsedChanges<'contract.settle_early'>['put']): Promise<void> {
    if (put.payments.some((p) => p.data.contract_id !== put.contract_events[0]!.data.contract_id)) throw new Reject('MALFORMED', 'the payment is for another contract');
    await this.close(ctx, put);
    for (const payment of put.payments) await this.payments.record(ctx, payment);
  }

  private async close(ctx: OpContext, put: Close): Promise<void> {
    const event = put.contract_events[0]!;
    const { contract_id: contractId, customer_id: customerId } = event.data;
    const adjustment = put.contract_adjustments[0];
    const contract = await this.balances.load(ctx.tx, contractId);
    if (!contract || contract.customerId !== customerId) throw new Reject('PARENT_MISSING', 'the contract does not exist');
    if (adjustment && (adjustment.data.contract_id !== contractId || adjustment.data.event_id !== event.id || adjustment.data.currency !== contract.currency)) {
      throw new Reject('MALFORMED', 'the adjustment does not belong to this event');
    }
    const seen = new Set(event.data.seen_payment_ids);
    const known = await ctx.tx.rows<{ id: string; receipt_no: string; amount_minor: bigint; occurred_at: Date }>('SELECT id, receipt_no, amount_minor, occurred_at FROM payments WHERE contract_id = $1 ORDER BY server_seq', [contractId]);
    const unseen = known.filter((p) => !seen.has(p.id));

    await ctx.tx.insert('contract_events', [{ tenant_id: ctx.tenantId, id: event.id, ...withoutLocal(event.data), approved_by_user_id: ctx.approverId, ...movement(ctx) }]);
    if (adjustment) await ctx.tx.insert('contract_adjustments', [{ tenant_id: ctx.tenantId, id: adjustment.id, ...withoutLocal(adjustment.data), ...movement(ctx) }]);

    const common = { entityTable: 'contracts', entityId: contractId, customerId };
    if (contract.status !== 'active') {
      ctx.review({ type: 'DOUBLE_CLOSE', severity: 'high', ...common, details: { event: event.data.type, status: contract.status } });
      await this.balances.refresh(ctx.tx, contractId);
      return;
    }
    let result: AdjustmentAllocation = { parts: [], unabsorbed: 0n };
    if (adjustment) {
      result = allocateAdjustment(contract.installments, adjustment.data.amount_minor);
      await ctx.tx.insert('adjustment_allocations', result.parts.map((part) => ({
        tenant_id: ctx.tenantId, id: uuidv7(), adjustment_id: adjustment.id, installment_id: part.installmentId,
        contract_id: contractId, customer_id: customerId, amount_minor: part.amount, currency: contract.currency,
      })));
    }
    if (unseen.length > 0) {
      ctx.review({ type: 'UNSEEN_PAYMENT_ON_CLOSE', severity: 'high', ...common, details: { event: event.data.type, payments: unseen, unabsorbed_minor: result.unabsorbed, currency: contract.currency } });
    } else if (result.unabsorbed > 0n) {
      ctx.review({ type: 'ADJUSTMENT_UNABSORBED', severity: 'high', ...common, details: { event: event.data.type, unabsorbed_minor: result.unabsorbed, currency: contract.currency } });
    }
    await this.balances.refresh(ctx.tx, contractId);
  }
}

/** The device prints the schedule offline. The server calculates it again with the same function. */
function scheduleProblem(put: Create): string | null {
  const { data } = put.contracts[0]!;
  const rows = [...put.installments].sort((a, b) => a.data.seq - b.data.seq);
  const down = rows.filter((r) => r.data.seq === 0);
  const regular = rows.filter((r) => r.data.seq > 0);
  const expectedDown = data.kind === 'cash' ? data.cash_price_minor : data.down_payment_minor;
  if (down.reduce((sum, r) => sum + r.data.amount_minor, 0n) !== expectedDown) return 'down_payment';
  if (data.financed_total_minor === 0n && data.months === 0) return regular.length === 0 ? null : 'installments';
  if (regular.length !== data.months || !data.first_due_on) return 'months';
  try {
    const amounts = buildSchedule(data.financed_total_minor, data.months, data.currency);
    const dates = dueDates(data.first_due_on, data.months);
    if (regular.some((r, i) => r.data.seq !== i + 1 || r.data.amount_minor !== amounts[i])) return 'amounts';
    return regular.some((r, i) => r.data.due_on !== dates[i]) ? 'dates' : null;
  } catch (error) {
    if (error instanceof MoneyError) return error.code;
    throw error;
  }
}
