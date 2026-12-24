import { Inject, Injectable, type OnApplicationShutdown } from '@nestjs/common';
import pg from 'pg';
import { API_CONFIG, type ApiConfig } from '../config.js';

// Money must never pass through a JavaScript number.
const types: pg.CustomTypesConfig = {
  getTypeParser: ((oid: number, format?: 'text' | 'binary') =>
    oid === pg.types.builtins.INT8 ? BigInt : pg.types.getTypeParser(oid, format as 'text')) as typeof pg.types.getTypeParser,
};

export function toJson(value: unknown): string {
  // Amounts are at most 10^13, so the conversion is exact.
  return JSON.stringify(value, (_key, v: unknown) => (typeof v === 'bigint' ? Number(v) : v));
}

type Row = Record<string, unknown>;

/** One transaction, bound to one tenant. */
export class Tx {
  constructor(private readonly client: pg.PoolClient) {}

  async rows<T extends Row>(sql: string, params: unknown[] = []): Promise<T[]> {
    return (await this.client.query<T>(sql, params)).rows;
  }

  async maybeOne<T extends Row>(sql: string, params: unknown[] = []): Promise<T | undefined> {
    return (await this.rows<T>(sql, params))[0];
  }

  async insert(table: string, rows: readonly Row[], onConflict = ''): Promise<void> {
    if (rows.length === 0) return;
    const columns = Object.keys(rows[0]!);
    // PostgreSQL accepts 65,535 parameters in one statement.
    const size = Math.floor(60_000 / columns.length);
    for (let start = 0; start < rows.length; start += size) {
      const params: unknown[] = [];
      const values = rows.slice(start, start + size).map((row) => {
        const places = columns.map((column) => {
          const value = row[column];
          params.push(value !== null && typeof value === 'object' && !(value instanceof Date) ? toJson(value) : value);
          return `$${params.length}`;
        });
        return `(${places.join(', ')})`;
      });
      await this.client.query(`INSERT INTO ${table} (${columns.join(', ')}) VALUES ${values.join(', ')} ${onConflict}`, params);
    }
  }
}

@Injectable()
export class Database implements OnApplicationShutdown {
  private readonly pool: pg.Pool;

  constructor(@Inject(API_CONFIG) config: ApiConfig) {
    this.pool = new pg.Pool({ connectionString: config.databaseUrl, max: config.poolSize ?? 10, types, connectionTimeoutMillis: 10_000 });
    this.pool.on('error', () => undefined);
  }

  /**
   * The tenant is set for this transaction only, so a pooled connection never
   * carries it to the next request. The lock makes one tenant's operations run
   * one after the other (ADR-0007).
   */
  async withTenant<T>(tenantId: string, work: (tx: Tx) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    let broken = false;
    try {
      await client.query('BEGIN ISOLATION LEVEL READ COMMITTED');
      await client.query(`SELECT set_config('app.tenant_id', $1, true), set_config('lock_timeout', '15s', true)`, [tenantId]);
      await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [tenantId]);
      const result = await work(new Tx(client));
      await client.query('COMMIT');
      return result;
    } catch (error) {
      await client.query('ROLLBACK').catch(() => (broken = true));
      throw error;
    } finally {
      client.release(broken);
    }
  }

  async ping(): Promise<void> {
    await this.pool.query('SELECT 1');
  }

  async onApplicationShutdown(): Promise<void> {
    await this.pool.end();
  }
}
