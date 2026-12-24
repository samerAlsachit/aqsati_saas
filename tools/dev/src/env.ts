import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
/** Git-ignored. Holds generated keys and the list of seeded devices. */
export const devDir = path.join(repoRoot, '.dev');
export const envFile = path.join(repoRoot, 'infra', '.env');

const secrets = ['POSTGRES_PASSWORD', 'APP_OWNER_PASSWORD', 'APP_API_PASSWORD', 'POWERSYNC_REPL_PASSWORD', 'POWERSYNC_STORAGE_PASSWORD'];

/** Creates infra/.env with random passwords the first time. An existing file is never changed. */
export function ensureEnv(): void {
  mkdirSync(devDir, { recursive: true });
  if (existsSync(envFile)) return;
  const lines = secrets.map((name) => `${name}=${randomBytes(18).toString('hex')}`);
  writeFileSync(envFile, [...lines, 'POSTGRES_PORT=55432', 'POWERSYNC_PORT=58080', 'AUTH_PORT=56060', 'API_PORT=53000', ''].join('\n'));
}

export interface DevEnv {
  ownerUrl: string;
  apiUrl: string;
  superuserUrl: string;
  replUrl: string;
  powersyncUrl: string;
  authPort: number;
  apiPort: number;
}

export function loadEnv(): DevEnv {
  const values: Record<string, string> = {};
  for (const line of readFileSync(envFile, 'utf8').split('\n')) {
    const match = /^([A-Z_]+)=(.*)$/.exec(line.trim());
    if (match) values[match[1]!] = match[2]!;
  }
  const get = (name: string) => {
    const value = values[name];
    if (!value) throw new Error(`${name} is missing in infra/.env. Delete the file and run pnpm dev:init.`);
    return value;
  };
  const url = (user: string, password: string) => `postgresql://${user}:${get(password)}@127.0.0.1:${get('POSTGRES_PORT')}/aqsati`;
  return {
    ownerUrl: url('app_owner', 'APP_OWNER_PASSWORD'),
    apiUrl: url('app_api', 'APP_API_PASSWORD'),
    superuserUrl: url('postgres', 'POSTGRES_PASSWORD'),
    replUrl: url('powersync_repl', 'POWERSYNC_REPL_PASSWORD'),
    powersyncUrl: `http://127.0.0.1:${get('POWERSYNC_PORT')}`,
    authPort: Number(get('AUTH_PORT')),
    apiPort: Number(get('API_PORT')),
  };
}
