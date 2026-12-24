import { MoneyError } from './errors.js';

export interface InstallmentState {
  readonly id: string;
  /** 0 is the down payment. */
  readonly seq: number;
  readonly amount: bigint;
  readonly allocated: bigint;
  readonly adjusted: bigint;
}

export interface Part {
  readonly installmentId: string;
  readonly amount: bigint;
}

export interface Allocation {
  readonly parts: Part[];
  /** What no installment could take. It becomes customer credit. */
  readonly credit: bigint;
}

export interface AdjustmentAllocation {
  readonly parts: Part[];
  /** Discount that found nothing left to reduce. It needs a review. */
  readonly unabsorbed: bigint;
}

export function capacity(installment: InstallmentState): bigint {
  const left = installment.amount - installment.adjusted - installment.allocated;
  if (installment.amount < 0n || installment.allocated < 0n || installment.adjusted < 0n || left < 0n) {
    throw new MoneyError('INVALID_INSTALLMENT');
  }
  return left;
}

function fill(ordered: readonly InstallmentState[], amount: bigint): { parts: Part[]; left: bigint } {
  if (amount <= 0n) throw new MoneyError('AMOUNT_NOT_POSITIVE');
  let left = amount;
  const parts: Part[] = [];
  for (const installment of ordered) {
    const room = capacity(installment);
    const take = room < left ? room : left;
    if (take > 0n) {
      parts.push({ installmentId: installment.id, amount: take });
      left -= take;
    }
  }
  return { parts, left };
}

/** Payment: oldest installment first, the rest becomes credit. */
export function allocatePayment(installments: readonly InstallmentState[], amount: bigint): Allocation {
  const { parts, left } = fill([...installments].sort((a, b) => a.seq - b.seq), amount);
  return { parts, credit: left };
}

/** Discount or write-off: last installment first, so the customer still pays the oldest ones. */
export function allocateAdjustment(installments: readonly InstallmentState[], amount: bigint): AdjustmentAllocation {
  const { parts, left } = fill([...installments].sort((a, b) => b.seq - a.seq), amount);
  return { parts, unabsorbed: left };
}

/** A reversal takes back exactly what the original payment gave. */
export function reverseAllocation(original: Allocation): Allocation {
  return {
    parts: original.parts.map((p) => ({ installmentId: p.installmentId, amount: -p.amount })),
    credit: original.credit === 0n ? 0n : -original.credit,
  };
}

export function applyParts(
  installments: readonly InstallmentState[],
  parts: readonly Part[],
  field: 'allocated' | 'adjusted',
): InstallmentState[] {
  const byId = new Map<string, bigint>();
  for (const part of parts) byId.set(part.installmentId, (byId.get(part.installmentId) ?? 0n) + part.amount);
  return installments.map((i) => {
    const delta = byId.get(i.id);
    return delta === undefined ? i : { ...i, [field]: i[field] + delta };
  });
}

export function outstanding(installments: readonly InstallmentState[]): bigint {
  return installments.reduce((sum, i) => sum + capacity(i), 0n);
}

/** True when both sides split the money in the same way, part by part. */
export function sameAllocation(a: Allocation, b: Allocation): boolean {
  if (a.credit !== b.credit || a.parts.length !== b.parts.length) return false;
  const other = new Map(b.parts.map((p) => [p.installmentId, p.amount]));
  return a.parts.every((p) => other.get(p.installmentId) === p.amount);
}
