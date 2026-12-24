import { MoneyError } from './errors.js';
import { MAX_AMOUNT, roundingUnit, type Currency } from './money.js';

export const MAX_MONTHS = 120;

/**
 * Splits the remaining amount into monthly installments. Every installment is
 * rounded down to the currency unit and the last one takes the difference, so
 * the sum is always exactly the remaining amount.
 */
export function buildSchedule(remaining: bigint, months: number, currency: Currency): bigint[] {
  if (remaining <= 0n) throw new MoneyError('AMOUNT_NOT_POSITIVE');
  if (remaining > MAX_AMOUNT) throw new MoneyError('AMOUNT_OUT_OF_RANGE');
  if (!Number.isInteger(months) || months < 1 || months > MAX_MONTHS) throw new MoneyError('MONTHS_OUT_OF_RANGE');
  if (months === 1) return [remaining];
  const unit = roundingUnit(currency);
  const count = BigInt(months);
  const regular = (remaining / count / unit) * unit;
  if (regular === 0n) throw new MoneyError('INSTALLMENT_BELOW_UNIT');
  const amounts = new Array<bigint>(months - 1).fill(regular);
  amounts.push(remaining - regular * (count - 1n));
  return amounts;
}

/**
 * Monthly due dates counted from the first one, so 31 January is followed by
 * 28 February and then 31 March, not 28 March.
 */
export function dueDates(firstDueOn: string, months: number): string[] {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(firstDueOn);
  if (!match) throw new MoneyError('INVALID_DATE');
  if (!Number.isInteger(months) || months < 1 || months > MAX_MONTHS) throw new MoneyError('MONTHS_OUT_OF_RANGE');
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12 || day < 1 || day > daysInMonth(year, month)) throw new MoneyError('INVALID_DATE');
  return Array.from({ length: months }, (_, i) => {
    const index = month - 1 + i;
    const y = year + Math.floor(index / 12);
    const m = (index % 12) + 1;
    const d = Math.min(day, daysInMonth(y, m));
    return `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
  });
}

function daysInMonth(year: number, month: number): number {
  if (month === 2) return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0 ? 29 : 28;
  return month === 4 || month === 6 || month === 9 || month === 11 ? 30 : 31;
}
