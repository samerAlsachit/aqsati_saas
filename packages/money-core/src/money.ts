import { MoneyError } from './errors.js';

export type Currency = 'IQD' | 'USD';

/** Largest single amount, well inside the integers JSON can carry exactly. */
export const MAX_AMOUNT = 10_000_000_000_000n;

/** Smallest amount an installment may be rounded to, in minor units. */
export function roundingUnit(currency: Currency): bigint {
  return currency === 'IQD' ? 250n : 100n;
}

/** The only place where a JSON or SQLite number becomes money. */
export function toMinor(value: number | bigint): bigint {
  if (typeof value === 'number' && !Number.isSafeInteger(value)) throw new MoneyError('AMOUNT_NOT_INTEGER');
  const amount = BigInt(value);
  if (amount > MAX_AMOUNT || amount < -MAX_AMOUNT) throw new MoneyError('AMOUNT_OUT_OF_RANGE');
  return amount;
}

/** Money going into JSON or SQLite. */
export function fromMinor(amount: bigint): number {
  if (amount > MAX_AMOUNT || amount < -MAX_AMOUNT) throw new MoneyError('AMOUNT_OUT_OF_RANGE');
  return Number(amount);
}

function groupThousands(digits: string): string {
  return digits.replace(/\B(?=(\d{3})+$)/g, ',');
}

/** `1,000,000` for IQD and `83.00` for USD. The caller adds the currency label. */
export function formatMinor(amount: bigint, currency: Currency): string {
  const sign = amount < 0n ? '-' : '';
  const abs = amount < 0n ? -amount : amount;
  if (currency === 'IQD') return sign + groupThousands(abs.toString());
  const cents = (abs % 100n).toString().padStart(2, '0');
  return `${sign}${groupThousands((abs / 100n).toString())}.${cents}`;
}

/** Reads what a person typed. Returns null when it is not a valid positive amount. */
export function parseTypedAmount(text: string, currency: Currency): bigint | null {
  const latin = text
    .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660))
    .replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x06f0))
    .replace(/٫/g, '.')
    .replace(/[,٬\s]/g, '');
  const match = /^(\d{1,14})(?:\.(\d{1,2}))?$/.exec(latin);
  if (!match) return null;
  const whole = BigInt(match[1]!);
  const fraction = match[2];
  if (currency === 'IQD' && fraction !== undefined) return null;
  const amount = currency === 'IQD' ? whole : whole * 100n + BigInt((fraction ?? '').padEnd(2, '0'));
  return amount > 0n && amount <= MAX_AMOUNT ? amount : null;
}
