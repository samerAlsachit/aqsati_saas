import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { allocateAdjustment, allocatePayment, buildSchedule, dueDates, type Currency } from '../src/index.js';

const load = (name: string) =>
  JSON.parse(readFileSync(new URL(`../../vectors/${name}.json`, import.meta.url), 'utf8'));

type Named = { name: string };
type Row = [seq: number, amount: number, allocated: number, adjusted: number];
const states = (rows: Row[]) =>
  rows.map(([seq, amount, allocated, adjusted]) => ({
    id: String(seq),
    seq,
    amount: BigInt(amount),
    allocated: BigInt(allocated),
    adjusted: BigInt(adjusted),
  }));
const parts = (rows: [number, number][]) => rows.map(([seq, amount]) => ({ installmentId: String(seq), amount: BigInt(amount) }));

describe('schedule vectors', () => {
  const file = load('schedule');
  it.each(file.valid as ({ remaining: number; months: number; currency: Currency; regular: number | null; last: number } & Named)[])('$name', (v) => {
    const got = buildSchedule(BigInt(v.remaining), v.months, v.currency);
    expect(got).toHaveLength(v.months);
    expect(got.at(-1)).toBe(BigInt(v.last));
    for (const amount of got.slice(0, -1)) expect(amount).toBe(BigInt(v.regular!));
  });
  it.each(file.errors as ({ remaining: number; months: number; currency: Currency; error: string } & Named)[])('$name', (v) => {
    expect(() => buildSchedule(BigInt(v.remaining), v.months, v.currency)).toThrow(v.error);
  });
});

describe('due date vectors', () => {
  const file = load('due-dates');
  it.each(file.valid as ({ first: string; months: number; dates: string[] } & Named)[])('$name', (v) => {
    expect(dueDates(v.first, v.months)).toEqual(v.dates);
  });
  it.each(file.errors as ({ first: string; months: number; error: string } & Named)[])('$name', (v) => {
    expect(() => dueDates(v.first, v.months)).toThrow(v.error);
  });
});

describe('allocation vectors', () => {
  const file = load('allocation');
  it.each(file.payments as ({ installments: Row[]; amount: number; parts: [number, number][]; credit: number } & Named)[])('$name', (v) => {
    expect(allocatePayment(states(v.installments), BigInt(v.amount))).toEqual({ parts: parts(v.parts), credit: BigInt(v.credit) });
  });
  it.each(file.adjustments as ({ installments: Row[]; amount: number; parts: [number, number][]; unabsorbed: number } & Named)[])('$name', (v) => {
    expect(allocateAdjustment(states(v.installments), BigInt(v.amount))).toEqual({
      parts: parts(v.parts),
      unabsorbed: BigInt(v.unabsorbed),
    });
  });
});
