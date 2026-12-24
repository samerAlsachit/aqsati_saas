import { createApp } from './app.js';
import { configFromEnv } from './config.js';

const app = await createApp(configFromEnv(process.env));
await app.listen(Number(process.env.PORT ?? 3000), process.env.HOST ?? '127.0.0.1');
