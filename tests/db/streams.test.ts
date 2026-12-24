import { readFileSync } from 'node:fs';
import { syncedTables } from '@aqsati/contracts';
import { loadEnv } from '@aqsati/dev';
import pg from 'pg';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { parse } from 'yaml';

type Stream = { query?: string; queries?: string[]; with?: Record<string, string>; auto_subscribe: boolean };
const { streams } = parse(readFileSync('infra/powersync/sync-config.yaml', 'utf8')) as { streams: Record<string, Stream> };
const queries = Object.entries(streams).flatMap(([stream, s]) => [...(s.query ? [s.query] : []), ...(s.queries ?? [])].map((sql) => ({ stream, sql })));
const parts = (sql: string) => /^SELECT (.+) FROM (\w+) WHERE (.+)$/.exec(sql)!;

let owner: pg.Client;
const columns = new Map<string, string[]>();
beforeAll(async () => {
  owner = new pg.Client({ connectionString: loadEnv().ownerUrl });
  await owner.connect();
  const { rows } = await owner.query<{ table_name: string; names: string[] }>(`SELECT table_name, array_agg(column_name::text) AS names FROM information_schema.columns WHERE table_schema = 'public' GROUP BY 1`);
  for (const row of rows) columns.set(row.table_name, row.names);
});
afterAll(() => owner.end());

it('binds every query to the tenant of the signed token', () => {
  expect(queries.length).toBeGreaterThan(40);
  const claim: Record<string, string> = { shop_data: 'shop_tenant_id', shop_pins: 'shop_tenant_id', shop_costs: 'cost_tenant_id', collector_customers: 'collector_tenant_id', collector_own: 'collector_tenant_id', collector_device: 'collector_tenant_id' };
  const inner = Object.entries(streams).flatMap(([stream, s]) => Object.values(s.with ?? {}).map((sql) => ({ stream, sql })));
  for (const { stream, sql } of [...queries, ...inner]) {
    const conditions = parts(sql)[3]!.split(' AND ');
    expect(conditions, `${stream}: ${sql}`).toContain(`tenant_id = auth.parameter('${claim[stream]}')`);
    // Only plain conditions joined by AND: anything else could widen the result.
    for (const c of conditions) expect(c, sql).toMatch(/^\w+ (= auth\.(parameter\('\w+'\)|user_id\(\))|IN mine|= true)$/);
  }
});

it('sends the costs in their own stream only, and nothing that belongs to the server', () => {
  const tablesOf = (name: string) => queries.filter((q) => q.stream === name).map((q) => parts(q.sql)[2]!);
  expect(queries.filter((q) => parts(q.sql)[2] === 'purchase_line_costs').map((q) => q.stream)).toEqual(['shop_costs']);
  for (const stream of ['collector_customers', 'collector_own', 'collector_device']) {
    for (const hidden of ['products', 'product_units', 'purchases', 'purchase_lines', 'stock_movements', 'stock_snapshots', 'collector_assignments', 'entity_changes']) expect(tablesOf(stream)).not.toContain(hidden);
  }
  const all = new Set(queries.map((q) => parts(q.sql)[2]!));
  for (const hidden of ['tenants', 'processed_operations', 'operation_attempts', 'rejected_operation_payloads']) expect(all).not.toContain(hidden);
  expect([...all].sort()).toEqual(Object.keys(syncedTables).sort());
});

it('agrees with the tables of the client, column by column', () => {
  for (const { stream, sql } of queries) {
    const [, list, table] = parts(sql) as unknown as [string, string, string];
    const sent = list === '*' ? columns.get(table)! : list.split(', ');
    expect([stream, table, ...[...sent].sort()]).toEqual([stream, table, ...['id', ...Object.keys(syncedTables[table as keyof typeof syncedTables])].sort()]);
  }
});

it('publishes exactly the tables that some stream uses', async () => {
  const { rows } = await owner.query<{ tablename: string }>(`SELECT tablename FROM pg_publication_tables WHERE pubname = 'powersync' ORDER BY 1`);
  expect(rows.map((r) => r.tablename)).toEqual(Object.keys(syncedTables).sort());
});
