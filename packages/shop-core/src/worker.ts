import { workerData } from 'node:worker_threads';
import { normalizeSearch } from '@aqsati/contracts/text';
import { startPowerSyncWorker } from '@powersync/node/worker.js';
import Database from 'better-sqlite3-multiple-ciphers';

const { key } = workerData as { key: string };

/**
 * The key must be set before the first statement. PowerSync 1.4.1 runs one before
 * its documented `initializeConnection` hook, and the file then opens only once
 * (ADR-0017). FULL keeps a committed payment after a power cut (ADR-0011).
 */
function KeyedDatabase(file: string, options: { readonly?: boolean }) {
  const database = new Database(file, options);
  database.pragma(`key = '${key}'`);
  database.pragma('user_version');
  database.pragma('synchronous = FULL');
  database.function('search_norm', { deterministic: true }, (text) => (typeof text === 'string' ? normalizeSearch(text) : ''));
  return database;
}

startPowerSyncWorker({ loadBetterSqlite3: async () => KeyedDatabase as never });
