import { ensureEnv } from './env.js';
import { DevSigner } from './tokens.js';

ensureEnv();
await DevSigner.load();
console.log('infra/.env and .dev/ are ready');
