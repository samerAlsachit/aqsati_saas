import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { safeStorage } from 'electron';
import { z } from 'zod';
import { readWrappingKey, writeDurably } from './keyring.js';

const fileSchema = z.strictObject({ version: z.literal(1), deviceId: z.uuid(), authUrl: z.url(), apiUrl: z.url(), powersyncUrl: z.url(), wrappingKey: z.string().min(1), sealed: z.string().min(1) });
const secretsSchema = z.strictObject({ databaseKey: z.string().regex(/^[0-9a-f]{64}$/), linkCode: z.string().min(1) });

export type LinkedDevice = Omit<z.infer<typeof fileSchema>, 'version' | 'wrappingKey' | 'sealed'> & z.infer<typeof secretsSchema>;

export class DeviceStoreError extends Error {
  constructor(readonly code: 'KEY_UNREADABLE' | 'KEY_MISSING' | 'SAFE_STORAGE_UNAVAILABLE') {
    super(code);
  }
}

/**
 * Remembers which device this is. The database key is protected by Windows (DPAPI).
 * Nothing here ever deletes the database: it may hold payments that were not uploaded.
 */
export class DeviceStore {
  readonly dataDirectory: string;
  private readonly file: string;

  constructor(private readonly userData: string) {
    this.dataDirectory = path.join(userData, 'data');
    this.file = path.join(userData, 'device.json');
    mkdirSync(this.dataDirectory, { recursive: true });
  }

  async load(): Promise<LinkedDevice | null> {
    if (!existsSync(this.file)) {
      if (existsSync(path.join(this.dataDirectory, 'shop.db'))) throw new DeviceStoreError('KEY_MISSING');
      return null;
    }
    try {
      const { version: _version, wrappingKey: _wrappingKey, sealed, ...device } = fileSchema.parse(JSON.parse(readFileSync(this.file, 'utf8')));
      const { result } = await safeStorage.decryptStringAsync(Buffer.from(sealed, 'base64'));
      return { ...device, ...secretsSchema.parse(JSON.parse(result)) };
    } catch {
      throw new DeviceStoreError('KEY_UNREADABLE');
    }
  }

  async save(device: Omit<LinkedDevice, 'databaseKey'>): Promise<LinkedDevice> {
    if (await this.load()) throw new Error('the device is already linked');
    if (!(await safeStorage.isAsyncEncryptionAvailable())) throw new DeviceStoreError('SAFE_STORAGE_UNAVAILABLE');
    const { linkCode, ...open } = device;
    const databaseKey = randomBytes(32).toString('hex');
    const sealed = (await safeStorage.encryptStringAsync(JSON.stringify({ databaseKey, linkCode }))).toString('base64');
    const wrappingKey = await readWrappingKey(this.userData);
    if (!wrappingKey) throw new DeviceStoreError('SAFE_STORAGE_UNAVAILABLE');
    // On the disk before the database exists. A database without its key could never be opened again.
    writeDurably(this.file, JSON.stringify({ version: 1, ...open, wrappingKey, sealed }));
    return { ...device, databaseKey };
  }
}
