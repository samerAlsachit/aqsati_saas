import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { createApp } from '@aqsati/api/app';
import type { OperationInput, OperationResponse } from '@aqsati/contracts';
import { asTenantOwner, DevSigner, loadEnv, seedTenant, type DeviceClaims, type SeededDevice, type SeededTenant, type SeededUser } from '@aqsati/dev';
import { connect, LocalOperations, openLocalDatabase, type Actor, type LocalDatabase } from '@aqsati/shop-core';
import { createConsoleLogger, LogLevels } from '@powersync/node';
import pg from 'pg';
import { uuidv7 } from 'uuidv7';

export const env = loadEnv();
export { asTenantOwner, seedTenant };

export interface Stack {
  apiUrl: string;
  owner: pg.Pool;
  signer: DevSigner;
  app: Awaited<ReturnType<typeof createApp>>;
  close(): Promise<void>;
}

export async function startStack(): Promise<Stack> {
  const owner = new pg.Pool({ connectionString: env.ownerUrl, max: 4 });
  const app = await createApp({ databaseUrl: env.apiUrl, jwksUrl: `http://127.0.0.1:${env.authPort}/jwks`, poolSize: 6 }, process.env.DEBUG_API ? undefined : false);
  await app.listen(0, '127.0.0.1');
  const { port } = app.getHttpServer().address() as AddressInfo;
  return {
    apiUrl: `http://127.0.0.1:${port}`, owner, signer: await DevSigner.load(), app,
    close: async () => {
      await app.close();
      await owner.end();
    },
  };
}

/** Reads what the server stored for one tenant. */
export async function serverRows<T extends pg.QueryResultRow>(stack: Stack, tenantId: string, sql: string, params: unknown[] = []): Promise<T[]> {
  return asTenantOwner(stack.owner, tenantId, async (client) => (await client.query<T>(sql, params)).rows);
}

export const actor = (user: SeededUser, approver?: SeededUser): Actor => ({ userId: user.id, sessionId: uuidv7(), approvedByUserId: approver?.id ?? null });

type FetchHook = (url: string, init: RequestInit, next: () => Promise<Response>) => Promise<Response>;

/** A shop computer without a window: the real encrypted database, operations and sync client. */
export class TestDevice {
  readonly results: OperationResponse[] = [];
  /** Replaced by a test to break the upload at an exact moment. */
  onUpload: FetchHook = (_url, _init, next) => next();
  tokensAsked = 0;
  /** Added to the real clock. */
  clockSkewMs = 0;
  nextToken: string | null = null;
  private started = false;

  private constructor(
    private readonly stack: Stack,
    readonly info: SeededDevice,
    readonly db: LocalDatabase,
    readonly ops: LocalOperations,
    readonly directory: string,
    readonly key: string,
  ) {}

  static async open(stack: Stack, info: SeededDevice, existing?: { directory: string; key: string }): Promise<TestDevice> {
    const directory = existing?.directory ?? mkdtempSync(path.join(tmpdir(), 'aqsati-'));
    const key = existing?.key ?? randomBytes(32).toString('hex');
    const db = await openLocalDatabase({
      // The SDK allows one sync client per file name in a process, whatever the directory is.
      directory, filename: `${info.deviceId}.db`, key, logger: createConsoleLogger({ minLevel: process.env.DEBUG_SYNC ? LogLevels.debug : LogLevels.error }),
    });
    let device: TestDevice;
    const ops = new LocalOperations(db, info.deviceId, { appVersion: 'test', now: () => Date.now() + device.clockSkewMs });
    device = new TestDevice(stack, info, db, ops, directory, key);
    return device;
  }

  async online(options: { token?: () => Promise<string>; params?: Record<string, string> } = {}): Promise<void> {
    this.started = true;
    await connect(this.ops, {
      apiUrl: this.stack.apiUrl,
      powersyncUrl: env.powersyncUrl,
      tokens: {
        get: async (fresh) => {
          this.tokensAsked++;
          const forced = this.nextToken;
          this.nextToken = null;
          if (options.token) return options.token();
          return forced && !fresh ? forced : this.stack.signer.signDevice(this.info);
        },
      },
      fetch: ((url: string, init: RequestInit) => this.onUpload(url, init, () => fetch(url, init))) as typeof fetch,
      onResult: (r) => this.results.push(r),
      // Only faster than the program. Any other option would prove something that the program does not do.
      sync: { retryDelayMs: 200, crudUploadThrottleMs: 20, ...(options.params ? { params: options.params } : {}) },
    });
  }

  async offline(): Promise<void> {
    this.started = false;
    await this.db.disconnect();
  }

  /** Uploads everything and waits until this device has everything the server has now. */
  async sync(timeoutMs = 30_000): Promise<void> {
    if (!this.started) await this.online();
    await waitFor(async () => (await this.ops.pendingCount()) === 0, `uploads of ${this.info.code}`, timeoutMs);
    // A mark written after everything else. PowerSync applies changes in their order, so when the
    // mark is on the device, all that came before it is too. The row lock keeps the numbers rising.
    const [mark] = await serverRows<{ n: number }>(this.stack, this.info.tenantId,
      `UPDATE branches SET name = 'mark ' || (COALESCE(substring(name FROM '^mark (\\d+)$')::int, 0) + 1) RETURNING substring(name FROM '\\d+$')::int AS n`);
    await waitFor(async () => {
      const [branch] = await this.rows<{ name: string }>('SELECT name FROM branches');
      return Number(/^mark (\d+)$/.exec(branch?.name ?? '')?.[1] ?? 0) >= mark!.n;
    }, `downloads of ${this.info.code}`, timeoutMs);
  }

  rows<T = Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<T[]> {
    return this.db.getAll<T>(sql, params);
  }

  async close(remove = true): Promise<void> {
    await this.db.close();
    if (remove) rmSync(this.directory, { recursive: true, force: true, maxRetries: 5 });
  }
}

export async function waitFor(check: () => Promise<boolean> | boolean, what: string, timeoutMs = 20_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!(await check())) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 40));
  }
}

/** Sends an operation without a device, for tests of the intake itself. */
export async function post(stack: Stack, device: DeviceClaims, body: unknown, token?: string): Promise<{ status: number; body: OperationResponse }> {
  const response = await fetch(`${stack.apiUrl}/v1/sync/operations`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${token ?? (await stack.signer.signDevice(device))}` },
    body: JSON.stringify(body),
  });
  return { status: response.status, body: (await response.json()) as OperationResponse };
}

let sequence = new WeakMap<SeededDevice, number>();
/** A raw operation, numbered per device like a real one. */
export function envelope(device: SeededDevice, user: SeededUser, type: string, changes: OperationInput['changes'], extra: Partial<OperationInput> = {}): OperationInput {
  const seq = (sequence.get(device) ?? 0) + 1;
  sequence.set(device, seq);
  return {
    operation_id: uuidv7(), op_type: type, device_seq: seq, actor_user_id: user.id, actor_session_id: uuidv7(), approved_by_user_id: null,
    occurred_at: new Date().toISOString(), clock_offset_ms: 0, clock_suspect: 0, app_version: 'test', schema_version: 1, changes, ...extra,
  };
}

export type { SeededDevice, SeededTenant };
