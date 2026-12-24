import { describe, expect, it } from 'vitest';
import { capacity, formatMinor, fromMinor, parseTypedAmount, sameAllocation, toMinor } from '../src/index.js';

describe('money boundaries', () => {
  it('formats with thousands separators', () => {
    expect(formatMinor(1_000_000n, 'IQD')).toBe('1,000,000');
    expect(formatMinor(-83_250n, 'IQD')).toBe('-83,250');
    expect(formatMinor(0n, 'IQD')).toBe('0');
    expect(formatMinor(8_300n, 'USD')).toBe('83.00');
    expect(formatMinor(-123_456_705n, 'USD')).toBe('-1,234,567.05');
  });

  it('reads typed amounts in Latin, Arabic and Kurdish digits', () => {
    expect(parseTypedAmount('83,250', 'IQD')).toBe(83_250n);
    expect(parseTypedAmount('٨٣٬٢٥٠', 'IQD')).toBe(83_250n);
    expect(parseTypedAmount('۸۳۲۵۰', 'IQD')).toBe(83_250n);
    expect(parseTypedAmount('83.5', 'USD')).toBe(8_350n);
    expect(parseTypedAmount('83', 'USD')).toBe(8_300n);
  });

  it('refuses anything that is not a positive amount', () => {
    for (const text of ['', '0', '-5', '1e6', '12.345', 'abc', '99999999999999']) {
      expect(parseTypedAmount(text, 'USD'), text).toBeNull();
    }
    expect(parseTypedAmount('83.5', 'IQD')).toBeNull();
  });

  it('refuses fractions and unsafe numbers', () => {
    expect(() => toMinor(0.5)).toThrow('AMOUNT_NOT_INTEGER');
    expect(() => toMinor(Number.MAX_SAFE_INTEGER + 1)).toThrow('AMOUNT_NOT_INTEGER');
    expect(() => toMinor(10_000_000_000_001)).toThrow('AMOUNT_OUT_OF_RANGE');
    expect(() => fromMinor(-10_000_000_000_001n)).toThrow('AMOUNT_OUT_OF_RANGE');
    expect(toMinor(83_250)).toBe(83_250n);
  });

  it('detects corrupted installments instead of hiding them', () => {
    expect(() => capacity({ id: 'a', seq: 1, amount: 100n, allocated: 90n, adjusted: 20n })).toThrow('INVALID_INSTALLMENT');
  });

  it('compares splits part by part', () => {
    const a = { parts: [{ installmentId: '1', amount: 5n }], credit: 0n };
    expect(sameAllocation(a, { parts: [{ installmentId: '1', amount: 5n }], credit: 0n })).toBe(true);
    expect(sameAllocation(a, { parts: [{ installmentId: '1', amount: 4n }], credit: 1n })).toBe(false);
    expect(sameAllocation(a, { parts: [{ installmentId: '2', amount: 5n }], credit: 0n })).toBe(false);
  });
});
