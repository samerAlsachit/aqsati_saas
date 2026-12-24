import {
  allocateAdjustment, allocatePayment, applyParts, reverseAllocation, toMinor,
  type Allocation, type Currency, type InstallmentState,
} from '@aqsati/money-core';

interface Reader {
  getAll<T>(sql: string, params?: unknown[]): Promise<T[]>;
  getOptional<T>(sql: string, params?: unknown[]): Promise<T | null>;
}

export interface ContractView {
  id: string;
  customerId: string;
  branchId: string;
  currency: Currency;
  status: 'active' | 'completed' | 'cancelled' | 'rescheduled';
  installments: (InstallmentState & { dueOn: string })[];
}

export const splitToJson = (split: Allocation): string =>
  JSON.stringify({ parts: split.parts.map((p) => ({ installment_id: p.installmentId, amount_minor: Number(p.amount) })), credit_minor: Number(split.credit) });

export function splitFromJson(json: string): Allocation {
  const value = JSON.parse(json) as { parts: { installment_id: string; amount_minor: number }[]; credit_minor: number };
  return { parts: value.parts.map((p) => ({ installmentId: p.installment_id, amount: toMinor(p.amount_minor) })), credit: toMinor(value.credit_minor) };
}

/**
 * The contract as this device knows it: the server's balances plus the effect of
 * local movements the server has not processed yet, those with no `received_at`
 * (ADR-0007). The calculation is the server's own.
 */
export async function loadContract(db: Reader, contractId: string): Promise<ContractView | null> {
  const contract = await db.getOptional<{ customer_id: string; branch_id: string; currency: Currency; base_status: ContractView['status'] | null }>(
    `SELECT c.customer_id, c.branch_id, c.currency, b.base_status FROM contracts c LEFT JOIN contract_balances b ON b.id = c.id WHERE c.id = ?`, [contractId],
  );
  if (!contract) return null;
  const rows = await db.getAll<{ id: string; seq: number; due_on: string; amount_minor: number; allocated: number; adjusted: number }>(
    `SELECT i.id, i.seq, i.due_on, i.amount_minor, COALESCE(b.allocated_minor, 0) AS allocated, COALESCE(b.adjusted_minor, 0) AS adjusted
     FROM installments i LEFT JOIN installment_balances b ON b.id = i.id WHERE i.contract_id = ? ORDER BY i.seq`, [contractId],
  );
  const dueOn = new Map(rows.map((r) => [r.id, r.due_on]));
  let state: InstallmentState[] = rows.map((r) => ({ id: r.id, seq: r.seq, amount: toMinor(r.amount_minor), allocated: toMinor(r.allocated), adjusted: toMinor(r.adjusted) }));
  let status = contract.base_status ?? 'active';

  // Client ids are UUIDv7, so their order is the order in which this device made them.
  const pending = await db.getAll<{ id: string; source: 'adjustment' | 'payment' | 'event'; kind: string; amount: number | null; reverses: string | null }>(
    `SELECT id, 'event' AS source, type AS kind, NULL AS amount, NULL AS reverses FROM contract_events WHERE contract_id = ? AND received_at IS NULL
     UNION ALL SELECT id, 'adjustment', kind, amount_minor, NULL FROM contract_adjustments WHERE contract_id = ? AND received_at IS NULL
     UNION ALL SELECT id, 'payment', kind, applied_minor, reverses_payment_id FROM payments WHERE contract_id = ? AND received_at IS NULL
     ORDER BY id`, [contractId, contractId, contractId],
  );
  const local = new Map<string, Allocation>();
  for (const item of pending) {
    if (item.source === 'event') {
      if (item.kind === 'cancelled' || item.kind === 'returned') status = 'cancelled';
      else if (item.kind === 'rescheduled') status = 'rescheduled';
    } else if (item.source === 'adjustment') {
      state = applyParts(state, allocateAdjustment(state, toMinor(item.amount!)).parts, 'adjusted');
    } else if (item.kind === 'reversal') {
      const undo = reverseAllocation(local.get(item.reverses!) ?? (await serverAllocation(db, item.reverses!)));
      state = applyParts(state, undo.parts, 'allocated');
    } else if (status !== 'cancelled' && status !== 'rescheduled') {
      const split = allocatePayment(state, toMinor(item.amount!));
      local.set(item.id, split);
      state = applyParts(state, split.parts, 'allocated');
    }
  }
  if (status === 'active' || status === 'completed') status = state.every((i) => i.allocated + i.adjusted === i.amount) ? 'completed' : 'active';
  return {
    id: contractId, customerId: contract.customer_id, branchId: contract.branch_id, currency: contract.currency, status,
    installments: state.map((i) => ({ ...i, dueOn: dueOn.get(i.id)! })),
  };
}

export async function serverAllocation(db: Reader, paymentId: string): Promise<Allocation> {
  const parts = await db.getAll<{ installment_id: string; amount_minor: number }>('SELECT installment_id, amount_minor FROM payment_allocations WHERE payment_id = ?', [paymentId]);
  const credit = await db.getOptional<{ total: number | null }>('SELECT sum(amount_minor) AS total FROM customer_credit_entries WHERE payment_id = ?', [paymentId]);
  return { parts: parts.map((p) => ({ installmentId: p.installment_id, amount: toMinor(p.amount_minor) })), credit: toMinor(credit?.total ?? 0) };
}
