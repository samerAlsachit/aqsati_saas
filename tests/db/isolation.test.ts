import pg from 'pg';
import { uuidv7 } from 'uuidv7';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { fillTenant, type Filled } from '../support/scenario.js';
import { asTenantOwner, env, envelope, post, seedTenant, serverRows, startStack, TestDevice, type SeededTenant, type Stack } from '../support/stack.js';

// Every list of tables comes from the catalog, so a new table is tested without anyone remembering it.
let stack: Stack;
let api: pg.Pool;
let a: SeededTenant;
let b: SeededTenant;
let bData: Filled;
let tables: string[];

beforeAll(async () => {
  stack = await startStack();
  api = new pg.Pool({ connectionString: env.apiUrl, max: 2 });
  [a, b] = [await seedTenant(stack.owner, 'A'), await seedTenant(stack.owner, 'B')];
  const devices = await Promise.all([TestDevice.open(stack, a.office), TestDevice.open(stack, b.office)]);
  [, bData] = await Promise.all([fillTenant(stack, a, devices[0]), fillTenant(stack, b, devices[1])]);
  await Promise.all(devices.map((d) => d.close()));
  tables = (await stack.owner.query<{ name: string }>(
    `SELECT c.relname AS name FROM pg_class c JOIN pg_attribute t ON t.attrelid = c.oid AND t.attname = 'tenant_id'
     WHERE c.relkind IN ('r', 'p') AND c.relnamespace = 'public'::regnamespace ORDER BY 1`)).rows.map((r) => r.name);
});
afterAll(async () => {
  await api?.end();
  await stack?.close();
});

/** Runs as app_api, always rolled back. */
async function asApi<T>(tenantId: string | null, work: (client: pg.PoolClient) => Promise<T>): Promise<T> {
  const client = await api.connect();
  try {
    await client.query('BEGIN');
    if (tenantId) await client.query(`SELECT set_config('app.tenant_id', $1, true)`, [tenantId]);
    return await work(client);
  } finally {
    await client.query('ROLLBACK');
    client.release();
  }
}

const failure = (work: Promise<unknown>): Promise<string | null> => work.then(() => null, (e: { code?: string }) => e.code ?? String(e));

describe('the schema', () => {
  it('forces row level security with one policy on every tenant table', async () => {
    expect(tables.length).toBeGreaterThan(30);
    const { rows } = await stack.owner.query(
      `SELECT c.relname, c.relrowsecurity AS on, c.relforcerowsecurity AS forced,
              (SELECT array_agg(p.cmd || ' ' || p.permissive || ' ' || p.qual || ' ' || p.with_check) FROM pg_policies p WHERE p.schemaname = 'public' AND p.tablename = c.relname) AS policies
       FROM pg_class c WHERE c.relnamespace = 'public'::regnamespace AND c.relname = ANY ($1)`, [tables]);
    const rule = '(tenant_id = current_tenant())';
    for (const row of rows) expect(row).toMatchObject({ on: true, forced: true, policies: [`ALL PERMISSIVE ${rule} ${rule}`] });
    expect(rows).toHaveLength(tables.length);
  });

  it('gives the API nothing outside the tenant tables', async () => {
    const { rows } = await stack.owner.query<{ relname: string }>(
      `SELECT c.relname FROM pg_class c WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r', 'p', 'v', 'm')
         AND has_table_privilege('app_api', c.oid, 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE') ORDER BY 1`);
    expect(rows.map((r) => r.relname).filter((n) => !tables.includes(n))).toEqual(['cash_box_totals']);
    const { rows: view } = await stack.owner.query(`SELECT reloptions FROM pg_class WHERE relname = 'cash_box_totals'`);
    expect(view[0].reloptions).toContain('security_invoker=true');
  });

  it('connects every tenant table to the others by tenant and id together', async () => {
    const { rows } = await stack.owner.query<{ relname: string; conname: string; own: string[]; other: string[] }>(
      `SELECT c.conrelid::regclass::text AS relname, c.conname,
              (SELECT array_agg(attname::text) FROM pg_attribute WHERE attrelid = c.conrelid AND attnum = ANY (c.conkey)) AS own,
              (SELECT array_agg(attname::text) FROM pg_attribute WHERE attrelid = c.confrelid AND attnum = ANY (c.confkey)) AS other
       FROM pg_constraint c WHERE c.contype = 'f' AND c.confrelid::regclass::text = ANY ($1)`, [tables]);
    expect(rows.length).toBeGreaterThan(40);
    for (const row of rows) {
      expect(row.own, row.conname).toContain('tenant_id');
      expect(row.other, row.conname).toContain('tenant_id');
    }
  });

  it('runs the API as a role that owns nothing and cannot pass the policies', async () => {
    const { rows } = await stack.owner.query(
      `SELECT r.rolname, r.rolsuper, r.rolbypassrls, (SELECT count(*)::int FROM pg_class c WHERE c.relowner = r.oid) AS owned,
              (SELECT count(*)::int FROM pg_auth_members m WHERE m.member = r.oid) AS memberships FROM pg_roles r WHERE r.rolname IN ('app_api', 'app_owner') ORDER BY 1`);
    expect(rows[0]).toEqual({ rolname: 'app_api', rolsuper: false, rolbypassrls: false, owned: 0, memberships: 0 });
    expect(rows[1]).toMatchObject({ rolname: 'app_owner', rolsuper: false, rolbypassrls: false });
  });

  it('lets the replication role read the published tables only', async () => {
    const { rows } = await stack.owner.query<{ relname: string; can: boolean; writes: boolean; published: boolean }>(
      `SELECT c.relname, has_table_privilege('powersync_repl', c.oid, 'SELECT') AS can, has_table_privilege('powersync_repl', c.oid, 'INSERT, UPDATE, DELETE, TRUNCATE') AS writes,
              EXISTS (SELECT 1 FROM pg_publication_tables p WHERE p.pubname = 'powersync' AND p.tablename = c.relname) AS published
       FROM pg_class c WHERE c.relkind = 'r' AND c.relnamespace = 'public'::regnamespace`);
    for (const row of rows) expect([row.relname, row.can, row.writes]).toEqual([row.relname, row.published, false]);
    expect(rows.filter((r) => !r.published).map((r) => r.relname).sort()).toEqual(['operation_attempts', 'processed_operations', 'rejected_operation_payloads', 'schema_migrations', 'tenants']);
  });
});

describe('rows of another tenant', () => {
  it('are invisible in every table, and own rows are visible', async () => {
    for (const table of tables) {
      const count = (tenant: string | null) => asApi(tenant, async (c) => (await c.query<{ mine: number; others: number }>(
        `SELECT count(*) FILTER (WHERE tenant_id = $1)::int AS mine, count(*) FILTER (WHERE tenant_id <> $1)::int AS others FROM ${table}`, [tenant ?? a.id])).rows[0]!);
      const [forA, forB, forNobody] = [await count(a.id), await count(b.id), await count(null)];
      // If this fails for a new table, make fillTenant() write a row to it.
      expect(forA.mine, `${table} has rows of A`).toBeGreaterThan(0);
      expect(forB.mine, `${table} has rows of B`).toBeGreaterThan(0);
      expect([table, forA.others, forB.others, forNobody]).toEqual([table, 0, 0, { mine: 0, others: 0 }]);
    }
  });

  it('cannot be written, changed or deleted in any table', async () => {
    for (const table of tables) {
      const [row] = await serverRows<{ row: object }>(stack, b.id, `SELECT to_jsonb(t) AS row FROM ${table} t LIMIT 1`);
      const insert = await failure(asApi(a.id, (c) => c.query(`INSERT INTO ${table} SELECT * FROM jsonb_populate_record(NULL::${table}, $1)`, [row!.row])));
      expect([table, insert]).toEqual([table, '42501']);
      for (const sql of [`UPDATE ${table} SET tenant_id = tenant_id WHERE tenant_id = $1`, `DELETE FROM ${table} WHERE tenant_id = $1`]) {
        const touched = await asApi(a.id, async (c) => (await c.query(sql, [b.id])).rowCount).catch((e: { code: string }) => e.code);
        expect([sql, touched === 0 || touched === '42501']).toEqual([sql, true]);
      }
      // A row of its own cannot be moved to the other tenant either.
      const moved = await failure(asApi(a.id, (c) => c.query(`UPDATE ${table} SET tenant_id = $1`, [b.id])));
      expect([table, moved]).toEqual([table, '42501']);
    }
  });

  it('cannot be referenced, even by the owner of the tables', async () => {
    const [payment] = await serverRows<Record<string, unknown>>(stack, a.id, `SELECT * FROM payments WHERE kind = 'payment' LIMIT 1`);
    const link = (contractId: string) => failure(asTenantOwner(stack.owner, a.id, async (client) => {
      const row = { ...payment, id: uuidv7(), receipt_no: uuidv7(), contract_id: contractId, provisional_split: JSON.stringify(payment!.provisional_split) };
      await client.query(`INSERT INTO payments SELECT * FROM jsonb_populate_record(NULL::payments, $1)`, [JSON.stringify(row, (_k, v) => (typeof v === 'bigint' ? Number(v) : v))]);
      throw Object.assign(new Error('rolled back'), { code: 'SAVED' });
    }));
    expect(await link(payment!.contract_id as string)).toBe('SAVED');
    expect(await link(bData.contractId)).toBe('23503');
  });
});

describe('the ledgers', () => {
  it('refuse UPDATE, DELETE and TRUNCATE even from the owner of the tables', async () => {
    const changeable = ['branches', 'users', 'devices', 'device_users', 'cash_boxes', 'collector_assignments', 'customers', 'customer_phones', 'products', 'product_units',
      'operation_attempts', 'installment_balances', 'contract_balances', 'stock_snapshots'];
    const ledgers = tables.filter((t) => !changeable.includes(t));
    expect(ledgers).toEqual(expect.arrayContaining(['payments', 'payment_allocations', 'stock_movements', 'contract_adjustments', 'adjustment_allocations', 'contract_events', 'customer_credit_entries']));
    for (const table of ledgers) {
      for (const sql of [`UPDATE ${table} SET tenant_id = tenant_id`, `DELETE FROM ${table}`, `TRUNCATE ${table} CASCADE`]) {
        expect([sql, await failure(asTenantOwner(stack.owner, a.id, (c) => c.query(sql)))]).toEqual([sql, 'AP001']);
      }
      const { rows } = await stack.owner.query<{ can: boolean }>(`SELECT has_table_privilege('app_api', $1, 'UPDATE, DELETE, TRUNCATE') AS can`, [table]);
      expect([table, rows[0]!.can]).toEqual([table, false]);
    }
  });

  it('rebuild every summary to exactly the same rows', async () => {
    for (const tenant of [a, b]) {
      const read = async () => Promise.all(['contract_balances', 'installment_balances', 'stock_snapshots'].map((t) => serverRows(stack, tenant.id, `SELECT * FROM ${t} ORDER BY id`)));
      const before = await read();
      expect(before.every((rows) => rows.length > 0)).toBe(true);
      await asTenantOwner(stack.owner, tenant.id, (c) => c.query('SELECT rebuild_summaries()'));
      expect(await read()).toEqual(before);
    }
  });
});

describe('the API', () => {
  const customer = (id: string, extra: Record<string, unknown> = {}) => ({ table: 'customers', op: 'PUT' as const, id, data: { full_name: 'x', mother_name: null, address: null, landmark: null, archived: 0, ...extra } });

  it('takes the tenant from the token and refuses any other one', async () => {
    const id = uuidv7();
    const forged = await post(stack, a.shop1, envelope(a.shop1, a.users.owner, 'customer.create', [customer(id, { tenant_id: b.id })]));
    expect(forged).toMatchObject({ status: 200, body: { result: 'rejected', code: 'CROSS_TENANT' } });
    const honest = await post(stack, a.shop1, envelope(a.shop1, a.users.owner, 'customer.create', [customer(id, { tenant_id: a.id })]));
    expect(honest.body.result).toBe('applied');
    expect(await serverRows(stack, a.id, 'SELECT id FROM customers WHERE id = $1', [id])).toHaveLength(1);
    expect(await serverRows(stack, b.id, 'SELECT id FROM customers WHERE id = $1', [id])).toHaveLength(0);
  });

  it('does not reach a customer or a contract of another tenant', async () => {
    const before = await serverRows(stack, b.id, 'SELECT * FROM customers ORDER BY id');
    const patch = await post(stack, a.shop1, envelope(a.shop1, a.users.owner, 'customer.update', [{ table: 'customers', op: 'PATCH', id: bData.customerId, data: { full_name: 'سرقة' } }]));
    expect(patch.body).toMatchObject({ result: 'rejected', code: 'PARENT_MISSING' });
    const message = envelope(a.shop1, a.users.owner, 'payment.create', []);
    message.changes = [{ table: 'payments', op: 'PUT', id: uuidv7(), data: {
      customer_id: bData.customerId, contract_id: bData.contractId, branch_id: a.branchId, cash_box_id: a.shop1.cashBoxId, collector_user_id: null, receipt_no: 'B1-D1-000001', kind: 'payment', method: 'cash',
      amount_minor: 1000, currency: 'IQD', applied_minor: 1000, applied_currency: 'IQD', provisional_split: '{"parts":[],"credit_minor":1000}',
      actor_user_id: message.actor_user_id, occurred_at: message.occurred_at,
    } }];
    expect((await post(stack, a.shop1, message)).body).toMatchObject({ result: 'rejected', code: 'PARENT_MISSING' });
    // Money that was refused is still visible in the shop that sent it.
    expect(await serverRows(stack, a.id, 'SELECT has_money FROM rejected_operations WHERE operation_id = $1', [message.operation_id])).toEqual([{ has_money: true }]);
    expect(await serverRows(stack, b.id, 'SELECT * FROM customers ORDER BY id')).toEqual(before);
  });

  it('refuses a user, a device or a token of another tenant', async () => {
    const foreignUser = await post(stack, a.shop1, envelope(a.shop1, b.users.owner, 'customer.create', [customer(uuidv7())]));
    expect(foreignUser.body).toMatchObject({ result: 'rejected', code: 'ACTOR_UNKNOWN' });
    const body = envelope(a.shop1, a.users.owner, 'customer.create', [customer(uuidv7())]);
    expect(await post(stack, { ...b.shop1, tenantId: a.id }, body)).toMatchObject({ status: 403, body: { code: 'DEVICE_UNKNOWN' } });
    expect((await post(stack, { ...a.shop1, profile: 'collector', collectorUserId: a.users.collector1.id }, body)).status).toBe(403);

    const claims = { shop_tenant_id: a.id };
    const both = { ...claims, collector_tenant_id: b.id, collector_user_id: b.users.collector1.id };
    const good = await stack.signer.sign(a.shop1.deviceId, claims);
    const [head, payload, signature] = good.split('.') as [string, string, string];
    const other = Buffer.from(JSON.stringify({ ...JSON.parse(Buffer.from(payload, 'base64url').toString()), shop_tenant_id: b.id })).toString('base64url');
    const none = `${Buffer.from('{"alg":"none"}').toString('base64url')}.${payload}.`;
    const tokens = { expired: await stack.signer.sign(a.shop1.deviceId, claims, '-1m'), changed: `${head}.${other}.${signature}`, unsigned: none, empty: await stack.signer.sign(a.shop1.deviceId, {}), both: await stack.signer.sign(a.shop1.deviceId, both) };
    for (const [name, token] of Object.entries(tokens)) expect([name, (await post(stack, a.shop1, body, token)).status]).toEqual([name, 401]);
    expect((await post(stack, a.shop1, body, good)).status).toBe(200);
  });
});
