import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { startAuthServer, type LinkedDevice } from './auth-server.js';
import { devDir, loadEnv } from './env.js';
import { DevSigner } from './tokens.js';

const env = loadEnv();
const file = path.join(devDir, 'devices.json');
await startAuthServer(await DevSigner.load(), env.authPort, {
  devices: () => (existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as LinkedDevice[]) : []),
  endpoints: { api: `http://127.0.0.1:${env.apiPort}`, powersync: env.powersyncUrl },
});
console.log(`dev auth server on ${env.authPort}`);
