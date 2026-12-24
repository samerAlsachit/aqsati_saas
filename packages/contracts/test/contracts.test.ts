import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { envelopeSchema, MalformedOperation, normalizePhone, normalizeSearch, parseChanges } from '../src/index.js';

const vectors = JSON.parse(readFileSync(new URL('../../vectors/search.json', import.meta.url), 'utf8')) as {
  normalize: [string, string][];
  phones: [string, string | null][];
};
const id = '019b5c5e-0000-7000-8000-000000000001';

describe('search text', () => {
  it.each(vectors.normalize)('%s -> %s', (input, output) => expect(normalizeSearch(input)).toBe(output));
  it.each(vectors.phones)('phone %s -> %s', (input, output) => expect(normalizePhone(input)).toBe(output));
});

describe('operation contract', () => {
  const put = (table: string, data: Record<string, string | number | null>) => ({ table, op: 'PUT' as const, id, data });

  it('turns SQLite values into typed values', () => {
    const parsed = parseChanges('customer.create', [
      put('customers', { full_name: ' علي ', archived: 0 }),
      put('customer_phones', { customer_id: id, phone_e164: '+9647701234567', active: 1 }),
    ]);
    expect(parsed.put.customers[0]!.data).toEqual({ full_name: 'علي', mother_name: null, address: null, landmark: null, archived: false });
    expect(parsed.put.customer_phones[0]!.data.active).toBe(true);
  });

  it('refuses other tables, columns, kinds of change and row counts', () => {
    const customer = put('customers', { full_name: 'علي', archived: 0 });
    const refuse = (changes: Parameters<typeof parseChanges>[1]) => expect(() => parseChanges('customer.create', changes)).toThrow(MalformedOperation);
    refuse([customer, put('payments', {})]);
    refuse([customer, put('__proto__', {})]);
    refuse([put('customers', { full_name: 'علي', archived: 0, server_seq: 5 })]);
    refuse([{ ...customer, op: 'DELETE' }]);
    refuse([customer, customer]);
    refuse([]);
  });

  it('refuses money that is not an exact integer', () => {
    const product = (price: number) => () => parseChanges('product.create', [put('products', { name: 'x', is_serialized: 0, cash_price_minor: price, currency: 'IQD', active: 1 })]);
    expect(product(1000)().put.products[0]!.data.cash_price_minor).toBe(1000n);
    expect(product(10.5)).toThrow(MalformedOperation);
    expect(product(-1)).toThrow(MalformedOperation);
    expect(product(1e14)).toThrow(MalformedOperation);
  });

  it('requires UTC timestamps in the envelope', () => {
    const envelope = {
      operation_id: id, op_type: 'x', device_seq: 1, actor_user_id: id, actor_session_id: id, occurred_at: '2026-12-24T10:00:00.000Z',
      clock_offset_ms: 0, clock_suspect: 0, app_version: '1', schema_version: 1, changes: [put('customers', {})],
    };
    expect(envelopeSchema.safeParse(envelope).success).toBe(true);
    expect(envelopeSchema.safeParse({ ...envelope, occurred_at: '2026-12-24T10:00:00+03:00' }).success).toBe(false);
    expect(envelopeSchema.safeParse({ ...envelope, tenant_id: id }).success).toBe(false);
  });
});
