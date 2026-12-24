import { parseChanges, SCHEMA_VERSION, syncedTables, type Change, type OperationType, type SyncedTable } from '@aqsati/contracts';
import type { Transaction } from '@powersync/node';
import { uuidv7 } from 'uuidv7';
import type { LocalDatabase } from './database.js';

type Value = string | number | null;
type Row = Record<string, Value>;

export interface Actor {
  userId: string;
  sessionId: string;
  /** The manager who entered a PIN on this device to approve the operation. */
  approvedByUserId?: string | null;
}

export interface DeviceInfo {
  id: string;
  code: string;
  branchId: string;
  branchCode: string;
  profile: 'shop' | 'collector';
}

export class LocalOperationError extends Error {
  constructor(readonly code: string) {
    super(code);
  }
}

const MAX_CHANGES = 5000;

/** The part of a local transaction that an operation may use. */
export class OperationTx {
  readonly changes: Change[] = [];

  constructor(
    private readonly tx: Transaction,
    readonly device: DeviceInfo,
    readonly actor: Actor,
    readonly occurredAt: string,
  ) {}

  getAll<T>(sql: string, params: unknown[] = []): Promise<T[]> {
    return this.tx.getAll<T>(sql, params);
  }

  getOptional<T>(sql: string, params: unknown[] = []): Promise<T | null> {
    return this.tx.getOptional<T>(sql, params);
  }

  async insert(table: SyncedTable, id: string, values: Record<string, Value | undefined>): Promise<void> {
    const row: Row = Object.fromEntries(Object.entries(values).map(([k, v]) => [k, v ?? null]));
    if ('actor_user_id' in syncedTables[table]) Object.assign(row, { actor_user_id: this.actor.userId, occurred_at: this.occurredAt });
    const columns = Object.keys(row);
    await this.tx.execute(`INSERT INTO ${table} (id, ${columns.join(', ')}) VALUES (?, ${columns.map(() => '?').join(', ')})`, [id, ...Object.values(row)]);
    this.changes.push({ table, op: 'PUT', id, data: row });
  }

  async update(table: 'customers' | 'customer_phones', id: string, values: Row): Promise<void> {
    const current = await this.getOptional<Row>(`SELECT * FROM ${table} WHERE id = ?`, [id]);
    if (!current) throw new LocalOperationError('NOT_FOUND');
    // Only real changes are sent. An untouched field must not win over another device (ADR-0015).
    const changed = Object.fromEntries(Object.entries(values).filter(([k, v]) => (current[k] ?? null) !== v));
    const columns = Object.keys(changed);
    if (columns.length === 0) return;
    await this.tx.execute(`UPDATE ${table} SET ${columns.map((c) => `${c} = ?`).join(', ')} WHERE id = ?`, [...Object.values(changed), id]);
    this.changes.push({ table, op: 'PATCH', id, data: changed });
  }

  /** `B1-D3-000125`. Taken in the same transaction as the payment, so it is never used twice. */
  async nextReceiptNo(): Promise<string> {
    return this.numbered('receipt', '');
  }

  async nextContractNo(): Promise<string> {
    return this.numbered('contract', 'C');
  }

  private async numbered(counter: string, letter: string): Promise<string> {
    const n = await nextCounter(this.tx, counter);
    return `${this.device.branchCode}-${this.device.code}-${letter}${String(n).padStart(6, '0')}`;
  }
}

async function readState(tx: Transaction, id: string): Promise<number | null> {
  return (await tx.getOptional<{ value: number }>('SELECT value FROM local_state WHERE id = ?', [id]))?.value ?? null;
}

async function writeState(tx: Transaction, id: string, value: number): Promise<void> {
  if ((await readState(tx, id)) === null) await tx.execute('INSERT INTO local_state (id, value) VALUES (?, ?)', [id, value]);
  else await tx.execute('UPDATE local_state SET value = ? WHERE id = ?', [value, id]);
}

async function nextCounter(tx: Transaction, name: string): Promise<number> {
  const next = ((await readState(tx, name)) ?? 0) + 1;
  await writeState(tx, name, next);
  return next;
}

/** The only way to write a synced table: rows, receipt number and envelope in one transaction (ADR-0005). */
export class LocalOperations {
  constructor(
    readonly db: LocalDatabase,
    private readonly deviceId: string,
    private readonly options: { appVersion: string; now?: () => number },
  ) {}

  /** The clock of this device, right or wrong. */
  now(): number {
    return (this.options.now ?? Date.now)();
  }

  async run<T>(type: OperationType, actor: Actor, build: (tx: OperationTx) => Promise<T>): Promise<T> {
    return this.db.writeTransaction(async (tx) => {
      const device = await tx.getOptional<DeviceInfo & { status: string }>(
        `SELECT d.id, d.code, d.branch_id AS branchId, b.code AS branchCode, d.profile, d.status FROM devices d JOIN branches b ON b.id = d.branch_id WHERE d.id = ?`, [this.deviceId],
      );
      if (!device) throw new LocalOperationError('FIRST_SYNC_MISSING');
      if (device.status !== 'active') throw new LocalOperationError('DEVICE_SUSPENDED');

      const now = this.now();
      const latest = (await readState(tx, 'max_seen_time')) ?? 0;
      // A clock that went back more than a minute cannot order changes any more.
      const suspect = now < latest - 60_000;
      if (now > latest) await writeState(tx, 'max_seen_time', now);

      const operation = new OperationTx(tx, device, actor, new Date(now).toISOString());
      const result = await build(operation);
      // Far below the server's body limit. A request the server cannot read would stop the queue.
      if (operation.changes.length > MAX_CHANGES) throw new LocalOperationError('OPERATION_TOO_LARGE');
      // The server applies the same rules. A mistake must fail here, before anything is saved or printed.
      parseChanges(type, operation.changes.map((c) => ({ ...c, data: c.data ?? {} })));

      await tx.execute(
        `INSERT INTO client_operations (id, op_type, device_seq, actor_user_id, actor_session_id, approved_by_user_id, occurred_at, clock_offset_ms, clock_suspect, app_version, schema_version)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [uuidv7(), type, await nextCounter(tx, 'device_seq'), actor.userId, actor.sessionId, actor.approvedByUserId ?? null, operation.occurredAt,
          (await readState(tx, 'clock_offset_ms')) ?? 0, suspect ? 1 : 0, this.options.appVersion, SCHEMA_VERSION],
      );
      return result;
    });
  }

  /** Server clock minus device clock, measured on every upload. */
  async setClockOffset(offsetMs: number): Promise<void> {
    await this.db.writeTransaction((tx) => writeState(tx, 'clock_offset_ms', Math.round(offsetMs)));
  }

  /** Operations saved here that the server has not confirmed yet. */
  async pendingCount(): Promise<number> {
    const row = await this.db.get<{ n: number }>(`SELECT count(*) AS n FROM ps_crud WHERE json_extract(data, '$.type') = 'client_operations'`);
    return row.n;
  }
}
