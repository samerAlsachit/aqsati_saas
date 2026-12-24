import { createHash } from 'node:crypto';

/** JSON with sorted keys, so the same operation always gives the same hash. */
export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    const entries = Object.entries(value).filter(([, v]) => v !== undefined).sort(([a], [b]) => (a < b ? -1 : 1));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

export const sha256 = (text: string): string => createHash('sha256').update(text).digest('hex');

/** A stable id for a rejected copy that shares its operation id with another operation. */
export function derivedUuid(...parts: string[]): string {
  const h = sha256(parts.join('|'));
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-8${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

/** Costs must not reach a device through a rejected operation (sync-rules.md, rule 7). */
export function withoutCosts(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(withoutCosts);
  if (value === null || typeof value !== 'object') return value;
  const object = value as Record<string, unknown>;
  if (typeof object.table === 'string' && /cost/i.test(object.table)) return { table: object.table, op: object.op, id: object.id, removed: true };
  return Object.fromEntries(Object.entries(object).filter(([key]) => !/cost/i.test(key)).map(([key, v]) => [key, withoutCosts(v)]));
}
