import { Worker } from 'node:worker_threads';
import { type AbstractPowerSyncDatabase, type PowerSyncLogger, PowerSyncDatabase } from '@powersync/node';
import { shopSchema } from './schema.js';

export type LocalDatabase = AbstractPowerSyncDatabase;

export interface OpenOptions {
  directory: string;
  filename: string;
  /** 256-bit key as 64 hex characters. */
  key: string;
  /** The packaged app passes the path of its own bundled worker. */
  workerUrl?: URL;
  logger?: PowerSyncLogger;
}

/** Bump it when normalizeSearch changes, so the index is built again. */
const SEARCH_VERSION = 1;

export async function openLocalDatabase(options: OpenOptions): Promise<LocalDatabase> {
  if (!/^[0-9a-f]{64}$/.test(options.key)) throw new Error('the database key must be 256 bits in hex');
  const url = options.workerUrl ?? new URL('./worker.js', import.meta.url);
  const workers: Worker[] = [];
  const db = new PowerSyncDatabase({
    schema: shopSchema,
    ...(options.logger ? { logger: options.logger } : {}),
    database: {
      dbFilename: options.filename,
      dbLocation: options.directory,
      // The shop computers have little memory. The defaults keep 50 MB in each of 6 connections.
      readWorkerCount: 2,
      cacheSizeKb: 16 * 1024,
      openWorker: (_file, workerOptions) => {
        const worker = new Worker(url, { ...workerOptions, workerData: { key: options.key } });
        workers.push(worker);
        return worker;
      },
    },
  });
  try {
    await db.init();
    const [row] = await db.writeLock((connection) => connection.getAll<{ synchronous: number }>('PRAGMA synchronous'));
    if (row?.synchronous !== 2) throw new Error('the local database must run with synchronous=FULL');
    await buildSearchIndex(db);
    keepLogSmall(db);
    return db;
  } catch (error) {
    // A failed open leaves the SDK without connections to close, and its thread would hold the file.
    await Promise.all(workers.map((worker) => worker.terminate()));
    throw error;
  }
}

/**
 * SQLite moves its log into the database during a save, when the log has grown. After a
 * large download that is seconds of work, and it fell on the first payment of the cashier.
 * Here it is done right after a download and on opening, on a reading connection, where it
 * does not hold up a save. It changes nothing about synchronous=FULL.
 */
function keepLogSmall(db: LocalDatabase): void {
  // Without it nothing is lost: SQLite does the same work itself, during a save.
  const move = () => void db.readLock((connection) => connection.getAll('PRAGMA wal_checkpoint(PASSIVE)')).catch(() => undefined);
  let downloading = false;
  db.registerListener({
    statusChanged: (status) => {
      const now = status.dataFlowStatus.downloading ?? false;
      if (downloading && !now) move();
      downloading = now;
    },
  });
  move();
}

/**
 * Names and phones in one searchable form. Triggers on PowerSync's own tables keep
 * it right for local changes and for downloaded ones.
 */
async function buildSearchIndex(db: LocalDatabase): Promise<void> {
  const sources = [
    { table: 'ps_data__customers', customer: (row: string) => `${row}.id`, text: (row: string) => `json_extract(${row}.data, '$.full_name')` },
    { table: 'ps_data__customer_phones', customer: (row: string) => `json_extract(${row}.data, '$.customer_id')`, text: (row: string) => `CASE json_extract(${row}.data, '$.active') WHEN 0 THEN '' ELSE json_extract(${row}.data, '$.phone_e164') END` },
  ];
  await db.writeTransaction(async (tx) => {
    const built = await tx.getOptional<{ value: number }>(`SELECT value FROM local_state WHERE id = 'search_version'`);
    if (built?.value === SEARCH_VERSION) return;
    await tx.execute('DROP TABLE IF EXISTS customer_search');
    await tx.execute('CREATE TABLE customer_search (row_id TEXT PRIMARY KEY, customer_id TEXT NOT NULL, norm TEXT NOT NULL) WITHOUT ROWID');
    for (const { table, customer, text } of sources) {
      await tx.execute(`INSERT INTO customer_search SELECT r.id, ${customer('r')}, search_norm(${text('r')}) FROM ${table} r`);
      // Not INSERT OR REPLACE: PowerSync's own ON CONFLICT clause would override it inside
      // the trigger, and the whole download would stop.
      for (const event of ['INSERT', 'UPDATE'] as const) {
        await tx.execute(`DROP TRIGGER IF EXISTS search_${table}_${event}`);
        await tx.execute(`CREATE TRIGGER search_${table}_${event} AFTER ${event} ON ${table} BEGIN
          DELETE FROM customer_search WHERE row_id = NEW.id;
          INSERT INTO customer_search VALUES (NEW.id, ${customer('NEW')}, search_norm(${text('NEW')})); END`);
      }
      await tx.execute(`DROP TRIGGER IF EXISTS search_${table}_DELETE`);
      await tx.execute(`CREATE TRIGGER search_${table}_DELETE AFTER DELETE ON ${table} BEGIN DELETE FROM customer_search WHERE row_id = OLD.id; END`);
    }
    await tx.execute(built ? `UPDATE local_state SET value = ? WHERE id = 'search_version'` : `INSERT INTO local_state (id, value) VALUES ('search_version', ?)`, [SEARCH_VERSION]);
  });
}
