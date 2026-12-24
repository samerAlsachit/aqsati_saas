import type { OperationInput, OperationResponse } from '@aqsati/contracts';
import type { CrudTransaction, PowerSyncLogger, SyncOptions } from '@powersync/node';
import type { LocalOperations } from './local-operations.js';

export interface TokenSource {
  /** `fresh` is true after the server refused the last token. */
  get(fresh: boolean): Promise<string>;
}

export interface ConnectionOptions {
  apiUrl: string;
  powersyncUrl: string;
  tokens: TokenSource;
  /** Tests replace it to cut the network at an exact moment. */
  fetch?: typeof fetch;
  onResult?: (response: OperationResponse) => void;
  sync?: SyncOptions;
  logger?: PowerSyncLogger;
}

const UPLOAD_TIMEOUT_MS = 30_000;

/** One local transaction becomes one request, exactly as it was saved. */
export function toRequest(transaction: Pick<CrudTransaction, 'crud'>): OperationInput {
  const entry = transaction.crud.find((c) => c.table === 'client_operations');
  if (!entry) throw new Error('a local transaction was saved without its operation');
  return {
    operation_id: entry.id,
    ...(entry.opData as Omit<OperationInput, 'operation_id' | 'changes'>),
    changes: transaction.crud.filter((c) => c !== entry).map((c) => ({ table: c.table, op: c.op, id: c.id, data: c.opData ?? {} })),
  };
}

/**
 * Server clock minus device clock. The server answered at some moment between the
 * two readings, so a difference of up to half the round trip may be only network
 * delay. Correcting for it would reorder edits made on devices with right clocks.
 */
export function measureOffset(sentAt: number, receivedAt: number, serverTime: number): number {
  const uncertainty = Math.abs(receivedAt - sentAt) / 2;
  const offset = serverTime - (sentAt + receivedAt) / 2;
  return Math.abs(offset) <= uncertainty + 1 ? 0 : Math.round(offset);
}

/** Uploads operations one by one. Only a network or server failure keeps an operation in the queue. */
export function createUploader(ops: LocalOperations, options: ConnectionOptions): () => Promise<void> {
  const send = async (body: string, fresh: boolean) =>
    (options.fetch ?? fetch)(`${options.apiUrl}/v1/sync/operations`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${await options.tokens.get(fresh)}` },
      body,
      signal: AbortSignal.timeout(UPLOAD_TIMEOUT_MS),
    });

  return async () => {
    const transaction = await ops.db.getNextCrudTransaction();
    if (!transaction) return;
    const body = JSON.stringify(toRequest(transaction));
    let started = ops.now();
    let response = await send(body, false);
    if (response.status === 401) {
      started = ops.now();
      response = await send(body, true);
    }
    if (!response.ok) throw new Error(`upload failed with HTTP ${response.status}`);
    const result = (await response.json()) as OperationResponse & { server_time: string };
    const offset = measureOffset(started, ops.now(), new Date(result.server_time).getTime());
    await transaction.complete();
    await ops.setClockOffset(offset);
    options.onResult?.(result);
  };
}

export async function connect(ops: LocalOperations, options: ConnectionOptions): Promise<void> {
  let refused = false;
  await ops.db.connect({
    powerSyncEndpoint: options.powersyncUrl,
    authenticator: {
      resolveCredentials: async () => {
        const token = await options.tokens.get(refused);
        refused = false;
        return token;
      },
      invalidateCredentials: () => {
        refused = true;
      },
    },
    upload: createUploader(ops, options),
    ...options.sync,
  });
}
