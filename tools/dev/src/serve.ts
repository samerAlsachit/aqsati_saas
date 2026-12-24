import { createApp } from '@aqsati/api/app';
import { loadEnv } from './env.js';

const env = loadEnv();
const answer = await fetch(`http://127.0.0.1:${env.authPort}/jwks`).catch(() => null);
// `pnpm auth:dev` may already be running for PowerSync.
if (!answer?.ok) await import('./serve-auth.js');
const app = await createApp({ databaseUrl: env.apiUrl, jwksUrl: `http://127.0.0.1:${env.authPort}/jwks` });
await app.listen(env.apiPort, '127.0.0.1');
