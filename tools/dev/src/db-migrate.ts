import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { loadEnv, repoRoot } from './env.js';

const result = spawnSync(process.execPath, [path.join(repoRoot, 'apps/api/dist/db/migrate-cli.js')], {
  stdio: 'inherit',
  env: { ...process.env, DATABASE_OWNER_URL: loadEnv().ownerUrl },
});
process.exit(result.status ?? 1);
