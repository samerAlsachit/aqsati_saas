import { migrate } from '@aqsati/api/migrate';
import { DevSigner, loadEnv, startAuthServer } from '@aqsati/dev';

/** Needs `pnpm db:up`. Publishes the public key that PowerSync and the API use to check tokens. */
export default async function setup() {
  const env = loadEnv();
  await migrate(env.ownerUrl);
  const signer = await DevSigner.load();
  const server = await startAuthServer(signer, env.authPort).catch((error: NodeJS.ErrnoException) => {
    // `pnpm auth:dev` may already be running with the same key.
    if (error.code !== 'EADDRINUSE') throw error;
  });
  return () => server?.close();
}
