import pg from 'pg';
import { uuidv7 } from 'uuidv7';
import type { DeviceClaims } from './tokens.js';

export type Role = 'owner' | 'manager' | 'cashier' | 'collector' | 'accountant';

export interface SeededUser {
  id: string;
  role: Role;
}

export interface SeededDevice extends DeviceClaims {
  code: string;
  cashBoxId: string;
}

export interface SeededTenant {
  id: string;
  shopCode: string;
  branchId: string;
  branchCode: string;
  users: Record<'owner' | 'manager' | 'cashier' | 'collector1' | 'collector2' | 'accountant', SeededUser>;
  shop1: SeededDevice;
  shop2: SeededDevice;
  /** A shop device that the owner allowed to hold costs. */
  office: SeededDevice;
  collector1: SeededDevice;
  collector2: SeededDevice;
}

/** Runs `work` as app_owner inside the tenant's row level security context. */
export async function asTenantOwner<T>(pool: pg.Pool, tenantId: string, work: (client: pg.PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(`SELECT set_config('app.tenant_id', $1, true)`, [tenantId]);
    const result = await work(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

/** Creates what phase 2 will create online: shop, branch, employees, devices and cash boxes. */
export async function seedTenant(pool: pg.Pool, name = 'محل تجريبي'): Promise<SeededTenant> {
  const id = uuidv7();
  const shopCode = `S${id.slice(-8).toUpperCase()}`;
  await pool.query('INSERT INTO tenants (id, shop_code, name) VALUES ($1, $2, $3)', [id, shopCode, name]);
  return asTenantOwner(pool, id, async (client) => {
    const branchId = uuidv7();
    await client.query('INSERT INTO branches (tenant_id, id, code, name) VALUES ($1, $2, $3, $4)', [id, branchId, 'B1', 'الفرع الرئيسي']);

    const user = async (username: string, displayName: string, role: Role): Promise<SeededUser> => {
      const userId = uuidv7();
      await client.query('INSERT INTO users (tenant_id, id, username, display_name, role) VALUES ($1, $2, $3, $4, $5)', [id, userId, username, displayName, role]);
      return { id: userId, role };
    };
    const users = {
      owner: await user('owner', 'أبو علي', 'owner'),
      manager: await user('manager', 'حيدر جبار', 'manager'),
      cashier: await user('cashier', 'زينب ناصر', 'cashier'),
      collector1: await user('collector1', 'مصطفى كريم', 'collector'),
      collector2: await user('collector2', 'كاروان ئازاد', 'collector'),
      accountant: await user('accountant', 'سارة فاضل', 'accountant'),
    };

    const device = async (code: string, profile: 'shop' | 'collector', enrolled: SeededUser[], canHoldCosts = false): Promise<SeededDevice> => {
      const deviceId = uuidv7();
      const cashBoxId = uuidv7();
      const collectorUserId = profile === 'collector' ? enrolled[0]!.id : undefined;
      await client.query(
        'INSERT INTO devices (tenant_id, id, branch_id, code, profile, collector_user_id, can_hold_costs) VALUES ($1, $2, $3, $4, $5, $6, $7)',
        [id, deviceId, branchId, code, profile, collectorUserId ?? null, canHoldCosts],
      );
      await client.query('INSERT INTO cash_boxes (tenant_id, id, branch_id, kind, collector_user_id) VALUES ($1, $2, $3, $4, $5)', [
        id, cashBoxId, branchId, profile === 'shop' ? 'drawer' : 'collector_custody', collectorUserId ?? null,
      ]);
      for (const u of enrolled) {
        await client.query('INSERT INTO device_users (tenant_id, id, device_id, user_id) VALUES ($1, $2, $3, $4)', [id, uuidv7(), deviceId, u.id]);
      }
      return { deviceId, tenantId: id, profile, canHoldCosts, code, cashBoxId, ...(collectorUserId ? { collectorUserId } : {}) };
    };
    const staff = [users.owner, users.manager, users.cashier];
    return {
      id, shopCode, branchId, branchCode: 'B1', users,
      shop1: await device('D1', 'shop', staff),
      shop2: await device('D2', 'shop', staff),
      office: await device('D3', 'shop', [...staff, users.accountant], true),
      collector1: await device('D4', 'collector', [users.collector1]),
      collector2: await device('D5', 'collector', [users.collector2]),
    };
  });
}

export async function assignCollector(pool: pg.Pool, tenantId: string, collectorUserId: string, customerIds: string[], active = true): Promise<void> {
  await asTenantOwner(pool, tenantId, async (client) => {
    await client.query(
      `INSERT INTO collector_assignments (tenant_id, id, customer_id, collector_user_id, active)
       SELECT $1, gen_random_uuid(), c, $2, $4 FROM unnest($3::uuid[]) AS c
       ON CONFLICT (tenant_id, customer_id, collector_user_id) DO UPDATE SET active = EXCLUDED.active`,
      [tenantId, collectorUserId, customerIds, active],
    );
  });
}
