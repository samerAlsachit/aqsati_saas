import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  allocateAdjustment,
  allocatePayment,
  applyParts,
  buildSchedule,
  outstanding,
  reverseAllocation,
  roundingUnit,
  type Allocation,
  type Currency,
  type InstallmentState,
} from '../src/index.js';

const currency = fc.constantFrom<Currency>('IQD', 'USD');
const runs = { numRuns: 2000 };
const sum = (values: bigint[]) => values.reduce((a, b) => a + b, 0n);

const contract = fc
  .record({ currency, months: fc.integer({ min: 1, max: 36 }), extra: fc.bigInt(0n, 5_000_000n) })
  .map(({ currency, months, extra }): InstallmentState[] =>
    buildSchedule(BigInt(months) * roundingUnit(currency) + extra, months, currency).map((amount, i) => ({
      id: `i${i + 1}`,
      seq: i + 1,
      amount,
      allocated: 0n,
      adjusted: 0n,
    })),
  );

function assertBounds(installments: InstallmentState[]) {
  for (const i of installments) {
    expect(i.allocated >= 0n && i.adjusted >= 0n && i.allocated + i.adjusted <= i.amount).toBe(true);
  }
}

describe('schedule properties', () => {
  it('sums to the remaining amount, in round installments, with the largest last', () => {
    fc.assert(
      fc.property(currency, fc.integer({ min: 1, max: 120 }), fc.bigInt(0n, 9_000_000_000_000n), (cur, months, extra) => {
        const unit = roundingUnit(cur);
        const remaining = BigInt(months) * unit + extra;
        const schedule = buildSchedule(remaining, months, cur);
        expect(schedule).toHaveLength(months);
        expect(sum(schedule)).toBe(remaining);
        const last = schedule.at(-1)!;
        for (const amount of schedule.slice(0, -1)) {
          expect(amount > 0n && amount % unit === 0n && amount <= last).toBe(true);
        }
      }),
      runs,
    );
  });
});

type Step = { kind: 'pay' | 'discount'; amount: bigint } | { kind: 'reverse'; index: number };
const step: fc.Arbitrary<Step> = fc.oneof(
  { weight: 5, arbitrary: fc.record({ kind: fc.constant('pay' as const), amount: fc.bigInt(1n, 900_000n) }) },
  { weight: 1, arbitrary: fc.record({ kind: fc.constant('discount' as const), amount: fc.bigInt(1n, 900_000n) }) },
  { weight: 2, arbitrary: fc.record({ kind: fc.constant('reverse' as const), index: fc.nat(50) }) },
);

describe('allocation properties', () => {
  it('never loses money and never overfills an installment, after any sequence', () => {
    fc.assert(
      fc.property(contract, fc.array(step, { maxLength: 25 }), (start, steps) => {
        let state = start;
        const live: Allocation[] = [];
        for (const s of steps) {
          if (s.kind === 'pay') {
            const a = allocatePayment(state, s.amount);
            expect(sum(a.parts.map((p) => p.amount)) + a.credit).toBe(s.amount);
            state = applyParts(state, a.parts, 'allocated');
            live.push(a);
          } else if (s.kind === 'discount') {
            const a = allocateAdjustment(state, s.amount);
            expect(sum(a.parts.map((p) => p.amount)) + a.unabsorbed).toBe(s.amount);
            state = applyParts(state, a.parts, 'adjusted');
          } else if (s.kind === 'reverse' && live.length > 0) {
            const [original] = live.splice(s.index % live.length, 1);
            state = applyParts(state, reverseAllocation(original!).parts, 'allocated');
          }
          assertBounds(state);
        }
        expect(sum(state.map((i) => i.allocated))).toBe(sum(live.flatMap((a) => a.parts.map((p) => p.amount))));
      }),
      runs,
    );
  });

  it('gives the same totals in any arrival order when there is no reversal or discount', () => {
    fc.assert(
      fc.property(
        contract,
        fc.array(fc.bigInt(1n, 900_000n), { minLength: 1, maxLength: 10 }).chain((a) =>
          fc.tuple(fc.constant(a), fc.shuffledSubarray(a, { minLength: a.length, maxLength: a.length })),
        ),
        (start, [first, second]) => {
          const run = (amounts: bigint[]) =>
            amounts.reduce((state, amount) => applyParts(state, allocatePayment(state, amount).parts, 'allocated'), start);
          expect(run(second)).toEqual(run(first));
        },
      ),
      runs,
    );
  });

  it('a payment followed by its reversal restores every balance', () => {
    fc.assert(
      fc.property(contract, fc.bigInt(0n, 2_000_000n), fc.bigInt(1n, 9_000_000n), (start, before, amount) => {
        const state = before === 0n ? start : applyParts(start, allocatePayment(start, before).parts, 'allocated');
        const paid = allocatePayment(state, amount);
        const after = applyParts(state, paid.parts, 'allocated');
        const undo = reverseAllocation(paid);
        expect(applyParts(after, undo.parts, 'allocated')).toEqual(state);
        expect(paid.credit + undo.credit).toBe(0n);
      }),
      runs,
    );
  });

  it('a discount for everything left closes the contract', () => {
    fc.assert(
      fc.property(contract, fc.bigInt(1n, 900_000n), (start, paid) => {
        const state = applyParts(start, allocatePayment(start, paid).parts, 'allocated');
        const left = outstanding(state);
        fc.pre(left > 0n);
        const discount = allocateAdjustment(state, left);
        expect(discount.unabsorbed).toBe(0n);
        expect(outstanding(applyParts(state, discount.parts, 'adjusted'))).toBe(0n);
      }),
      runs,
    );
  });
});
