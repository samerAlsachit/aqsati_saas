import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { operationSpecs, rejectionCodes, reviewTypes } from '@aqsati/contracts';
import { expect, it } from 'vitest';
import ar from '../../src/renderer/i18n/ar.json' with { type: 'json' };
import ckb from '../../src/renderer/i18n/ckb.json' with { type: 'json' };

const words: Record<string, Record<string, string>> = { ar, ckb };
const holes = (text: string) => (text.match(/\{\w+\}/g) ?? []).sort();

it('has the same texts with the same values in both languages', () => {
  expect(Object.keys(ckb)).toEqual(Object.keys(ar));
  for (const [key, text] of Object.entries(ar)) {
    expect([key, holes((ckb as Record<string, string>)[key]!)]).toEqual([key, holes(text)]);
    expect(text.trim() && (ckb as Record<string, string>)[key]!.trim(), key).toBeTruthy();
  }
});

it('explains every code the server can send', () => {
  const keys = [...rejectionCodes.map((c) => `rejection.${c}`), ...reviewTypes.flatMap((c) => [`review.${c}`, `review.${c}.help`]), ...Object.keys(operationSpecs).map((o) => `op.${o}`)];
  for (const [language, list] of Object.entries(words)) expect([language, keys.filter((k) => !list[k])]).toEqual([language, []]);
});

it('explains every error that the program can show', () => {
  const root = path.resolve(import.meta.dirname, '../../../..');
  const sources = ['apps/shop/src/main', 'packages/shop-core/src'].flatMap((d) => readdirSync(path.join(root, d)).filter((f) => f.endsWith('.ts')).map((f) => readFileSync(path.join(root, d, f), 'utf8'))).join('\n');
  const codes = new Set([...sources.matchAll(/(?:LocalOperationError|LinkError|DeviceStoreError)\('(\w+)'\)/g)].map((m) => m[1]!));
  expect(codes.size).toBeGreaterThan(15);
  // Mistakes of ours that a user cannot cause. They show the general message.
  const internal = ['OPERATION_TOO_LARGE', 'SERIALS_MISSING', 'DISCOUNT_TOO_LARGE'];
  expect([...codes].filter((c) => !internal.includes(c) && !(`error.${c}` in ar))).toEqual([]);
});
